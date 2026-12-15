// test/derive.mjs — DERIVED transcripts, not captured: each starts from the captured Band turn
// test/fixtures/cc-band-reply.jsonl (copied from plugins/output-types/test/fixtures, a redacted
// real Claude Code Band transcript) and inserts entries at stated indices. The Read result's text
// uses the Read tool's `<line number><tab>` prefix exactly as a captured Claude Code transcript on
// this machine shows it for a SKILL.md (tool_result content `1\t---\n2\tname: ask-graham\n…`,
// ~/.claude/projects/-Users-jowolff/62262cac-aadc-402e-81f1-0fc91fe3c7ec.jsonl, read 2026-12-14).
//
// Index map of cc-band-reply.jsonl: 0 the turn opener; 7 thinking; 8 the first Bash (…ted003);
// 9 its result; then Bash ×5, Write, Bash (8 work calls); 44 assistant text; 45 the Band reply
// (…ted021); 46 its result; 48 final text "Replied in the room.".

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES } from "./helpers.mjs";

export const BAND_REPLY = "mcp__jam__jam_reply_to_message";
/** The captured Band turn's opener `promptId` (the Stop payload's prompt_id for that turn). */
export const CAPTURED_PROMPT = "00000000-0000-4000-8000-000000000002";
export const SECOND_PROMPT = "00000000-0000-4000-8000-0000000000ff";
export const captured = () => readFileSync(join(FIXTURES, "cc-band-reply.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

let n = 0;
const uuid = () => `derived-${String(++n).padStart(4, "0")}`;
export const asst = (parts, extra = {}) => ({ type: "assistant", uuid: uuid(), message: { role: "assistant", content: parts }, ...extra });
export const result = (id, text, isError = false) => ({ type: "user", uuid: uuid(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] } });
export const text = (t) => ({ type: "text", text: t });
export const use = (id, name, input) => ({ type: "tool_use", id, name, input });
export const reply = (id, t) => use(id, BAND_REPLY, { message_id: "11111111-1111-4111-8111-111111111111", text: t });

/** The captured entries with `inserts` ({ at, entries }) applied, highest index first. */
export function derive(inserts) {
  const entries = captured();
  for (const { at, entries: add } of [...inserts].sort((a, b) => b.at - a.at)) entries.splice(at, 0, ...add);
  return entries;
}

/** The captured entries with the parts of entry `at` replaced. */
export function replaceParts(entries, at, parts) {
  const copy = structuredClone(entries);
  copy[at].message.content = parts;
  return copy;
}

export const SKILL_MD = "1\t---\n2\tname: research\n3\tdescription: Goes to primary sources before deciding.\n4\t---\n5\t\n6\t# Research\n";

export const DERIVED = {
  /** A posted reply `Skills: research` before the first Bash; a final text `Skills: code-review` after the work. */
  "band-statement-first": () => derive([
    { at: 7, entries: [asst([reply("d-reply-1", "On it.\nSkills: research")]), result("d-reply-1", "Reply posted")] },
    { at: 49, entries: [asst([text("Skills: code-review")])] },
  ]),
  /** Text `Skills: none` before the first Bash; a later posted reply with `Skills: research`. */
  "text-statement-first": () => derive([
    { at: 7, entries: [asst([text("Skills: none")])] },
    { at: 45, entries: [asst([reply("d-reply-2", "Skills: research")]), result("d-reply-2", "Reply posted")] },
  ]),
  /** One Bash whose tool_use part (same id) is written into two split entries, one result. Used alone, not with the captured turn. */
  "dup-work-at-threshold": () => {
    const [opener] = captured();
    return [opener, asst([use("d-bash-1", "Bash", { command: "ls" })]), asst([use("d-bash-1", "Bash", { command: "ls" })]), result("d-bash-1", "a\nb")];
  },
  /** One Skill call whose part appears twice with the same id, and a second distinct Skill call. */
  "dup-skill": () => {
    const [opener] = captured();
    return [opener, asst([use("d-skill-1", "Skill", { skill: "research" })]), asst([use("d-skill-1", "Skill", { skill: "research" })]), result("d-skill-1", "Launching skill: research"), asst([use("d-skill-2", "Skill", { skill: "research" })]), result("d-skill-2", "Launching skill: research")];
  },
  /** A posted reply with `Skills: research`, repeated with the same id in a later split entry after a Bash. */
  "dup-band-reply": () => {
    const [opener] = captured();
    return [opener, asst([reply("d-reply-3", "Skills: research")]), asst([use("d-bash-2", "Bash", { command: "ls" })]), result("d-bash-2", "x"), asst([reply("d-reply-3", "Skills: research")]), result("d-reply-3", "Reply posted")];
  },
  /** A denied reply `Skills: research` (error result), then the captured work, then a posted reply `Skills: code-review`. */
  "denied-band-reply": () => derive([
    { at: 7, entries: [asst([reply("d-reply-4", "Skills: research")]), result("d-reply-4", "output-types: this reply has unreceipted labels", true)] },
    { at: 49, entries: [asst([reply("d-reply-5", "Skills: code-review")]), result("d-reply-5", "Reply posted")] },
  ]),
  /** A tool_use part with no id (adds no work). */
  "no-id-part": () => {
    const [opener] = captured();
    return [opener, asst([{ type: "tool_use", name: "Bash", input: { command: "ls" } }])];
  },
  /** An assistant entry whose content is a plain string. */
  "string-content": () => {
    const [opener] = captured();
    return [opener, { type: "assistant", uuid: uuid(), message: { role: "assistant", content: "Skills: none" } }, asst([use("d-bash-3", "Bash", { command: "ls" })]), result("d-bash-3", "x")];
  },
  /** A Read of /x/research/SKILL.md with the captured line-number prefix, then a Bash. */
  "read-skill-file": () => {
    const [opener] = captured();
    return [opener, asst([use("d-read-1", "Read", { file_path: "/x/research/SKILL.md" })]), result("d-read-1", SKILL_MD), asst([use("d-bash-4", "Bash", { command: "ls" })]), result("d-bash-4", "x")];
  },
  /** The same Read with an error result. */
  "read-skill-file-error": () => {
    const [opener] = captured();
    return [opener, asst([use("d-read-2", "Read", { file_path: "/x/research/SKILL.md" })]), result("d-read-2", "<tool_use_error>File does not exist.</tool_use_error>", true)];
  },
  /**
   * Two turns in one transcript: the captured Band turn (opener promptId CAPTURED_PROMPT, 8 work
   * calls, no declaration), then a second opener for SECOND_PROMPT whose turn loads a skill and
   * runs one Bash. Stop for the earlier prompt must judge only the first turn.
   */
  "two-openers": () => [
    ...captured(),
    { type: "user", uuid: uuid(), promptId: SECOND_PROMPT, message: { role: "user", content: "now fix the bug you found" } },
    asst([use("d-skill-4", "Skill", { skill: "research" })]), result("d-skill-4", "Launching skill: research"),
    asst([use("d-bash-5", "Bash", { command: "ls" })]), result("d-bash-5", "x"),
  ],
  /** A Skill call and text `Skills: research, tdd`, both after the first Bash. */
  "skill-and-statement": () => derive([
    { at: 10, entries: [asst([use("d-skill-3", "Skill", { skill: "research" })]), result("d-skill-3", "Launching skill: research"), asst([text("Skills: research, tdd")])] },
  ]),
};

/** Write entries as a JSONL file in a temp dir; returns its path. */
export function writeTranscript(entries) {
  const p = join(mkdtempSync(join(tmpdir(), "skill-check-tx-")), "t.jsonl");
  writeFileSync(p, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
  return p;
}
