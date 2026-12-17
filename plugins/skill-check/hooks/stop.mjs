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
// Transcript unreadable or no turn opener → verdict unchecked (no-turn); no opener whose promptId
// is the marker's (lib/walk.mjs walkClaude) → unchecked (opener-unmatched); never blocked. Stdin not
// JSON, a throw, or no answer in 4 s → the runner logs it and allows. The block record is written
// before the block is printed, so a deadline between the two leaves a recorded block that was not
// emitted (scripts/measure.mjs reports recorded blocks as an upper bound).
//
// On Codex (PLUGIN_ROOT set): the turn key is `turn:<turn_id>`; the walk reads skill-check's own
// Codex tool log and last_assistant_message (lib/walk.mjs codexWalk), with the history
// completeness checks first; a block prints as exit 2 with the reason on stderr
// (lib/harness.mjs codexRunOptions). Until lib/walk.mjs CODEX_DETECTORS_CONFIRMED is true, a Codex
// fail is recorded but never blocks.
//
// handle(input, { env, io, codexDetectorsConfirmed }) — `io` replaces the record writer and
// reader, and codexDetectorsConfirmed the constant, in tests only.

import { logError, runHook, invokedDirectly } from "../lib/hook-runner.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codexRunOptions, harnessOf, promptHistory, toolHistory, toolLogDir, toolLogIncomplete } from "../lib/harness.mjs";
import { offBeforeStdin, readConfig } from "../lib/config.mjs";
import { PLUGIN, createRecord, readRecord, turnKeyOf } from "../lib/records.mjs";
import { readSession } from "../lib/transcript.mjs";
import { CODEX_DETECTORS_CONFIRMED, codexWalk, verdictOf, walkClaude } from "../lib/walk.mjs";
import { blockReason, failedOpen } from "../lib/text.mjs";

const EVENT = "Stop";
const WALK_FIELDS = ["work", "firstWork", "invoked", "firstSkill", "declared", "statementOrder", "skillOrder", "order", "openerUuid"];

/**
 * The turn's walk on Claude Code: the transcript tail from the opener of the marker's prompt, or
 * { unchecked: "no-turn" | "opener-unmatched" }.
 */
function claudeWalk(input, marker) {
  return walkClaude(readSession(input.transcript_path), { promptId: marker.promptId });
}

/** The turn's walk on Codex: skill-check's own tool log plus last_assistant_message (lib/walk.mjs codexWalk). */
function codexTurnWalk(input, env, minToolCalls) {
  const session = input.session_id;
  let incomplete = null;
  if (toolLogIncomplete(PLUGIN, session, env)) {
    try {
      incomplete = readFileSync(join(toolLogDir(PLUGIN, env), `${session}.incomplete`), "utf8");
    } catch {
      incomplete = undefined;
    }
  }
  return codexWalk({
    calls: toolHistory(PLUGIN, session, { env }),
    prompts: promptHistory(PLUGIN, session, { env }),
    incomplete,
    turnId: input.turn_id,
    lastMessage: typeof input.last_assistant_message === "string" ? input.last_assistant_message : null,
    minToolCalls,
  });
}

export function handle(input, { env = process.env, io = {}, codexDetectorsConfirmed = CODEX_DETECTORS_CONFIRMED } = {}) {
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

  const walk = harness === "codex" ? codexTurnWalk(input, env, cfg.minToolCalls) : claudeWalk(input, marker);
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
  if (harness === "codex" && !codexDetectorsConfirmed) return null;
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

// Off is checked before the runner reads stdin, so a malformed payload under off prints and logs
// nothing (SC-R3); lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
