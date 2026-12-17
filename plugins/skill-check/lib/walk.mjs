// walk.mjs — the one-pass turn walk and the verdict (PLAN.md 3.2 Stop steps 2-3).
//
// The turn's text parts and tool calls are walked once, in order, so a statement from assistant
// text and one from a Band reply are ordered against each other and against the first work call
// (SC-008). Per tool_use part, the id rule comes first (SC-012): a part with no string id, or an
// id already seen in this walk, is skipped entirely, so one call that Claude Code writes into two
// split assistant entries is one call. Its name, input and result are the canonical call's
// (lib/transcript.mjs toolCallsOf: first tool_use per id, first tool_result).
//
//   text part             the first accepted `Skills:` line sets `declared` (source assistant-text)
//   Band reply            posted (a completed result, see below) with an accepted `Skills:` line
//                         in input.text sets `declared` (band-reply); never work
//   Skill, input.skill    with a completed result: an invocation { name, via: "skill-tool" };
//                         pending, failed or interrupted: ignored; never work
//   Read of a SKILL.md    whose result is completed and shows a frontmatter `name:` line: an
//                         invocation { name, via: "read" }; otherwise work
//
// A completed result (completedResult) is present, not an error and not interrupted
// (lib/transcript.mjs resultOf records `interrupted` apart from `isError`: an interrupt, a
// rejection or a cancelled sibling). Empty content is not rejected there: a Read with no
// frontmatter in its text is already not a load, and a Skill or Band reply result's text is not
// read.
//   other ignore-list     (DEFAULT_IGNORE_TOOLS) ignored
//   anything else         work
//
// Self-check: work + invocations + ignored = the canonical call count (counts, asserted in tests).
// A position is { turnOffset, partIndex, entryUuid }: the entry's index counted from the turn
// opener (opener 0) after sidechain entries are dropped, the part's index in that entry, its uuid.
//
// walkClaude(session, { promptId }) → the walk, or { unchecked: "no-turn" } when there is no
// session or no turn opener in it. Without `promptId` the turn is the last opener onward. With it
// (the Stop hook passes the marker's promptId), the turn is the opener whose `promptId` field
// (Claude Code writes it on every user entry; the payload's prompt_id is the same value, see the
// captured ask-graham Stop payload and transcript) equals it, bounded by the next opener for a
// different prompt, so a later turn already in the transcript is never judged against an earlier
// marker; no such opener (the transcript has no promptId, or the tail window missed it) →
// { unchecked: "opener-unmatched" }. verdictOf(walk, minToolCalls) → the verdict, first match wins: unchecked,
// exempt-notools, pass-skill, pass-none, pass-statement, fail.
//
// Codex (PLAN.md 3.2b): codexWalk runs the same walk over the turn's calls from skill-check's
// Codex tool log (selected by the payload's turn_id, prompt line and calls alike, so a later turn
// in the log is never judged against this one), in toolHistory's order (oldest first, first line per tool_use_id), then
// last_assistant_message as one more text source positioned `end`. A skill load there is a Bash
// call that lib/harness.mjs plainFileRead accepts as a plain read of one `…/SKILL.md`, not
// truncated, whose own recorded result shows the frontmatter `name:` (ask-graham's merged rule,
// widened to any skill). Before any negative verdict the history must be trusted; the first
// failing check makes the verdict unchecked with its reason: log-missing, log-incomplete (an
// `.incomplete` marker line timed at or after this turn's prompt, or one that does not parse),
// turn-start-missing (no prompt line for this turn), record-truncated (a fail-shaped turn with a
// truncated call), reply-shape-unknown (a fail-shaped turn with an mcp__jam__ call that is not a
// known Band tool). The log keeps no success or error field for a call, so a Band reply's
// delivery is unknown: its `Skills:` line never declares on Codex, and a fail-shaped turn whose
// only statement is in a Band reply is unchecked / reply-delivery-unknown (checked first).
// CODEX_DETECTORS_CONFIRMED stays false until the live captures of a Codex skill
// read and a Codex Band reply exist (plan task 8); while false, a Codex fail never blocks.
//
// How it fails: nothing here throws on content; a part of the wrong shape is skipped.

import { DEFAULT_IGNORE_TOOLS, isTurnStart, toolCallsOf, turnStartIndex } from "./transcript.mjs";
import { findStatement } from "./statement.mjs";
import { plainFileRead, shellCommand } from "./harness.mjs";

/** Whether the Codex skill-load and Band-reply detectors are confirmed by captures (plan task 8). */
export const CODEX_DETECTORS_CONFIRMED = false;
const KNOWN_JAM = new Set(["mcp__jam__jam_reply_to_message", "mcp__jam__jam_no_reply"]);

