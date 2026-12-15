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
