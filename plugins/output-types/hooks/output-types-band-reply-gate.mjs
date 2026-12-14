#!/usr/bin/env node
// hooks/output-types-band-reply-gate.mjs - the output-types plugin's PreToolUse hook on
// `mcp__jam__jam_reply_to_message`: checks a Band room reply before it is posted, in block mode
// only. Runs under lib/hook-runner.mjs: exit 0 always; a fault is one errors.log line and a
// systemMessage, never a deny.
//
// What it does: with `"block": true` in `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json`
// (and OUTPUT_TYPES_BLOCK not `off`), it runs two checks on `tool_input.text`:
//   1. every `**CLAIM**` and `**CITE**` statement has a receipt shape (lib/receipts.mjs), as at Stop;
//   2. the zero-label rule on this one reply: no label, at least zeroLabelMinChars characters, and
//      at least zeroLabelMinToolCalls counted tool calls in the current turn (the Band delivery
//      tools are not counted). It needs a readable transcript; without one it is skipped.
//      OUTPUT_TYPES_ZERO_LABEL=off turns it off.
// A finding is a deny, at most once per turn: the turn is keyed on prompt_id, else the transcript's
// turn opener uuid (lib/block.mjs), and claimed with its own `reply` claim, so the Stop block is
// not used up. The next reply in the same turn is allowed whatever it says, and the Stop hook warns
// about it once it is posted. With no turn key it allows. Block mode off, a passing reply, another
// tool, or OUTPUT_TYPES_CHECK=off → no output at all.
//
// How it fails: stdin not JSON, a thrown error, or no answer within the runner's 4 s → the runner
// logs it to ${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log and allows. A claim or a
// blocks.log line that cannot be written → allow, an errors.log line, and a systemMessage starting
// `output-types PreToolUse failed open:`. A non-string `tool_input.text` → allow and one
// skipped.log line (a systemMessage when that line cannot be written).
//
// handle() runs on a worker thread: it returns a plain object or null, never writes stdout or exits.

import { blocksLogPath, claimTurn, recordBlock, sessionKey, turnKey } from "../lib/block.mjs";
import { invokedDirectly, logError, runHook } from "../lib/hook-runner.mjs";
import { blockEnabled, extractStatements, logSkipped, missingReceipt, renderReplyDeny, skippedLogPath, zeroLabelConfig } from "../lib/receipts.mjs";
import { BAND_REPLY_TOOL, readSession, turnToolCalls } from "../lib/transcript.mjs";

export const GATE_FILE = "hooks/output-types-band-reply-gate.mjs";

const isOff = (env) => String(env.OUTPUT_TYPES_CHECK || "").toLowerCase() === "off";

/**
 * @param {object} input  the PreToolUse payload
 * @returns {object|null}  a PreToolUse deny, a failed-open { systemMessage }, or null (allow)
 */
export function handle(input, { env = process.env } = {}) {
  if (isOff(env) || !blockEnabled(env)) return null;
  if (input?.tool_name !== BAND_REPLY_TOOL) return null;
  const text = input?.tool_input?.text;
  if (typeof text !== "string") {
    const line = `PreToolUse ${BAND_REPLY_TOOL}: tool_input.text is ${text === null ? "null" : typeof text}, not a string; the reply was not checked`;
    if (logSkipped(line, env, new Date(), GATE_FILE)) return null;
    logError("output-types", "PreToolUse", `skipped.log could not be written (${skippedLogPath(env)}): ${line}`, env);
    return { systemMessage: `output-types PreToolUse failed open: skipped.log could not be written (${skippedLogPath(env)}); ${line}` };
  }
  // One bounded read, on demand, with sidechain entries dropped: the current turn is the main thread's.
  let session;
  const read = () => (session === undefined ? (session = typeof input.transcript_path === "string" && input.transcript_path ? readSession(input.transcript_path, { skipSidechain: true }) : null) : session);

  const statements = extractStatements(text);
  const findings = [];
  for (const s of statements) {
    const why = missingReceipt(s);
    if (why) findings.push({ statement: s, why });
  }
  let zero = null;
  if (!statements.length) {
    const config = zeroLabelConfig(env);
    const chars = text.trim().length;
    if (!config.off && chars >= config.minChars && read()) {
      const { count, boundaryFound } = turnToolCalls(read(), { ignore: config.ignore });
      if (count >= config.minToolCalls) zero = { count, boundaryFound, chars };
    }
  }
  if (!findings.length && !zero) return null;

  const key = turnKey(input, read);
  if (!key) return null;
  const sk = sessionKey(input);
  const claim = claimTurn(env, { sessionKey: sk, turnKey: key, kind: "reply" });
  if (claim === "spent") return null;
  if (claim !== "claimed") {
    const failed = `output-types PreToolUse failed open: could not record the deny (${claim.error}), so this Band reply was allowed`;
    logError("output-types", "PreToolUse", failed, env);
    return { systemMessage: failed };
  }
  if (!recordBlock(env, `PreToolUse denied session=${sk} turn=${key} findings=${findings.length} zeroLabel=${Boolean(zero)}`)) {
    // An unrecorded deny is not given (AGENTS.md item 6). The claim stays, so the next reply this turn is allowed too.
    const failed = `output-types PreToolUse failed open: could not record the deny in blocks.log (${blocksLogPath(env)}), so this Band reply was allowed`;
    logError("output-types", "PreToolUse", failed, env);
    return { systemMessage: failed };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: renderReplyDeny({ findings, zero, env }),
    },
  };
}

if (invokedDirectly(import.meta.url)) runHook("PreToolUse", import.meta.url, { plugin: "output-types" });
