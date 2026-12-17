// test/walk.test.mjs — lib/walk.mjs, the one-pass turn walk, on the captured Band turn
// (fixtures/cc-band-reply.jsonl), the captured ask-graham turn
// (fixtures/claude-code/new-idea.transcript.jsonl, from plugins/ask-graham/fixtures/claude-code)
// and the DERIVED transcripts of test/derive.mjs.

import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readSession, toolCallsOf, turnStartIndex } from "../lib/transcript.mjs";
import { codexWalk, completedResult, skillNameOf, verdictOf, walkClaude, walkItems } from "../lib/walk.mjs";
import { CAPTURED_PROMPT, DERIVED, SECOND_PROMPT, SKILL_MD, asst, captured, derive, reply, result, use, writeTranscript } from "./derive.mjs";
import { FIXTURES } from "./helpers.mjs";

const walkOf = (entries) => walkClaude({ entries, whole: true });
const pick = (w, keys) => Object.fromEntries(keys.map((k) => [k, w[k]]));
const ORDERS = ["declared", "invoked", "statementOrder", "skillOrder"];

/** The self-check: every canonical call classified exactly once. */
function assertSelfCheck(entries, w) {
  const turn = entries.slice(turnStartIndex(entries) + 1);
  assert.equal(w.counts.work + w.counts.invoked + w.counts.ignored, toolCallsOf(turn).length);
  assert.equal(w.counts.work, w.work);
}

test("captured Band turn: work 8, no declaration, no invocation; verdict fail at minToolCalls 1", () => {
  const entries = captured();
  const w = walkOf(entries);
  assert.deepEqual([w.work, w.declared, w.invoked, w.firstSkill, w.statementOrder, w.skillOrder, w.order], [8, null, [], null, "-", "-", "-"]);
  assert.deepEqual(w.firstWork, { turnOffset: 8, partIndex: 0, entryUuid: entries[8].uuid });
  assert.equal(w.openerUuid, entries[0].uuid);
  assert.equal(verdictOf(w, 1), "fail");
  assert.equal(verdictOf(w, 9), "exempt-notools");
  assertSelfCheck(entries, w);
});

test("captured ask-graham turn: invoked is the Skill call", () => {
  const s = readSession(join(FIXTURES, "claude-code", "new-idea.transcript.jsonl"));
  const w = walkClaude(s);
  assert.deepEqual(w.invoked, [{ name: "ask-graham:ask-graham", via: "skill-tool" }]);
  assert.equal(w.skillOrder, "before");
  assert.equal(verdictOf(w, 1), "pass-skill");
  assertSelfCheck(s.entries, w);
});

test("band-statement-first (SC-008): the earlier reply wins over the later text", () => {
  const e = DERIVED["band-statement-first"]();
  const w = walkOf(e);
  assert.deepEqual(w.declared.names, ["research"]);
  assert.deepEqual([w.declared.none, w.declared.source, w.declared.text], [false, "band-reply", "Skills: research"]);
  assert.deepEqual(pick(w, ORDERS.slice(1)), { invoked: [], statementOrder: "before", skillOrder: "-" });
  assert.equal(w.order, "before");
  assert.equal(verdictOf(w, 1), "pass-statement");
  assertSelfCheck(e, w);
});

test("text-statement-first: the earlier text wins over the later reply", () => {
  const e = DERIVED["text-statement-first"]();
  const w = walkOf(e);
  assert.deepEqual([w.declared.none, w.declared.names, w.declared.source, w.statementOrder], [true, [], "assistant-text", "before"]);
  assert.equal(verdictOf(w, 1), "pass-none");
  assertSelfCheck(e, w);
});

test("dup-work-at-threshold (SC-012): one call written twice is one call", () => {
  const e = DERIVED["dup-work-at-threshold"]();
  const w = walkOf(e);
  assert.equal(w.work, 1);
  assert.deepEqual(w.firstWork, { turnOffset: 1, partIndex: 0, entryUuid: e[1].uuid });
  assert.equal(verdictOf(w, 2), "exempt-notools");
  assert.equal(verdictOf(w, 1), "fail");
  assertSelfCheck(e, w);
});

test("dup-skill (SC-012): one invocation per distinct id, firstSkill at the first occurrence", () => {
  const e = DERIVED["dup-skill"]();
  const w = walkOf(e);
  assert.deepEqual(w.invoked, [{ name: "research", via: "skill-tool" }, { name: "research", via: "skill-tool" }]);
  assert.deepEqual(w.firstSkill, { turnOffset: 1, partIndex: 0, entryUuid: e[1].uuid });
  assertSelfCheck(e, w);
});

