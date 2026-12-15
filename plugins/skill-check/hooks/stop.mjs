#!/usr/bin/env node
// hooks/stop.mjs — skill-check's Stop hook. Runs under lib/hook-runner.mjs: exit 0 always; a fault
// is one errors.log line and a systemMessage, never a block.
//
// What it does: for a turn whose marker (written by the prompt hook) says `checked`, walks the
// turn once (lib/walk.mjs) and writes its canonical verdict record (lib/records.mjs): unchecked,
// exempt-notools, pass-skill, pass-none, pass-statement or fail. In `block` mode a `fail` turn is
// blocked once, and only after a block-event record was written, with the reason
// `skill-check: this turn ran <n> tool calls without loading a skill or saying which skills apply.
// Add one line `Skills: <names>` (or `Skills: none`) to your reply and finish. To turn this off,
// set "mode": "observe" in ~/.config/skill-check/config.json.`
//
// Nothing happens (null, nothing written) when: mode is off or inject; the payload has no turn
// key; there is no marker or it says skip; stop_hook_active is true (never a second bounce). The
// verdict file is created exclusively: a repeat Stop for the same turn finds it and returns null,
// so the first Stop's verdict stands and a turn is never blocked twice.
//
// How it fails: verdict record not written → no block, errors.log line, systemMessage
// `skill-check Stop failed open: could not record the verdict`. Block record not written → no
// block, errors.log line, systemMessage `skill-check Stop failed open: could not record the block`.
// Transcript unreadable or no turn opener → verdict unchecked (no-turn), never blocked. Stdin not
// JSON, a throw, or no answer in 4 s → the runner logs it and allows. The block record is written
// before the block is printed, so a deadline between the two leaves a recorded block that was not
// emitted (scripts/measure.mjs reports recorded blocks as an upper bound).
//
// handle(input, { env, io }) — `io` replaces the record writer and reader in tests.

import { logError, runHook, invokedDirectly } from "../lib/hook-runner.mjs";
import { codexRunOptions, harnessOf } from "../lib/harness.mjs";
import { readConfig } from "../lib/config.mjs";
import { PLUGIN, createRecord, readRecord, turnKeyOf } from "../lib/records.mjs";
import { readSession } from "../lib/transcript.mjs";
import { verdictOf, walkClaude } from "../lib/walk.mjs";
import { blockReason, failedOpen } from "../lib/text.mjs";

const EVENT = "Stop";
const WALK_FIELDS = ["work", "firstWork", "invoked", "firstSkill", "declared", "statementOrder", "skillOrder", "order", "openerUuid"];

/** The turn's walk on Claude Code: the transcript tail, or { unchecked: "no-turn" }. */
function claudeWalk(input) {
  return walkClaude(readSession(input.transcript_path));
}

export function handle(input, { env = process.env, io = {} } = {}) {
  const create = io.createRecord ?? createRecord;
  const read = io.readRecord ?? readRecord;
  const cfg = readConfig(env);
  if (cfg.mode === "off" || cfg.mode === "inject") return null;
  if (cfg.error) logError(PLUGIN, EVENT, cfg.error, env);
  const harness = harnessOf(env) === "codex" ? "codex" : "claude";
  const key = turnKeyOf(input, harness);
  if (!key) return null;
  const session = input.session_id;
  const marker = read(env, session, key, "marker");
  if (!marker || marker.malformed || marker.status !== "checked") return null;
  if (input.stop_hook_active === true) return null;

  const walk = claudeWalk(input);
  const verdict = verdictOf(walk, cfg.minToolCalls);
  const record = {
    session: typeof session === "string" ? session : null,
    promptId: marker.promptId ?? null,
    key,
    harness,
    at: new Date().toISOString(),
    mode: cfg.mode,
    minToolCalls: cfg.minToolCalls,
    verdict,
    ...(walk.unchecked ? { uncheckedReason: walk.unchecked } : {}),
    ...Object.fromEntries(WALK_FIELDS.map((k) => [k, walk.unchecked ? null : walk[k] ?? null])),
    band: marker.band ?? null,
    from: marker.from ?? null,
  };
  const v = create(env, session, key, "verdict", record);
  if (v === "exists") return null;
  if (v !== "created") {
    logError(PLUGIN, EVENT, `could not record the verdict: ${v?.error ?? v}`, env);
    return { systemMessage: failedOpen(EVENT, "could not record the verdict") };
  }
  if (verdict !== "fail" || cfg.mode !== "block") return null;
  const b = create(env, session, key, "block", { session: record.session, promptId: record.promptId, at: new Date().toISOString(), work: walk.work });
  if (b === "exists") return null;
  if (b !== "created") {
    logError(PLUGIN, EVENT, `could not record the block: ${b?.error ?? b}`, env);
    return { systemMessage: failedOpen(EVENT, "could not record the block") };
  }
  return {
    decision: "block",
    reason: blockReason(walk.work),
    systemMessage: "skill-check: blocked once: no skill loaded and no `Skills:` line this turn. Set \"mode\": \"observe\" in ~/.config/skill-check/config.json to stop blocking.",
  };
}

if (invokedDirectly(import.meta.url)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
