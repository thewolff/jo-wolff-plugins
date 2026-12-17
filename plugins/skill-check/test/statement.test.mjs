// test/statement.test.mjs — lib/statement.mjs parseStatement, deep-equal against the plan's table
// (PLAN.md section 3.3: the values a prototype produced on 2026-12-14), plus findStatement's line.

import test from "node:test";
import assert from "node:assert/strict";
import { findStatement, parseStatement } from "../lib/statement.mjs";

const TABLE = [
  ["Skills: none", { none: true, names: [] }],
  ["**Skills:** none", { none: true, names: [] }],
  ["**Skills**: none", { none: true, names: [] }],
  ["**Skills: none**", { none: true, names: [] }],
  ["__Skills:__ **none**", { none: true, names: [] }],
  ["Skills: none.", { none: true, names: [] }],
  ["*Skills:* a, b", { none: false, names: ["a", "b"] }],
  ["*Skills: a, b*", { none: false, names: ["a", "b"] }],
  ["_Skills_: `a:b`, c", { none: false, names: ["a:b", "c"] }],
  ["text\n**Skills:** spec-and-plan, research\nmore", { none: false, names: ["spec-and-plan", "research"] }],
  ["skills are useful", null],
  ["Skills:", null],
];

for (const [input, want] of TABLE) {
  test(`parseStatement(${JSON.stringify(input)})`, () => assert.deepEqual(parseStatement(input), want));
}

test("parseStatement: the singular label, case-insensitive", () => {
  assert.deepEqual(parseStatement("skill: research"), { none: false, names: ["research"] });
  assert.deepEqual(parseStatement("SKILLS: NONE"), { none: true, names: [] });
});

test("parseStatement: a bulleted line is not accepted in v1", () => {
  assert.equal(parseStatement("- Skills: research"), null);
});

test("parseStatement: non-strings are null", () => {
  for (const v of [undefined, null, 3, {}, []]) assert.equal(parseStatement(v), null);
});

test("findStatement: the accepted line verbatim, capped at 300 characters", () => {
  assert.deepEqual(findStatement("intro\n**Skills:** research, tdd\nrest"), { none: false, names: ["research", "tdd"], text: "**Skills:** research, tdd" });
  assert.equal(findStatement(`Skills: ${"x".repeat(400)}`).text.length, 300);
});

// A `Skills:` line inside a fenced code block is an example, not the agent's declaration.
const FENCED = [
  ["```\nSkills: none\n```", null],
  ["~~~\nSkills: none\n~~~", null],
  ["intro\n   ```md\n**Skills:** research\n   ```\nrest", null],
  ["```\nSkills: none\n````\n", null],
  ["text\n```\nSkills: none", null],
  ["````\n```\nSkills: none\n```\n", null],
  ["```\n~~~\nSkills: none\n~~~\n", null],
  ["``` js\nSkills: none\n```\nSkills: research", { none: false, names: ["research"] }],
  ["```\nx\n````\nSkills: research", { none: false, names: ["research"] }],
  ["    ```\nSkills: none", { none: true, names: [] }],
];

for (const [input, want] of FENCED) {
  test(`parseStatement ignores fenced lines: ${JSON.stringify(input)}`, () => assert.deepEqual(parseStatement(input), want));
}

test("findStatement: a real line after a fenced example is found, with its text verbatim", () => {
  const text = "Example:\n\n```text\nSkills: none\n```\n\n**Skills:** spec-and-plan\n";
  assert.deepEqual(findStatement(text), { none: false, names: ["spec-and-plan"], text: "**Skills:** spec-and-plan" });
});

test("findStatement: CRLF text with a fenced example, then a real line", () => {
  assert.deepEqual(findStatement("```\r\nSkills: none\r\n```\r\nSkills: research\r\n"), { none: false, names: ["research"], text: "Skills: research" });
});
