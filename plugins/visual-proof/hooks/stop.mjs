#!/usr/bin/env node
// hooks/stop.mjs — the visual-proof plugin's Stop hook. Runs under lib/hook-runner.mjs: exit 0
// always; a fault is one errors.log line and a systemMessage, never a block.
//
// What it does: runs lib/verdict.mjs decide() on last_assistant_message against the session's
// unsettled visible edits. A message with an accepted `Visual proof:` line settles exactly the
// edits it was checked against; an invalid line beside it is named to the person. Without one, the turn is blocked once per last edit (the claim in
// lib/edits.mjs, shared with the Band reply gate) with the reason `visual-proof: you changed
// something visible (…) and this message shows no capture taken since. … add a line
// \`Visual proof: <absolute path to the image or video> — <what it shows>\` … To turn this off,
// set \`"mode": "off"\` in \`~/.config/visual-proof/config.json\`.` When the agent finishes again
// without one (stop_hook_active, or the claim already spent), the turn is allowed, the edits are
// settled as unproved, and the person sees one line: `visual-proof: N visible change(s) finished
// without proof: <files>`. A subagent still running (background_tasks) keeps it quiet: the parent
// stops again when the helper finishes. Observe mode records what it would have done and says
// nothing; off does nothing.
//
// How it fails: stdin not JSON, a throw, or no answer in 4 s → the runner logs it to
// ${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log and allows. The edit log unreadable →
// quiet and an errors.log line; a torn line in it is skipped. The claim cannot be written → allow,
// an errors.log line and a systemMessage `visual-proof Stop failed open: …`
// (evals/stop-claim-unwritable.scenario.json). A settle that cannot be written → the same, and
// the edits stay owed. On Codex (PLUGIN_ROOT set) a block prints as exit 2 with the reason on
// stderr (lib/harness.mjs codexRunOptions).
//
// handle(input, { env, testHooks }) — testHooks.afterRead runs between reading the log and
// writing the settle, in tests only.

import { invokedDirectly, logError, runHook } from "../lib/hook-runner.mjs";
import { codexRunOptions } from "../lib/harness.mjs";
import { PLUGIN, offBeforeStdin, readConfig } from "../lib/config.mjs";
import { claimEdit, observeOnce, readLog, sessionKey, settle } from "../lib/edits.mjs";
import { blockText, decide, rejectedLine, unprovedLine } from "../lib/verdict.mjs";

const EVENT = "Stop";
const failed = (why) => `${PLUGIN} ${EVENT} failed open: ${why}`;

export function handle(input, { env = process.env, testHooks = {} } = {}) {
  const cfg = readConfig(env);
  if (cfg.mode === "off") return null;
  if (cfg.error) logError(PLUGIN, EVENT, cfg.error, env);
  if (!input || typeof input !== "object") return null;
  const session = input.session_id;
  if (!sessionKey(session)) return null;
  const log = readLog(env, session);
  if (log.error) {
    logError(PLUGIN, EVENT, log.error, env);
    return null;
  }
  if (!log.unsettled.length) return null;
  testHooks.afterRead?.();
  const d = decide(
    {
      gate: "stop",
      mode: cfg.mode,
      log,
      text: typeof input.last_assistant_message === "string" ? input.last_assistant_message : "",
      stopHookActive: input.stop_hook_active === true,
      backgroundTasks: input.background_tasks,
      home: env.HOME,
      cwd: typeof input.cwd === "string" ? input.cwd : null,
    },
    {
      claim: (editId) => claimEdit(env, session, editId, { gate: "stop", hooks: testHooks }),
      observe: (entry) => {
        const why = observeOnce(env, session, "stop", entry);
        if (why) logError(PLUGIN, EVENT, why, env);
      },
    },
  );
  switch (d.kind) {
    case "settled": {
      const first = d.accepted[0];
      try {
        settle(env, session, d.ids, { how: first.kind === "none" ? "none" : "proof", proof: first.kind === "none" ? first.reason : first.path, hooks: testHooks });
      } catch (err) {
        logError(PLUGIN, EVENT, `could not settle: ${err?.message ?? err}`, env);
        return { systemMessage: failed(`could not record that the proof was given (${err?.message ?? err}); the edits stay owed`) };
      }
      const note = cfg.mode === "block" ? rejectedLine(d.rejected) : null;
      return note ? { systemMessage: note } : null;
    }
    case "unproved": {
      try {
        settle(env, session, d.ids, { how: "unproved", hooks: testHooks });
      } catch (err) {
        logError(PLUGIN, EVENT, `could not settle as unproved: ${err?.message ?? err}`, env);
      }
      return { systemMessage: unprovedLine(d.files) };
    }
    case "block":
      // The block is recorded by its claim file (claims/<sha of the last edit id>.json).
      return { decision: "block", reason: blockText({ gate: "stop", files: d.files, rejected: d.rejected }) };
    case "claim-failed":
      logError(PLUGIN, EVENT, `could not record the block: ${d.error}`, env);
      return { systemMessage: failed(`could not record the block (${d.error}), so this turn was allowed without a capture`) };
    default:
      return null;
  }
}

// Off is checked before the runner reads stdin, so a payload under off prints and logs nothing;
// lib/hook-runner.mjs stays a verbatim copy of plugin-kit's runner.
if (invokedDirectly(import.meta.url) && !offBeforeStdin(process.env)) runHook(EVENT, import.meta.url, { plugin: PLUGIN, quiet: false, ...codexRunOptions(EVENT) });
