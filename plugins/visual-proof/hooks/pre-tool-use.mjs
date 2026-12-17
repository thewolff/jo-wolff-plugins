#!/usr/bin/env node
// hooks/pre-tool-use.mjs — the visual-proof plugin's Band reply gate: PreToolUse on
// mcp__jam__jam_reply_to_message. Runs under lib/hook-runner.mjs: exit 0 always; a fault is one
// errors.log line and a systemMessage, never a deny.
//
// What it does: in a Band room the person reads the room reply, not the final message, so the
// reply's text goes through the same decision as Stop (lib/verdict.mjs decide()). It never
// settles anything itself: an accepted `Visual proof:` line is saved as a candidate (this call's
// tool_use_id and the edit ids it was checked against), and only the PostToolUse of the same
// call, with a result that says the reply was delivered, settles those ids. With no accepted line
// it denies the reply once per last edit (the claim it shares with Stop), with the text
// `visual-proof: you changed something visible (…) and this reply shows no capture taken since. …
// Then call jam_reply_to_message again with the same message_id. To turn this off, set
// \`"mode": "off"\` in \`~/.config/visual-proof/config.json\`.` A second reply for the same edit
// is allowed and settles nothing; Stop settles those edits as unproved later. Observe mode records
// and allows; off does nothing; any other tool is not looked at.
//
// How it fails: stdin not JSON, a throw, or no answer in 4 s → the runner logs it to
// ${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log and allows. The edit log unreadable →
// allow and an errors.log line. The claim or the candidate cannot be written → allow, an
// errors.log line and a systemMessage `visual-proof PreToolUse failed open: …`
// (evals/pre-tool-use-claim-unwritable.scenario.json). A reply whose `text` is not a string is
// not checked.
//
// handle(input, { env, testHooks }) — testHooks.afterRead runs between reading the log and
// writing the candidate, in tests only.

import { invokedDirectly, logError, runHook } from "../lib/hook-runner.mjs";
import { codexRunOptions } from "../lib/harness.mjs";
import { PLUGIN, offBeforeStdin, readConfig } from "../lib/config.mjs";
import { claimEdit, observeOnce, readLog, saveCandidate, sessionKey } from "../lib/edits.mjs";
import { BAND_TOOL, blockText, decide, rejectedLine } from "../lib/verdict.mjs";

const EVENT = "PreToolUse";
const failed = (why) => `${PLUGIN} ${EVENT} failed open: ${why}`;

export function handle(input, { env = process.env, testHooks = {} } = {}) {
  const cfg = readConfig(env);
  if (cfg.mode === "off") return null;
  if (cfg.error) logError(PLUGIN, EVENT, cfg.error, env);
  if (!input || typeof input !== "object" || input.tool_name !== BAND_TOOL) return null;
  const session = input.session_id;
  const text = input.tool_input?.text;
  if (!sessionKey(session) || typeof text !== "string") return null;
  const log = readLog(env, session);
  if (log.error) {
    logError(PLUGIN, EVENT, log.error, env);
    return null;
  }
  if (!log.unsettled.length) return null;
  testHooks.afterRead?.();
  const d = decide(
    { gate: "band", mode: cfg.mode, log, text, home: env.HOME, cwd: typeof input.cwd === "string" ? input.cwd : null },
    {
      claim: (editId) => claimEdit(env, session, editId, { gate: "band", hooks: testHooks }),
      observe: (entry) => {
        const why = observeOnce(env, session, "band", entry);
        if (why) logError(PLUGIN, EVENT, why, env);
      },
    },
  );
  switch (d.kind) {
    case "settled": {
      const id = typeof input.tool_use_id === "string" && input.tool_use_id ? input.tool_use_id : null;
      if (!id) return null;
      try {
        saveCandidate(env, session, id, d.ids, { hooks: testHooks });
      } catch (err) {
        logError(PLUGIN, EVENT, `could not save the reply's candidate: ${err?.message ?? err}`, env);
        return { systemMessage: failed(`could not save what this Band reply shows (${err?.message ?? err}); the edits stay owed`) };
      }
      const note = cfg.mode === "block" ? rejectedLine(d.rejected) : null;
      return note ? { systemMessage: note } : null;
    }
    case "block":
      return { hookSpecificOutput: { hookEventName: EVENT, permissionDecision: "deny", permissionDecisionReason: blockText({ gate: "band", files: d.files, rejected: d.rejected }) } };
    case "claim-failed":
      logError(PLUGIN, EVENT, `could not record the deny: ${d.error}`, env);
      return { systemMessage: failed(`could not record the deny (${d.error}), so this Band reply was allowed without a capture`) };
    default:
      return null;
  }
}

// Off is checked before the runner reads stdin, so a payload under off prints and logs nothing;
// lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