export const BAND_REPLY_TOOL = "mcp__jam__jam_reply_to_message";
export const VERDICTS = Object.freeze(["unchecked", "exempt-notools", "pass-skill", "pass-none", "pass-statement", "fail"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A tool result that is present, not an error and not interrupted. */
export const completedResult = (r) => isObject(r) && r.isError !== true && r.interrupted !== true;
const contentOf = (entry) => entry?.message?.content ?? entry?.content;

/**
 * The frontmatter `name:` value of a SKILL.md read's result text, or null. Lines may carry the
 * Claude Read tool's `<digits><tab>` prefix. The first line must be `---`, and `name:` must come
 * before the closing `---`.
 */
export function skillNameOf(text) {
  if (typeof text !== "string") return null;
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\d+\t/, ""));
  if (lines[0]?.trim() !== "---") return null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") return null;
    const m = /^name:\s*(\S.*?)\s*$/.exec(lines[i]);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, "$2");
  }
  return null;
}

/** a precedes b (both positions; `end` never precedes anything). */
function precedes(a, b) {
  if (!a || a.end) return false;
  if (!b) return true;
  if (b.end) return true;
  return a.turnOffset < b.turnOffset || (a.turnOffset === b.turnOffset && a.partIndex < b.partIndex);
}

function orderOf(pos, firstWork) {
  if (!pos) return "-";
  if (pos.end) return "end";
  return !firstWork || precedes(pos, firstWork) ? "before" : "after";
}

/**
 * The shared walk over a sequence of items: { kind: "text", text, pos } | { kind: "call", call, pos }
 * with call = { id, name, input, result: { text, isError, interrupted? } | null, truncated? }. `skillLoad(call)`
 * returns an invocation for a file-read skill load, or null. Items arrive with the id rule
 * already applied.
 */
export function walkItems(items, { skillLoad = () => null, ignore = DEFAULT_IGNORE_TOOLS } = {}) {
  const skip = new Set(ignore);
  const w = { work: 0, firstWork: null, invoked: [], firstSkill: null, declared: null, counts: { work: 0, invoked: 0, ignored: 0 } };
  const declare = (text, source, pos) => {
    if (w.declared) return;
    const s = findStatement(text);
    if (s) w.declared = { none: s.none, names: s.names, text: s.text, source, pos };
  };
  for (const item of items) {
    if (item.kind === "text") {
      declare(item.text, item.source ?? "assistant-text", item.pos);
      continue;
    }
    const { call, pos } = item;
    if (call.name === BAND_REPLY_TOOL) {
      const posted = item.posted ?? completedResult(call.result);
      if (posted && typeof call.input?.text === "string") declare(call.input.text, "band-reply", pos);
      w.counts.ignored++;
      continue;
    }
    if (call.name === "Skill") {
      // Only a completed, successful Skill call loads a skill (SC-R1): a pending call (no
      // result), an error result or an interrupted one is counted ignored, neither invoked nor work.
      if (typeof call.input?.skill === "string" && call.input.skill !== "" && completedResult(call.result)) {
        w.invoked.push({ name: call.input.skill, via: "skill-tool" });
        w.firstSkill ??= pos;
        w.counts.invoked++;
      } else w.counts.ignored++;
      continue;
    }
    const loaded = skillLoad(call);
    if (loaded) {
      w.invoked.push(loaded);
      w.firstSkill ??= pos;
      w.counts.invoked++;
      continue;
    }
    if (skip.has(call.name)) {
      w.counts.ignored++;
      continue;
    }
    w.work++;
    w.counts.work++;
    w.firstWork ??= pos;
  }
  w.statementOrder = orderOf(w.declared?.pos, w.firstWork);
  w.skillOrder = orderOf(w.firstSkill, w.firstWork);
  const orders = [w.statementOrder, w.skillOrder];
  w.order = orders.includes("before") ? "before" : orders.includes("after") ? "after" : "-";
  return w;
}

/** Claude: a Read of a `…/SKILL.md` whose result is completed and shows the frontmatter name. */
function claudeSkillLoad(call) {
  if (call.name !== "Read" || typeof call.input?.file_path !== "string" || !call.input.file_path.endsWith("/SKILL.md")) return null;
  if (!completedResult(call.result)) return null;
  const name = skillNameOf(call.result.text);
  return name ? { name, via: "read" } : null;
}

/**
 * The turn's [start, end) in `entries`: the last opener to the end, or with `promptId` given, the
 * first opener whose `promptId` field equals it up to the next opener whose `promptId` differs.
 * { unchecked } when there is no opener, or no opener for that prompt.
 */
function turnRange(entries, opts) {
  if (!("promptId" in opts)) {
    const start = turnStartIndex(entries);
    return start < 0 ? { unchecked: "no-turn" } : { start, end: entries.length };
  }
  const openers = [];
  entries.forEach((e, i) => isTurnStart(e) && openers.push(i));
  if (!openers.length) return { unchecked: "no-turn" };
  const { promptId } = opts;
  const start = typeof promptId === "string" && promptId ? openers.find((i) => entries[i].promptId === promptId) : undefined;
  if (start === undefined) return { unchecked: "opener-unmatched" };
  const next = openers.find((i) => i > start && entries[i].promptId !== promptId);
  return { start, end: next ?? entries.length };
}

