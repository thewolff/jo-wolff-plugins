// test/transcript.test.mjs — the copied lib/transcript.mjs: it is output-types' file plus a
// provenance header, and its turn reader behaves on the captured fixtures as skill-check relies on.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_IGNORE_TOOLS, readSession, toolCallsOf, turnStartIndex } from "../lib/transcript.mjs";
import { FIXTURES, ROOT } from "./helpers.mjs";

const SOURCE = join(ROOT, "..", "output-types", "lib", "transcript.mjs");

test("the copy equals output-types' lib/transcript.mjs below its provenance header (in the repository only)", { skip: !existsSync(SOURCE) && "output-types is not beside this plugin" }, () => {
  const mine = readFileSync(join(ROOT, "lib", "transcript.mjs"), "utf8").split("\n");
  const source = readFileSync(SOURCE, "utf8");
  assert.match(mine[0], /^\/\/ COPIED, not imported, from plugins\/output-types\/lib\/transcript\.mjs/);
  assert.equal(mine.slice(4).join("\n"), source);
});

test("the ignore list holds Skill, ToolSearch, TodoWrite, Agent, Task and both Band tools", () => {
  for (const t of ["Skill", "ToolSearch", "TodoWrite", "Agent", "Task", "mcp__jam__jam_reply_to_message", "mcp__jam__jam_no_reply"]) assert.ok(DEFAULT_IGNORE_TOOLS.includes(t), t);
});

test("captured Band turn: opener at 0, nine canonical calls after it", () => {
  const s = readSession(join(FIXTURES, "cc-band-reply.jsonl"));
  assert.equal(turnStartIndex(s.entries), 0);
  const calls = toolCallsOf(s.entries.slice(1));
  assert.equal(calls.length, 9);
  assert.equal(calls.filter((c) => !DEFAULT_IGNORE_TOOLS.includes(c.name)).length, 8);
});

test("captured ask-graham turn: the isMeta Stop-hook feedback is not a turn opener", () => {
  const s = readSession(join(FIXTURES, "claude-code", "new-idea.transcript.jsonl"));
  const i = turnStartIndex(s.entries);
  assert.equal(typeof s.entries[i].message.content, "string");
  assert.match(s.entries[i].message.content, /^I have an idea/);
});

test("a missing file is null", () => {
  assert.equal(readSession("/nonexistent/x.jsonl"), null);
});
