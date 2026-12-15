#!/usr/bin/env node
// hooks/user-prompt-submit.mjs — skill-check's UserPromptSubmit hook. Runs under
// lib/hook-runner.mjs: exit 0 always; a fault is one errors.log line and a systemMessage, never a
// deny or block.
//
// What it does: classifies the prompt (lib/trivial.mjs, the one place skip rules live) and writes
// the turn's marker record (lib/records.mjs) with `status: "checked"` or `"skip"` and the reason.
// A checked prompt gets lib/text.mjs INJECT_TEXT as additionalContext: the agent is asked to load
// the skills that apply with the Skill tool and to write one `Skills: …` line. A skipped prompt
// gets nothing. `mode: off` (config file, SKILL_CHECK=off or SKILL_CHECK_MODE=off) prints nothing
// and writes nothing. It never blocks.
//
// How it fails: config unreadable → observe defaults, still injects, one errors.log line and a
// systemMessage. Marker write fails → still injects, errors.log line and the systemMessage
// `skill-check UserPromptSubmit failed open: could not record the turn`; that turn's Stop then
// finds no marker and checks nothing. No prompt_id (Claude) or turn_id (Codex) → still injects,
// no record. Stdin not JSON, a throw, or no answer in 4 s → the runner logs it and allows.
//
// On Codex (PLUGIN_ROOT set): the turn key is `turn:<turn_id>`; output goes through codexOutput;
// a checked turn in observe or block mode also records its prompt in skill-check's Codex tool log
// (lib/harness.mjs recordPrompt), the opener the Stop hook looks for; a failed recordPrompt does
// not stop the inject (that turn later reads as unchecked).

import { logError, runHook, invokedDirectly } from "../lib/hook-runner.mjs";
import { codexOutput, codexRunOptions, harnessOf, recordPrompt } from "../lib/harness.mjs";
import { offBeforeStdin, readConfig } from "../lib/config.mjs";
import { PLUGIN, createRecord, turnKeyOf } from "../lib/records.mjs";
import { classify } from "../lib/trivial.mjs";
import { INJECT_TEXT, failedOpen } from "../lib/text.mjs";

const EVENT = "UserPromptSubmit";

export function handle(input, { env = process.env } = {}) {
  const cfg = readConfig(env);
  if (cfg.mode === "off") return null;
  const harness = harnessOf(env) === "codex" ? "codex" : "claude";
  const notes = [];
  if (cfg.error) {
    logError(PLUGIN, EVENT, cfg.error, env);
    notes.push("config unreadable, using observe defaults");
  }
  const c = classify(input?.prompt);
  const key = turnKeyOf(input, harness);
  if (key) {
    const marker = {
      session: typeof input.session_id === "string" ? input.session_id : null,
      promptId: harness === "codex" ? input.turn_id : input.prompt_id,
      key,
      harness,
      at: new Date().toISOString(),
      mode: cfg.mode,
      status: c.status,
      reason: c.reason,
      band: c.band,
      from: c.from,
      transcriptPath: typeof input.transcript_path === "string" ? input.transcript_path : null,
    };
    const r = createRecord(env, input.session_id, key, "marker", marker);
    if (r?.error) {
      logError(PLUGIN, EVENT, `could not record the turn: ${r.error}`, env);
      notes.push("could not record the turn");
    }
    if (harness === "codex" && r === "created" && c.status === "checked" && (cfg.mode === "observe" || cfg.mode === "block")) {
      try {
        recordPrompt(PLUGIN, input, { env });
      } catch (err) {
        logError(PLUGIN, EVENT, `could not record the prompt in the Codex tool log: ${err?.message ?? err}`, env);
      }
    }
  }
  const out = {};
  if (c.status === "checked") out.hookSpecificOutput = { hookEventName: EVENT, additionalContext: INJECT_TEXT };
  if (notes.length) out.systemMessage = failedOpen(EVENT, notes.join("; "));
  if (!Object.keys(out).length) return null;
  return harness === "codex" ? codexOutput(EVENT, out) : out;
}

// Off is checked before the runner reads stdin, so a malformed payload under off prints and logs
// nothing (SC-R3); lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
