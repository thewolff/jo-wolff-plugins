#!/usr/bin/env node
// hooks/codex-tool-log.mjs — skill-check's Codex tool-log recorder (PLAN.md 3.2b; brb's and
// ask-graham's recorder with this plugin's name). Registered only in hooks/hooks.codex.json, which
// only Codex reads (declared in hooks/codex-only-entries.json); Claude Code never runs it, and as
// a second guard it does nothing unless lib/harness.mjs says the harness is Codex (PLUGIN_ROOT set).
//
// PostToolUse (matcher *)  append the call to ${XDG_STATE_HOME:-~/.local/state}/skill-check/codex-tools/<session_id>.jsonl
// SessionStart             move this plugin's tool-log files idle for more than 7 days to the Trash
//
// The turn's prompt line is written by hooks/user-prompt-submit.mjs, only for a checked turn in
// observe or block mode, so this file has no UserPromptSubmit entry. Mode `off` (config or
// SKILL_CHECK=off / SKILL_CHECK_MODE=off) and mode `inject` record nothing and clean nothing.
//
// It never prints: PostToolUse additionalContext reaches the model on Codex, so the runner is
// quiet. How it fails: a write fault, stdin that is not JSON, or no answer at the deadline is one
// line in ${XDG_STATE_HOME:-~/.local/state}/skill-check/errors.log and exit 0 with nothing on stdout.

import { invokedDirectly, runHook } from "../lib/hook-runner.mjs";
import { cleanToolLogs, harnessOf, recordToolCall } from "../lib/harness.mjs";
import { offBeforeStdin, readConfig } from "../lib/config.mjs";
import { PLUGIN } from "../lib/records.mjs";

export function handle(input, { env }) {
  if (harnessOf(env) !== "codex") return null;
  const { mode } = readConfig(env);
  if (mode !== "observe" && mode !== "block") return null;
  switch (input.hook_event_name) {
    case "PostToolUse":
      recordToolCall(PLUGIN, input, { env });
      break;
    case "SessionStart":
      cleanToolLogs(PLUGIN, { env });
      break;
  }
  return null;
}

// Off is checked before the runner reads stdin, so a malformed payload under off prints and logs
// nothing (SC-R3); lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook("codex-tool-log", import.meta.url, { plugin: PLUGIN, quiet: true });
