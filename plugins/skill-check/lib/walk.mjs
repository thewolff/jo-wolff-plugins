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
//   Band reply            posted (result present and not an error, the rule of bandReplies) with
//                         an accepted `Skills:` line in input.text sets `declared` (band-reply);
//                         never work
//   Skill, input.skill    an invocation { name, via: "skill-tool" }; never work
//   Read of a SKILL.md    whose result is not an error and shows a frontmatter `name:` line: an
//                         invocation { name, via: "read" }; otherwise work
//   other ignore-list     (DEFAULT_IGNORE_TOOLS) ignored
//   anything else         work
//
// Self-check: work + invocations + ignored = the canonical call count (counts, asserted in tests).
// A position is { turnOffset, partIndex, entryUuid }: the entry's index counted from the turn
// opener (opener 0) after sidechain entries are dropped, the part's index in that entry, its uuid.
//
// walkClaude(session) → the walk, or { unchecked: "no-turn" } when there is no session or no turn
// opener in it. verdictOf(walk, minToolCalls) → the verdict, first match wins: unchecked,
// exempt-notools, pass-skill, pass-none, pass-statement, fail.
//
// How it fails: nothing here throws on content; a part of the wrong shape is skipped.

import { DEFAULT_IGNORE_TOOLS, isTurnStart, toolCallsOf, turnStartIndex } from "./transcript.mjs";
import { findStatement } from "./statement.mjs";

export const BAND_REPLY_TOOL = "mcp__jam__jam_reply_to_message";
export const VERDICTS = Object.freeze(["unchecked", "exempt-notools", "pass-skill", "pass-none", "pass-statement", "fail"]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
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
 * with call = { id, name, input, result: { text, isError } | null, truncated? }. `skillLoad(call)`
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
      const posted = item.posted ?? (call.result !== null && call.result !== undefined && !call.result.isError);
      if (posted && typeof call.input?.text === "string") declare(call.input.text, "band-reply", pos);
      w.counts.ignored++;
      continue;
    }
    if (call.name === "Skill") {
      if (typeof call.input?.skill === "string" && call.input.skill !== "") {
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

/** Claude: a Read of a `…/SKILL.md` whose result is not an error and shows the frontmatter name. */
function claudeSkillLoad(call) {
  if (call.name !== "Read" || typeof call.input?.file_path !== "string" || !call.input.file_path.endsWith("/SKILL.md")) return null;
  if (!call.result || call.result.isError) return null;
  const name = skillNameOf(call.result.text);
  return name ? { name, via: "read" } : null;
}

export function walkClaude(session) {
  const entries = (session?.entries ?? []).filter((e) => e?.isSidechain !== true);
  const start = turnStartIndex(entries);
  if (start < 0 || !isTurnStart(entries[start])) return { unchecked: "no-turn" };
  const turn = entries.slice(start + 1);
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

export function verdictOf(walk, minToolCalls) {
  if (!walk || walk.unchecked) return "unchecked";
  if (walk.work < minToolCalls) return "exempt-notools";
  if (walk.invoked.length) return "pass-skill";
  if (walk.declared?.none) return "pass-none";
  if (walk.declared) return "pass-statement";
  return "fail";
}