export function walkClaude(session, opts = {}) {
  const entries = (session?.entries ?? []).filter((e) => e?.isSidechain !== true);
  const range = turnRange(entries, opts ?? {});
  if (range.unchecked) return { unchecked: range.unchecked };
  const { start, end } = range;
  const turn = entries.slice(start + 1, end);
  const canonical = new Map(toolCallsOf(turn).map((c) => [c.id, c]));
  const seen = new Set();
  const items = [];
  turn.forEach((entry, i) => {
    if (!entry || entry.type !== "assistant") return;
    const content = contentOf(entry);
    const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    parts.forEach((p, partIndex) => {
      if (!isObject(p)) return;
      const pos = { turnOffset: i + 1, partIndex, entryUuid: typeof entry.uuid === "string" ? entry.uuid : null };
      if (p.type === "text" && typeof p.text === "string") items.push({ kind: "text", text: p.text, pos });
      else if (p.type === "tool_use") {
        if (typeof p.id !== "string" || seen.has(p.id)) return;
        seen.add(p.id);
        const call = canonical.get(p.id);
        if (call) items.push({ kind: "call", call, pos });
      }
    });
  });
  const w = walkItems(items, { skillLoad: claudeSkillLoad });
  const opener = entries[start].uuid;
  return { ...w, openerUuid: typeof opener === "string" ? opener : null };
}

/** Codex: a plain one-file read of a `…/SKILL.md`, not truncated, whose own result shows `name:`. */
function codexSkillLoad(call) {
  if (call.truncated) return null;
  const path = plainFileRead(shellCommand({ tool_name: call.name, tool_input: call.input }));
  if (!path || !path.endsWith("/SKILL.md")) return null;
  const name = skillNameOf(call.result?.text);
  return name ? { name, via: "shell-read" } : null;
}

/**
 * Whether an `.incomplete` marker taints a turn whose prompt was recorded at `promptTs`: null text
 * (no marker) never does; a line that does not start with an ISO time, or one timed at or after
 * the prompt, does. `text` is the marker's content, or undefined when it exists but cannot be read.
 */
export function incompleteTaints(text, promptTs) {
  if (text === null) return false;
  if (typeof text !== "string") return true;
  const start = Date.parse(promptTs ?? "");
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const at = Date.parse(line.split(" ")[0]);
    if (!Number.isFinite(at) || !Number.isFinite(start) || at >= start) return true;
  }
  return false;
}

/**
 * The Codex turn walk: { calls, prompts } from toolHistory / promptHistory (null when no readable
 * log), `incomplete` the marker text (null none, undefined unreadable), the turn id, the
 * last_assistant_message and minToolCalls. Returns the walk, or { unchecked: <reason> }.
 */
export function codexWalk({ calls, prompts, incomplete = null, turnId, lastMessage, minToolCalls }) {
  if (calls === null && prompts === null) return { unchecked: "log-missing" };
  const opened = (prompts ?? []).find((p) => p.turn_id === turnId);
  if (incompleteTaints(incomplete, opened?.ts)) return { unchecked: "log-incomplete" };
  if (!opened) return { unchecked: "turn-start-missing" };
  const turnCalls = (calls ?? []).filter((c) => c.turn_id === turnId);
  const items = turnCalls.map((c, i) => ({
    kind: "call",
    call: { id: c.tool_use_id, name: c.tool_name, input: c.tool_input && typeof c.tool_input === "object" ? c.tool_input : {}, result: { text: c.response_text ?? "", isError: false }, truncated: c.truncated === true },
    pos: { turnOffset: i + 1, partIndex: 0, entryUuid: c.tool_use_id },
    // The tool log keeps a response only as text, with no success or error field, so a Band
    // reply's delivery cannot be established (SC-R2): its `Skills:` line never declares here.
    posted: false,
  }));
  if (typeof lastMessage === "string") items.push({ kind: "text", text: lastMessage, pos: { end: true } });
  const w = { ...walkItems(items, { skillLoad: codexSkillLoad }), openerUuid: null };
  if (verdictOf(w, minToolCalls) === "fail") {
    if (turnCalls.some((c) => c.tool_name === BAND_REPLY_TOOL && typeof c.tool_input?.text === "string" && findStatement(c.tool_input.text))) return { unchecked: "reply-delivery-unknown" };
    if (turnCalls.some((c) => c.truncated === true)) return { unchecked: "record-truncated" };
    if (turnCalls.some((c) => /^mcp__jam__/.test(c.tool_name) && !KNOWN_JAM.has(c.tool_name))) return { unchecked: "reply-shape-unknown" };
  }
  return w;
}

export function verdictOf(walk, minToolCalls) {
  if (!walk || walk.unchecked) return "unchecked";
  if (walk.work < minToolCalls) return "exempt-notools";
  if (walk.invoked.length) return "pass-skill";
  if (walk.declared?.none) return "pass-none";
  if (walk.declared) return "pass-statement";
  return "fail";
}
