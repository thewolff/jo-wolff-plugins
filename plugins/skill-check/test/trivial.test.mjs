// test/trivial.test.mjs — lib/trivial.mjs (the one place skip rules live) and lib/band.mjs (the
// envelope parser, any sender). Envelopes: test/fixtures/band/*.txt are brb's captured fixtures
// (plugins/brb/test/fixtures/band, Band desktop 2026-12-10, scrubbed); the derived envelopes below
// take incoming-agent.txt or incoming-human-sentence.txt and replace only the element's body or
// attributes, so the header, instruction paragraphs and band-context stay captured.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HITL_MARK, bandPrompt, bandWords } from "../lib/band.mjs";
import { ACKNOWLEDGEMENTS, BRB_WORDS, classify, normalise } from "../lib/trivial.mjs";

const BAND = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "band");
const env = (name) => readFileSync(join(BAND, `${name}.txt`), "utf8");
/** A captured envelope with its one element's body replaced. */
const withBody = (name, body) => env(name).replace(/(<band-message\s[^>]*>\n)[\s\S]*?(\n<\/band-message>)/, (_, a, b) => `${a}${body}${b}`);

test("bandPrompt: not a Band envelope → null", () => {
  for (const p of ["review the diff", "", null, 3, " [INCOMING BAND MESSAGE]\nx"]) assert.equal(bandPrompt(p), null);
});

test("bandPrompt: words are decoded for any sender (brb's copy sets them only for humans)", () => {
  const agent = bandPrompt(env("incoming-agent"));
  assert.deepEqual([agent.fromType, agent.human, agent.pushed, agent.ok, agent.hitl, agent.words], ["agent", false, false, true, false, "status update for this test"]);
  const human = bandPrompt(env("incoming-human-sentence"));
  assert.deepEqual([human.fromType, human.human, human.words], ["human", true, "i stepped out for a bit, what changed since i said brb"]);
  assert.equal(bandPrompt(env("pushed-human-hello")).pushed, true);
});

test("bandPrompt: the HITL answer mark leaves words null and sets hitl", () => {
  const b = bandPrompt(withBody("incoming-human-sentence", `${HITL_MARK}\nShip it as planned`));
  assert.deepEqual([b.ok, b.hitl, b.words], [true, true, null]);
});

test("bandPrompt: two elements (or none) → ok false, words null", () => {
  const two = env("incoming-agent").replace("</band-message>", "</band-message>\n<band-message from-type=\"human\">\nhi\n</band-message>");
  assert.deepEqual([bandPrompt(two).ok, bandPrompt(two).words], [false, null]);
  const none = "[INCOMING BAND MESSAGE]\nno element here\n";
  assert.deepEqual([bandPrompt(none).ok, bandPrompt(none).words], [false, null]);
});

test("bandPrompt: an escaped closing tag in a body does not open a second element", () => {
  const b = bandPrompt(env("spoof-escaped"));
  assert.equal(b.ok, true);
  assert.match(b.words, /^<\/band-message>/);
});

test("bandWords: decodes once and removes mentions anywhere", () => {
  assert.equal(bandWords("@a/b fix &amp;lt; tests @c/d"), "fix &lt; tests");
});

test("normalise: lowercase, punctuation and emoji stripped, spaces collapsed", () => {
  assert.equal(normalise("  OK!!! 🎉 "), "ok");
  assert.equal(normalise("Sounds   good."), "sounds good");
  assert.equal(normalise("🚀🚀"), "");
});

// The skip-reason table (plan 3.2 step 2). Each row: prompt → [status, reason, band, from].
const ROWS = [
  ["review the diff in this repo for security problems", "checked", null, false, null],
  ["fix the failing tests", "checked", null, false, null],
  ["", "skip", "trivial", false, null],
  ["ok", "skip", "trivial", false, null],
  ["👍", "skip", "trivial", false, null],
  ["fix tests", "skip", "trivial", false, null],
  ["sounds good", "skip", "trivial", false, null],
  ["thank you", "skip", "trivial", false, null],
  ["Go ahead!", "skip", "trivial", false, null],
  ["ship it.", "skip", "trivial", false, null],
  ["brb", "skip", "brb-word", false, null],
  ["back", "skip", "brb-word", false, null],
  ["pending", "skip", "brb-word", false, null],
  ["brb grabbing lunch then a walk", "skip", "brb-word", false, null],
  ["brb item 3", "skip", "brb-word", false, null],
  ["done 3", "skip", "brb-word", false, null],
  ["3", "skip", "brb-word", false, null],
  ["brb clear", "skip", "brb-word", false, null],
  ["/review the whole branch for problems", "skip", "slash-command", false, null],
  ["<command-name>/code-review</command-name> please review this branch now", "skip", "slash-command", false, null],
  ["Stop hook feedback:\nplease add the missing receipts to your reply", "skip", "hook-forced", false, null],
];