test("dup-band-reply (SC-012): the declaration sits at the first occurrence", () => {
  const e = DERIVED["dup-band-reply"]();
  const w = walkOf(e);
  assert.deepEqual(w.declared.pos, { turnOffset: 1, partIndex: 0, entryUuid: e[1].uuid });
  assert.deepEqual([w.declared.names, w.statementOrder, w.work], [["research"], "before", 1]);
  assertSelfCheck(e, w);
});

test("denied-band-reply: a reply with an error result does not count; the posted one after the work does", () => {
  const e = DERIVED["denied-band-reply"]();
  const w = walkOf(e);
  assert.deepEqual([w.declared.names, w.declared.source, w.statementOrder], [["code-review"], "band-reply", "after"]);
  assertSelfCheck(e, w);
});

test("no-id-part adds no work; string-content is one text part", () => {
  const a = walkOf(DERIVED["no-id-part"]());
  assert.deepEqual([a.work, a.firstWork, a.counts], [0, null, { work: 0, invoked: 0, ignored: 0 }]);
  assert.equal(verdictOf(a, 1), "exempt-notools");
  const e = DERIVED["string-content"]();
  const b = walkOf(e);
  assert.deepEqual([b.declared.none, b.declared.pos, b.statementOrder], [true, { turnOffset: 1, partIndex: 0, entryUuid: e[1].uuid }, "before"]);
});

test("read-skill-file: a Read of a SKILL.md whose result shows `name:` is an invocation; with an error it is work", () => {
  const e = DERIVED["read-skill-file"]();
  const w = walkOf(e);
  assert.deepEqual([w.invoked, w.work, w.skillOrder], [[{ name: "research", via: "read" }], 1, "before"]);
  assertSelfCheck(e, w);
  const bad = walkOf(DERIVED["read-skill-file-error"]());
  assert.deepEqual([bad.invoked, bad.work], [[], 1]);
});

test("skill-and-statement (SC-007): pass-skill keeps its declaration; both orders after", () => {
  const e = DERIVED["skill-and-statement"]();
  const w = walkOf(e);
  assert.deepEqual(w.invoked, [{ name: "research", via: "skill-tool" }]);
  assert.deepEqual([w.declared.names, w.statementOrder, w.skillOrder, w.order], [["research", "tdd"], "after", "after", "after"]);
  assert.equal(verdictOf(w, 1), "pass-skill");
  assertSelfCheck(e, w);
});

test("a Skill part without a usable input.skill is neither an invocation nor work", () => {
  const [opener] = captured();
  const e = [opener, { type: "assistant", uuid: "x1", message: { content: [{ type: "tool_use", id: "s1", name: "Skill", input: { skill: "" } }] } }];
  const w = walkOf(e);
  assert.deepEqual([w.invoked, w.work, w.counts.ignored], [[], 0, 1]);
});

test("no turn opener, or no session → unchecked no-turn", () => {
  assert.deepEqual(walkClaude(null), { unchecked: "no-turn" });
  assert.deepEqual(walkClaude({ entries: [{ type: "assistant", message: { content: [] } }], whole: true }), { unchecked: "no-turn" });
  assert.equal(verdictOf({ unchecked: "no-turn" }, 1), "unchecked");
});

test("a torn file: torn lines are skipped, nothing throws", () => {
  const p = writeTranscript(captured());
  const s = readSession(p);
  s.entries.push({ type: "assistant", message: { content: [null, 3, { type: "tool_use", id: 5 }, { type: "text", text: 7 }] } });
  assert.doesNotThrow(() => walkClaude(s));
});

test("skillNameOf: the frontmatter name, with or without the Read prefix; none outside the frontmatter", () => {
  assert.equal(skillNameOf("1\t---\n2\tname: research\n3\t---\n"), "research");
  assert.equal(skillNameOf("---\nname: ask-graham\ndescription: x\n---\nbody"), "ask-graham");
  assert.equal(skillNameOf("50\tsome text\n51\tname: not-frontmatter\n"), null);
  assert.equal(skillNameOf("cat: /x/SKILL.md: No such file or directory"), null);
  assert.equal(skillNameOf(""), null);
});

// SC-R1 (inspection round 2): a Skill call counts as a loaded skill only when its result is
// present and not an error. A failed or still-pending Skill call is neither an invocation nor
// work (it is counted ignored), so a turn of work after it with no declaration is `fail`.
for (const [label, entries] of [
  ["failed (is_error result)", [asst([use("sk-1", "Skill", { skill: "research" })]), result("sk-1", "Unknown skill: research", true)]],
  ["pending (no result)", [asst([use("sk-1", "Skill", { skill: "research" })])]],
]) {
  test(`SC-R1: a ${label} Skill call then work, no declaration: not invoked, verdict fail`, () => {
    const e = derive([{ at: 1, entries }]);
    const w = walkOf(e);
    assert.deepEqual([w.invoked, w.firstSkill, w.declared, w.work], [[], null, null, 8]);
    assert.equal(verdictOf(w, 1), "fail");
    assertSelfCheck(e, w);
  });
}

