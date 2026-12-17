// verdict.mjs — the one decision both gates call: Stop on the final message, and the Band reply
// gate (PreToolUse on mcp__jam__jam_reply_to_message) on the reply's text.
//
//   decide({ gate, mode, log, text, stopHookActive, backgroundTasks, home }, { claim, observe })
//
// In order, first match wins:
//   1. mode off, or no unsettled visible edit                       → { kind: "quiet" }
//   2. Stop only: background_tasks holds a running subagent          → { kind: "quiet" } (nothing
//      settled: the parent stops again when the helper finishes)
//   3. an accepted `Visual proof:` line                              → { kind: "settled", ids }
//      (Stop settles the ids; the Band gate saves them as a candidate)
//   4. mode observe                                                  → { kind: "observed", would }
//      (observe() records it once per last edit; nothing is shown)
//   5. stop_hook_active is true, or claim() says the last edit's block
//      is already spent                                              → { kind: "unproved", ids }
//      (Stop settles the ids as unproved and shows the person one line; the Band gate allows)
//   6. claim() made the claim                                        → { kind: "block", ids }
//   7. claim() could not write                                       → { kind: "claim-failed", error }
// `ids` are always exactly the unsettled edit records that were read and checked: an edit
// recorded after the read stays owed whatever the order of the writes.

import { relative } from "node:path";
import { lastEdit } from "./edits.mjs";
import { checkProof } from "./proof.mjs";

export const MAX_FILES_SHOWN = 5;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Whether a Stop payload's background_tasks holds a subagent still running. */
export function helperRunning(backgroundTasks) {
  return Array.isArray(backgroundTasks) && backgroundTasks.some((t) => isObject(t) && t.type === "subagent" && t.status === "running");
}

/** The distinct files of `edits`, shown relative to `cwd` when inside it. */
export function filesOf(edits, cwd) {
  const out = [];
  for (const e of edits) {
    const rel = typeof cwd === "string" && cwd && (e.path === cwd || e.path.startsWith(`${cwd}/`)) ? relative(cwd, e.path) : e.path;
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

/** "`a`, `b` and 3 more" for at most MAX_FILES_SHOWN files. */
export function fileList(files) {
  const shown = files.slice(0, MAX_FILES_SHOWN).map((f) => `\`${f}\``);
  const more = files.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

/**
 * The text the agent reads when it is blocked (Stop) or its reply is denied (the Band gate).
 * `rejected` lines lead, with their reasons.
 */
export function blockText({ gate, files, rejected = [] }) {
  const what = gate === "band" ? "this reply" : "this message";
  const lead = rejected.length ? `visual-proof: the \`Visual proof:\` line does not count: ${rejected.map((r) => r.why).join("; ")}. ` : "";
  const retry = gate === "band" ? " Then call jam_reply_to_message again with the same message_id." : "";
  return `${lead}visual-proof: you changed something visible (${fileList(files)}) and ${what} shows no capture taken since. Open the changed page or screen, capture it, and add a line \`Visual proof: <absolute path to the image or video> — <what it shows>\`. Send the file too if you have \`SendUserFile\` or a Band artifact tool. Nothing visible, or not finished? Add \`Visual proof: none — <why>\`.${retry} To turn this off, set \`"mode": "off"\` in \`~/.config/visual-proof/config.json\`.`;
}

/** The line that names proof lines that did not count beside one that did, or null. */
export function rejectedLine(rejected) {
  return rejected?.length ? `visual-proof: accepted, but another \`Visual proof:\` line does not count: ${rejected.map((r) => r.why).join("; ")}` : null;
}

/** The one line the person sees when visible changes finished without proof. */
export function unprovedLine(files) {
  return `visual-proof: ${files.length} visible change(s) finished without proof: ${fileList(files)}`;
}

/**
 * @param {object} s
 *   gate: "stop" | "band"; mode: "off" | "observe" | "block"; log: lib/edits.mjs readLog result;
 *   text: the final message or the reply; stopHookActive; backgroundTasks; home (for ~/ paths); cwd
 * @param {object} io
 *   claim(editId) → "claimed" | "spent" | { error }   the shared single-block claim
 *   observe(entry) → anything                          observe mode's record (once per last edit)
 *   check(text, opts) → lib/proof.mjs checkProof result (tests replace it)
 */
export function decide(s, { claim, observe = () => {}, check = checkProof } = {}) {
  if (s.mode === "off") return { kind: "quiet", why: "off" };
  const unsettled = s.log?.unsettled ?? [];
  if (!unsettled.length) return { kind: "quiet", why: "nothing owed" };
  if (s.gate === "stop" && helperRunning(s.backgroundTasks)) return { kind: "quiet", why: "helper running" };
  const last = lastEdit(unsettled);
  const ids = unsettled.map((e) => e.id);
  const files = filesOf(unsettled, s.cwd);
  const result = check(s.text, { lastEdit: last, home: s.home });
  if (result.accepted.length) return { kind: "settled", ids, files, accepted: result.accepted, rejected: result.rejected };
  if (s.mode === "observe") {
    const would = s.gate === "stop" && s.stopHookActive === true ? "unproved" : "block";
    observe({ gate: s.gate, would, ids, files, lastEditId: last.id, rejected: result.rejected });
    return { kind: "observed", would, ids, files };
  }
  if (s.gate === "stop" && s.stopHookActive === true) return { kind: "unproved", ids, files };
  const c = claim(last.id);
  if (c === "spent") return { kind: "unproved", ids, files };
  if (c === "claimed") return { kind: "block", ids, files, rejected: result.rejected, lastEditId: last.id };
  return { kind: "claim-failed", ids, files, error: c?.error ?? String(c) };
}

// ---- the Band reply ----

/** The Band room reply tool the reply gate and the settling PostToolUse match. */
export const BAND_TOOL = "mcp__jam__jam_reply_to_message";

/**
 * Whether a Band reply's tool result says it was delivered. Only the success shape captured from
 * real replies counts (test/fixtures/jam-reply-results.json): the JSON text
 * `{"detail":"staged disposition for <id>","staged":true}`, given as a string, as MCP text content
 * blocks, or parsed. An error flag, any other text, or nothing at all is not delivered, so the
 * edits stay owed.
 */
export function replyDelivered(response) {
  let v = response;
  if (isObject(v) && (v.isError === true || v.is_error === true)) return false;
  if (isObject(v) && Array.isArray(v.content)) v = v.content;
  if (Array.isArray(v)) v = v.map((c) => (isObject(c) && typeof c.text === "string" ? c.text : "")).join("");
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return false;
    }
  }
  return isObject(v) && v.staged === true;
}