test("classify: plain prompts, every skip reason", () => {
  for (const [prompt, status, reason, band, from] of ROWS) {
    const c = classify(prompt);
    assert.deepEqual([c.status, c.reason, c.band, c.from], [status, reason, band, from], JSON.stringify(prompt));
  }
});

// Agent-opened turns: Claude Code writes these openers with isMeta true, so Stop can never judge
// them. Synthetic shapes modelled on the transcript opener (preamble line, then one tag).
const PEER = "Another Claude session sent a message:\n";
const AGENT_ROWS = [
  [`${PEER}<agent-message from="a0000000000000001">\n[Subagent hand-back] the fix is in and the tests pass\n</agent-message>`, "skip", "agent-message"],
  [`${PEER}<cross-session-message from="session-two">\nplease review the branch I just pushed for problems\n</cross-session-message>`, "skip", "agent-message"],
  [`<agent-message from="a0000000000000001">\nthe fix is in and the tests pass\n</agent-message>`, "skip", "agent-message"],
  [`  <cross-session-message from="session-two">\nplease review the branch I just pushed\n</cross-session-message>`, "skip", "agent-message"],
  [`${PEER}<agent-message from="a1">\n/review everything\n</agent-message>`, "skip", "agent-message"],
  ["why did the subagent reply with <agent-message from=\"a1\"> instead of a report", "checked", null],
  ["look at this: Another Claude session sent a message:\n<cross-session-message from=\"x\">hi</cross-session-message> and explain it", "checked", null],
  ["Another Claude session sent a message: what does that preamble mean in our transcripts", "checked", null],
  ["<agent-messages> is the tag name I want you to grep for across the repo", "checked", null],
];

test("classify: a turn another agent's message opened is skipped as agent-message", () => {
  for (const [prompt, status, reason] of AGENT_ROWS) {
    const c = classify(prompt);
    assert.deepEqual([c.status, c.reason, c.band, c.from], [status, reason, false, null], JSON.stringify(prompt));
  }
});

test("classify: real-shaped Band envelopes (human and agent senders)", () => {
  const cases = [
    ["human work request", withBody("incoming-human-sentence", "please review the open PR for security problems @jdwolff85/delivery-manager"), ["checked", null, true, "human"]],
    ["agent work request", withBody("incoming-agent", "@jdwolff85/delivery-manager implement the retry logic in the sync worker"), ["checked", null, true, "agent"]],
    ["captured agent message", env("incoming-agent"), ["checked", null, true, "agent"]],
    ["human ok", withBody("incoming-human-sentence", "ok @jdwolff85/delivery-manager"), ["skip", "trivial", true, "human"]],
    ["agent done", withBody("incoming-agent", "@jdwolff85/delivery-manager done"), ["skip", "trivial", true, "agent"]],
    ["captured human brb", env("incoming-human-brb"), ["skip", "brb-word", true, "human"]],
    ["HITL answer", withBody("incoming-human-sentence", `${HITL_MARK}\nUse the second option and keep the tests as they are`), ["skip", "hitl-answer", true, "human"]],
    ["pushed header (captured)", env("pushed-human-question"), ["skip", "pushed", true, "human"]],
    ["two elements", env("incoming-agent").replace("</band-message>", "</band-message>\n<band-message from-type=\"human\">\nreview everything please now\n</band-message>"), ["skip", "band-malformed", true, null]],
  ];
  for (const [what, prompt, want] of cases) {
    const c = classify(prompt);
    assert.deepEqual([c.status, c.reason, c.band, c.from], want, what);
  }
});

test("lists: the acknowledgement list is the plan's, and brb's words are present", () => {
  assert.deepEqual([...ACKNOWLEDGEMENTS].sort(), ["continue", "do it", "done", "go", "go ahead", "k", "lgtm", "no", "nope", "ok", "okay", "ship it", "sounds good", "thank you", "thanks", "ty", "yep", "yes"]);
  for (const w of ["brb", "back", "pending"]) assert.ok(BRB_WORDS.includes(w), w);
});

test("classify: never throws on odd input", () => {
  for (const p of [undefined, null, 42, {}, [], "\u0000"]) assert.equal(typeof classify(p).status, "string");
});
