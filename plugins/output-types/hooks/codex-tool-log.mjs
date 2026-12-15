#!/usr/bin/env node
// hooks/codex-tool-log.mjs — output-types's Codex tool-log recorder (plan U3). Registered only in
// hooks/hooks.codex.json, which only Codex reads (declared in hooks/codex-only-entries.json);
// Claude Code never runs it, and as a second guard it does nothing unless lib/harness.mjs says
// the harness is Codex (PLUGIN_ROOT set).
//
// PostToolUse (matcher *)  append the call to ${XDG_STATE_HOME:-~/.local/state}/output-types/codex-tools/<session_id>.jsonl
// SessionStart             move this plugin's tool-log files idle for more than 7 days to the Trash
//
// It never prints: PostToolUse additionalContext reaches the model on Codex, so the runner is
// quiet. How it fails: a write fault, stdin that is not JSON, or no answer at the deadline is one
// line in ${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log and exit 0 with nothing on stdout.

import { invokedDirectly, runHook } from "../lib/hook-runner.mjs";
import { cleanToolLogs, harnessOf, recordToolCall } from "../lib/harness.mjs";

const PLUGIN = "output-types";

export function handle(input, { env }) {
  if (harnessOf(env) !== "codex") return null;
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

if (invokedDirectly(import.meta.url)) runHook("codex-tool-log", import.meta.url, { plugin: PLUGIN, quiet: true });
