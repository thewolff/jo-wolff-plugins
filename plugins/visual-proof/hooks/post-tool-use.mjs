#!/usr/bin/env node
// hooks/post-tool-use.mjs — the visual-proof plugin's PostToolUse hook. Runs under
// lib/hook-runner.mjs: exit 0 always; a fault is one errors.log line and a systemMessage, never a
// deny or block. Matcher: Edit|Write|MultiEdit|Bash|apply_patch|mcp__jam__jam_reply_to_message.
//
// What it does: records each visible file the call changed (lib/visible.mjs) as an edit in the
// session's log (lib/edits.mjs), with the call's tool_use_id and agent_id, so a helper's edits are
// owed by the session that spawned it (Claude Code sends the parent's session_id with the
// helper's agent_id). For a Band reply (mcp__jam__jam_reply_to_message) whose result says it was
// delivered, it settles the edit ids the Band reply gate saved as this call's candidate; a denied,
// failed or cancelled reply leaves every edit owed. Prints nothing when it works. Records in
// observe mode too; mode off (or VISUAL_PROOF=off) does nothing.
// A shell target counts only when the file exists and changed in the last 10 minutes, so a write in a
// branch that did not run is not recorded (unless the same file changed just before).
//
// How it fails: stdin not JSON, a throw, or no answer in 4 s → the runner logs it to
// ${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log and allows. The edit log cannot be
// written → that edit is not checked: an errors.log line and a systemMessage
// `visual-proof PostToolUse failed open: could not record …` (evals/post-tool-use-unwritable.scenario.json).
// A candidate that cannot be settled → the same, and the edits stay owed.
//
// handle(input, { env, testHooks }) — testHooks reach lib/edits.mjs's writer, in tests only.

import { statSync } from "node:fs";
import { invokedDirectly, logError, runHook } from "../lib/hook-runner.mjs";
import { codexRunOptions } from "../lib/harness.mjs";
import { PLUGIN, offBeforeStdin, readConfig } from "../lib/config.mjs";
import { dropCandidate, readCandidate, recordEdits, sessionKey, settle } from "../lib/edits.mjs";
import { visibleEdits } from "../lib/visible.mjs";
import { BAND_TOOL, replyDelivered } from "../lib/verdict.mjs";

const EVENT = "PostToolUse";
/** The longest a foreground shell command can run in Claude Code: 10 minutes. */
const SHELL_MAX_MS = 10 * 60_000;

/** Whether a shell write target was written while the command could have been running. */
function writtenNow(path) {
  try {
    return Date.now() - statSync(path).mtimeMs <= SHELL_MAX_MS;
  } catch {
    return false;
  }
}

const failed = (why) => `${PLUGIN} ${EVENT} failed open: ${why}`;

export function handle(input, { env = process.env, testHooks = {} } = {}) {
  const cfg = readConfig(env);
  if (cfg.mode === "off") return null;
  if (cfg.error) logError(PLUGIN, EVENT, cfg.error, env);
  if (!input || typeof input !== "object" || !sessionKey(input.session_id)) return null;

  if (input.tool_name === BAND_TOOL) {
    const id = typeof input.tool_use_id === "string" ? input.tool_use_id : null;
    if (!id) return null;
    const ids = readCandidate(env, input.session_id, id);
    if (!ids) return null;
    if (!replyDelivered(input.tool_response)) {
      dropCandidate(env, input.session_id, id);
      return null;
    }
    try {
      settle(env, input.session_id, ids, { how: "band", hooks: testHooks });
      dropCandidate(env, input.session_id, id);
    } catch (err) {
      logError(PLUGIN, EVENT, `could not settle the Band reply's edits: ${err?.message ?? err}`, env);
      return { systemMessage: failed(`could not settle the edits this Band reply showed (${err?.message ?? err}); they stay owed`) };
    }
    return null;
  }

  let paths = visibleEdits(input, { home: env.HOME });
  // The command text names targets a skipped `&&` or `||` branch never wrote.
  if (input.tool_name === "Bash") paths = paths.filter(writtenNow);
  if (!paths.length) return null;
  try {
    recordEdits(env, input, paths, { hooks: testHooks });
  } catch (err) {
    logError(PLUGIN, EVENT, `could not record the visible edit to ${paths.join(", ")}: ${err?.message ?? err}`, env);
    return { systemMessage: failed(`could not record the visible edit to ${paths.join(", ")}; that edit is not checked (${err?.message ?? err})`) };
  }
  return null;
}

// Off is checked before the runner reads stdin, so a payload under off prints and logs nothing;
// lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
