// test/user-prompt-submit.test.mjs — hooks/user-prompt-submit.mjs as a spawned process. The
// payload shape is ask-graham's captured UserPromptSubmit
// (plugins/ask-graham/fixtures/claude-code/new-idea.UserPromptSubmit-1.payload.json: session_id,
// transcript_path, cwd, prompt_id, permission_mode, hook_event_name, prompt).

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { INJECT_TEXT } from "../lib/text.mjs";
import { HITL_MARK } from "../lib/band.mjs";
import { FIXTURES, box, errorsLog, ofKind, records, runHook, stateRoot, walkFiles } from "./helpers.mjs";

const payload = (prompt, extra = {}) => ({ session_id: "s1", transcript_path: "/t/s1.jsonl", cwd: "/w", prompt_id: "p1", permission_mode: "default", hook_event_name: "UserPromptSubmit", prompt, ...extra });
const WORK = "review the diff in this repo for security problems";
const band = (name) => readFileSync(join(FIXTURES, "band", `${name}.txt`), "utf8");

test("the inject text is exact and under 300 characters", () => {
  assert.equal(INJECT_TEXT, "skill-check: before your first tool call this turn, check your skill list for skills that apply to this request. Load each one that applies with the Skill tool, and write one line `Skills: <name>, <name>` naming them, or `Skills: none` if none apply.");
  assert.ok(INJECT_TEXT.length < 300, String(INJECT_TEXT.length));
});

test("a work prompt gets the exact additionalContext and a checked marker", () => {
  const { env } = box();
  const r = runHook("user-prompt-submit", payload(WORK), env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: INJECT_TEXT } });
  const [m] = ofKind(records(env, "s1"), "marker");
  assert.equal(m.v, 1);
  assert.deepEqual([m.session, m.promptId, m.mode, m.status, m.reason, m.band, m.from, m.transcriptPath, m.harness], ["s1", "p1", "observe", "checked", null, false, null, "/t/s1.jsonl", "claude"]);
  assert.match(m.at, /^\d{4}-\d\d-\d\dT/);
});

test("a second call with the same prompt_id: exists, no rewrite, no error", () => {
  const { env } = box();
  runHook("user-prompt-submit", payload(WORK), env);
  const before = records(env, "s1");
  const r = runHook("user-prompt-submit", payload("ok"), env);
  assert.equal(r.status, 0);
  assert.deepEqual(records(env, "s1"), before);
  assert.deepEqual(errorsLog(env), []);
});

test("each skip prints nothing and writes a skip marker with its reason", () => {
  const cases = [
    ["ok", "trivial", false],
    ["brb", "brb-word", false],
    ["back", "brb-word", false],
    ["/code-review", "slash-command", false],
    ["Stop hook feedback: add receipts", "hook-forced", false],
    [band("pushed-human-question"), "pushed", true],
    [band("incoming-human-sentence").replace(/(<band-message\s[^>]*>\n)[\s\S]*?(\n<\/band-message>)/, `$1${HITL_MARK}\nthe second option please$2`), "hitl-answer", true],
  ];
  for (const [prompt, reason, isBand] of cases) {
    const { env } = box();
    const r = runHook("user-prompt-submit", payload(prompt), env);
    assert.deepEqual([r.status, r.stdout], [0, ""], reason);
    const [m] = ofKind(records(env, "s1"), "marker");
    assert.deepEqual([m.status, m.reason, m.band], ["skip", reason, isBand], reason);
  }
});

test("a Band agent work request injects; the marker says band and from agent", () => {
  const { env } = box();
  const r = runHook("user-prompt-submit", payload(band("incoming-agent").replace("status update for this test", "implement the retry logic in the sync worker")), env);
  assert.equal(r.json.hookSpecificOutput.additionalContext, INJECT_TEXT);
  const [m] = ofKind(records(env, "s1"), "marker");
  assert.deepEqual([m.status, m.band, m.from], ["checked", true, "agent"]);
});

test("mode inject still writes the marker, with mode inject", () => {
  const { env } = box({ config: { mode: "inject" } });
  const r = runHook("user-prompt-submit", payload(WORK), env);
  assert.equal(r.json.hookSpecificOutput.additionalContext, INJECT_TEXT);
  assert.equal(ofKind(records(env, "s1"), "marker")[0].mode, "inject");
});

test("mode off (file, SKILL_CHECK, SKILL_CHECK_MODE): silent and writes nothing at all", () => {
  for (const [config, extraEnv] of [[{ mode: "off" }, {}], [undefined, { SKILL_CHECK: "off" }], ["{not json", { SKILL_CHECK: "off" }], [undefined, { SKILL_CHECK_MODE: "off" }]]) {
    const { env } = box({ config, extraEnv });
    const r = runHook("user-prompt-submit", payload(WORK), env);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], JSON.stringify(extraEnv));
    assert.deepEqual(walkFiles(stateRoot(env)), [], JSON.stringify(extraEnv));
  }
});

test("no prompt_id: still injects, writes no record", () => {
  const { env } = box();
  const p = payload(WORK);
  delete p.prompt_id;
  const r = runHook("user-prompt-submit", p, env);
  assert.equal(r.json.hookSpecificOutput.additionalContext, INJECT_TEXT);
  assert.deepEqual(walkFiles(stateRoot(env)), []);
});

test("unreadable config fails open: observe defaults, injects, one errors.log line and a systemMessage", () => {
  const { env } = box({ config: "{not json" });
  const r = runHook("user-prompt-submit", payload(WORK), env);
  assert.equal(r.json.hookSpecificOutput.additionalContext, INJECT_TEXT);
  assert.match(r.json.systemMessage, /^skill-check UserPromptSubmit failed open: /);
  assert.equal(errorsLog(env).length, 1);
  assert.equal(ofKind(records(env, "s1"), "marker")[0].mode, "observe");
});

test("marker write fails: still injects, errors.log line, systemMessage", () => {
  const { env } = box();
  mkdirSync(join(stateRoot(env), "turns"), { recursive: true });
  chmodSync(join(stateRoot(env), "turns"), 0o555);
  try {
    const r = runHook("user-prompt-submit", payload(WORK), env);
    assert.equal(r.status, 0);
    assert.equal(r.json.hookSpecificOutput.additionalContext, INJECT_TEXT);
    assert.equal(r.json.systemMessage, "skill-check UserPromptSubmit failed open: could not record the turn");
    assert.equal(errorsLog(env).length, 1);
  } finally {
    chmodSync(join(stateRoot(env), "turns"), 0o755);
  }
});

test("malformed payloads exit 0 and never block", () => {
  const { env } = box();
  for (const raw of ["", "{not json", "[]", JSON.stringify({ prompt: 3 }), JSON.stringify({ session_id: 5, prompt_id: {}, prompt: WORK })]) {
    const r = runHook("user-prompt-submit", raw, env);
    assert.equal(r.status, 0, raw);
    assert.notEqual(r.json?.decision, "block");
  }
});