// Prompt correlation (cross-lab review): with promptId the walk starts at that prompt's opener and
// stops at the next opener for another prompt, never at the last opener in the transcript.
test("two openers, promptId of the earlier: only the earlier turn is walked (fail, work 8)", () => {
  const e = DERIVED["two-openers"]();
  const w = walkClaude({ entries: e, whole: true }, { promptId: CAPTURED_PROMPT });
  assert.deepEqual([w.work, w.invoked, w.declared, w.openerUuid], [8, [], null, e[0].uuid]);
  assert.equal(verdictOf(w, 1), "fail");
  const second = e.findIndex((x) => x.promptId === SECOND_PROMPT);
  assert.equal(w.counts.work + w.counts.invoked + w.counts.ignored, toolCallsOf(e.slice(1, second)).length);
});

test("two openers, promptId of the later: only the later turn is walked (pass-skill, work 1)", () => {
  const e = DERIVED["two-openers"]();
  const w = walkClaude({ entries: e, whole: true }, { promptId: SECOND_PROMPT });
  const second = e.findIndex((x) => x.promptId === SECOND_PROMPT);
  assert.deepEqual([w.work, w.invoked, w.openerUuid], [1, [{ name: "research", via: "skill-tool" }], e[second].uuid]);
  assert.equal(verdictOf(w, 1), "pass-skill");
});

test("two openers, no promptId (the legacy call): the last opener is the turn, unchanged", () => {
  const w = walkOf(DERIVED["two-openers"]());
  assert.deepEqual([w.work, w.invoked.length], [1, 1]);
});

test("an opener repeating the same promptId does not end the turn", () => {
  const e = captured();
  e.splice(20, 0, { type: "user", uuid: "same-prompt-opener", promptId: CAPTURED_PROMPT, message: { role: "user", content: "[BAND MESSAGE PUSHED INTO ACTIVE TURN]\nx" } });
  assert.equal(walkClaude({ entries: e, whole: true }, { promptId: CAPTURED_PROMPT }).work, 8);
});

test("no opener carries the promptId (or it is not a string): unchecked opener-unmatched; no opener at all: no-turn", () => {
  const e = DERIVED["two-openers"]();
  assert.deepEqual(walkClaude({ entries: e, whole: true }, { promptId: "someone-else" }), { unchecked: "opener-unmatched" });
  assert.deepEqual(walkClaude({ entries: e, whole: true }, { promptId: null }), { unchecked: "opener-unmatched" });
  assert.deepEqual(walkClaude({ entries: [{ type: "assistant", message: { content: [] } }], whole: true }, { promptId: CAPTURED_PROMPT }), { unchecked: "no-turn" });
  assert.deepEqual(walkClaude(null, { promptId: CAPTURED_PROMPT }), { unchecked: "no-turn" });
});

test("Codex: the walk is selected by turn_id, so a later turn in the same log is not judged against an earlier one", () => {
  const prompts = [{ turn_id: "t1", ts: "2026-12-14T00:00:00Z" }, { turn_id: "t2", ts: "2026-12-14T00:05:00Z" }];
  const calls = [
    { turn_id: "t1", tool_use_id: "c1", tool_name: "Bash", tool_input: { command: "ls" }, response_text: "x" },
    { turn_id: "t2", tool_use_id: "c2", tool_name: "Bash", tool_input: { command: "cat /x/research/SKILL.md" }, response_text: SKILL_MD },
    { turn_id: "t2", tool_use_id: "c3", tool_name: "Bash", tool_input: { command: "ls" }, response_text: "x" },
  ];
  const w1 = codexWalk({ calls, prompts, turnId: "t1", lastMessage: "done", minToolCalls: 1 });
  assert.deepEqual([w1.work, w1.invoked, verdictOf(w1, 1)], [1, [], "fail"]);
  const w2 = codexWalk({ calls, prompts, turnId: "t2", lastMessage: "done", minToolCalls: 1 });
  assert.deepEqual([w2.work, w2.invoked.length, verdictOf(w2, 1)], [1, 1, "pass-skill"]);
});

test("SC-R1 control: the same Skill call with a successful result is invoked, verdict pass-skill", () => {
  const e = derive([{ at: 1, entries: [asst([use("sk-1", "Skill", { skill: "research" })]), result("sk-1", "Launching skill: research")] }]);
  const w = walkOf(e);
  assert.deepEqual(w.invoked, [{ name: "research", via: "skill-tool" }]);
  assert.equal(verdictOf(w, 1), "pass-skill");
  assertSelfCheck(e, w);
});

// Round 3 (cross-lab review): an interrupted result is not a completed one. transcript.mjs records
// `interrupted` apart from `isError` (toolUseResult.interrupted, or the harness's interrupt marker),
// so a result can carry the SKILL.md frontmatter with isError false and still be interrupted.
const interrupted = (id, text) => ({ ...result(id, text), toolUseResult: { interrupted: true } });

test("completedResult: present, not an error, not interrupted", () => {
  assert.equal(completedResult({ text: SKILL_MD, isError: false, interrupted: false }), true);
  assert.equal(completedResult({ text: "", isError: false }), true);
  assert.equal(completedResult(null), false);
  assert.equal(completedResult(undefined), false);
  assert.equal(completedResult({ text: SKILL_MD, isError: true, interrupted: false }), false);
  assert.equal(completedResult({ text: SKILL_MD, isError: false, interrupted: true }), false);
});

test("walkItems: a Skill call whose result is isError false, interrupted true, is not an invocation", () => {
  const items = [{ kind: "call", call: { id: "s1", name: "Skill", input: { skill: "research" }, result: { text: "Launching skill: research", isError: false, interrupted: true } }, pos: { turnOffset: 1, partIndex: 0 } }];
  const w = walkItems(items);
  assert.deepEqual([w.invoked, w.firstSkill, w.counts], [[], null, { work: 0, invoked: 0, ignored: 1 }]);
});

test("interrupted SKILL.md Read (frontmatter text, isError false, interrupted true): work, not invoked; verdict fail", () => {
  const [opener] = captured();
  const e = [opener, asst([use("i-read-1", "Read", { file_path: "/x/research/SKILL.md" })]), interrupted("i-read-1", SKILL_MD), asst([use("i-bash-1", "Bash", { command: "ls" })]), result("i-bash-1", "x")];
  const calls = toolCallsOf(e.slice(1));
  assert.deepEqual([calls[0].result.isError, calls[0].result.interrupted, calls[0].result.text], [false, true, SKILL_MD]);
  const w = walkOf(e);
  assert.deepEqual([w.invoked, w.firstSkill, w.work], [[], null, 2]);
  assert.equal(verdictOf(w, 1), "fail");
  assertSelfCheck(e, w);
});

test("interrupted Skill call (isError false, interrupted true) then work: not invoked, ignored, verdict fail", () => {
  const e = derive([{ at: 1, entries: [asst([use("i-sk-1", "Skill", { skill: "research" })]), interrupted("i-sk-1", "Launching skill: research")] }]);
  const w = walkOf(e);
  assert.deepEqual([w.invoked, w.firstSkill, w.declared, w.work], [[], null, null, 8]);
  assert.equal(verdictOf(w, 1), "fail");
  assertSelfCheck(e, w);
});

test("interrupted Band reply (isError false, interrupted true): its Skills: line does not declare", () => {
  const e = derive([{ at: 1, entries: [asst([reply("i-reply-1", "Skills: research")]), interrupted("i-reply-1", "Reply posted")] }]);
  const w = walkOf(e);
  assert.deepEqual([w.declared, w.work], [null, 8]);
  assert.equal(verdictOf(w, 1), "fail");
  assertSelfCheck(e, w);
  const control = walkOf(derive([{ at: 1, entries: [asst([reply("i-reply-1", "Skills: research")]), result("i-reply-1", "Reply posted")] }]));
  assert.deepEqual([control.declared?.source, verdictOf(control, 1)], ["band-reply", "pass-statement"]);
});

test("walkItems: a `Skills:` line only inside a fenced block, in text or a Band reply, declares nothing; a real one after it does", () => {
  const fenced = "Example:\n```\nSkills: none\n```";
  const pos = { turnOffset: 1, partIndex: 0 };
  const reply = { kind: "call", call: { id: "b1", name: "mcp__jam__jam_reply_to_message", input: { text: fenced }, result: { text: "ok", isError: false } }, posted: true, pos };
  assert.equal(walkItems([{ kind: "text", text: fenced, pos }, reply]).declared, null);
  const w = walkItems([{ kind: "text", text: `${fenced}\n**Skills:** research`, pos }]);
  assert.deepEqual([w.declared.names, w.declared.text], [["research"], "**Skills:** research"]);
});
