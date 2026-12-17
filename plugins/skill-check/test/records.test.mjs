// test/records.test.mjs — lib/records.mjs (the three exclusive-create turn records) and
// lib/config.mjs (mode, kill switch, defaults).

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRecord, readRecord, recordPath, sessionKey, turnHash, turnKeyOf } from "../lib/records.mjs";
import { DEFAULTS, readConfig } from "../lib/config.mjs";
import { box, setConfig } from "./helpers.mjs";

test("turnKeyOf: Claude prompt_id → prompt:<id>; Codex turn_id → turn:<id>; missing → null", () => {
  assert.equal(turnKeyOf({ prompt_id: "p1" }, "claude"), "prompt:p1");
  assert.equal(turnKeyOf({ turn_id: "t1" }, "codex"), "turn:t1");
  assert.equal(turnKeyOf({ turn_id: "t1" }, "claude"), null);
  assert.equal(turnKeyOf({ prompt_id: "p1" }, "codex"), null);
  for (const bad of [{}, { prompt_id: "" }, { prompt_id: 3 }, null]) assert.equal(turnKeyOf(bad, "claude"), null);
});

test("turnHash: sha256 of the key, 32 hex; the two key spaces cannot collide", () => {
  assert.match(turnHash("prompt:x"), /^[0-9a-f]{32}$/);
  assert.notEqual(turnHash("prompt:x"), turnHash("turn:x"));
});

test("sessionKey: safe ids kept, unsafe ids hashed, missing → no-session", () => {
  assert.equal(sessionKey("abc-123"), "abc-123");
  assert.match(sessionKey("../x"), /^[0-9a-f]{32}$/);
  assert.equal(sessionKey(undefined), "no-session");
});

test("recordPath: turns/<session>/<t>.<kind>.json under XDG_STATE_HOME/skill-check", () => {
  const { env } = box();
  assert.equal(recordPath(env, "s1", "prompt:p1", "marker"), join(env.XDG_STATE_HOME, "skill-check", "turns", "s1", `${turnHash("prompt:p1")}.marker.json`));
  assert.throws(() => recordPath(env, "s1", "prompt:p1", "other"));
});

test("createRecord: created once, then exists with no rewrite; body carries v: 1", () => {
  const { env } = box();
  assert.equal(createRecord(env, "s1", "prompt:p1", "marker", { status: "checked" }), "created");
  assert.equal(createRecord(env, "s1", "prompt:p1", "marker", { status: "skip" }), "exists");
  assert.deepEqual(readRecord(env, "s1", "prompt:p1", "marker"), { v: 1, status: "checked" });
});

test("createRecord: an unwritable directory is { error }, never a throw", () => {
  const { env } = box();
  mkdirSync(join(env.XDG_STATE_HOME, "skill-check"), { recursive: true });
  chmodSync(join(env.XDG_STATE_HOME, "skill-check"), 0o555);
  try {
    const r = createRecord(env, "s1", "prompt:p1", "verdict", { verdict: "fail" });
    assert.equal(typeof r.error, "string");
  } finally {
    chmodSync(join(env.XDG_STATE_HOME, "skill-check"), 0o755);
  }
  assert.equal(typeof createRecord(env, "s1", "", "verdict", {}).error, "string");
});

test("readRecord: missing → null; empty or unparseable → { malformed: true }", () => {
  const { env } = box();
  assert.equal(readRecord(env, "s1", "prompt:p1", "marker"), null);
  const p = recordPath(env, "s1", "prompt:p1", "marker");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, "");
  assert.deepEqual(readRecord(env, "s1", "prompt:p1", "marker"), { malformed: true });
  writeFileSync(p, "{\"v\":1");
  assert.deepEqual(readRecord(env, "s1", "prompt:p1", "marker"), { malformed: true });
});

test("readConfig: no file → observe defaults, no error", () => {
  const { env } = box();
  assert.deepEqual(readConfig(env), { ...DEFAULTS });
  assert.deepEqual(DEFAULTS, { mode: "observe", minToolCalls: 1, retentionDays: 30 });
});

test("readConfig: file values; bad values fall back with an error", () => {
  const { env } = box({ config: { mode: "block", minToolCalls: 3, retentionDays: 20 } });
  assert.deepEqual(readConfig(env), { mode: "block", minToolCalls: 3, retentionDays: 20 });
  setConfig(env, { mode: "loud", minToolCalls: -1, retentionDays: 3 });
  const c = readConfig(env);
  assert.deepEqual([c.mode, c.minToolCalls, c.retentionDays], ["observe", 1, 30]);
  assert.match(c.error, /mode/);
});

test("readConfig: unreadable JSON → observe defaults plus an error", () => {
  const { env } = box({ config: "{not json" });
  const c = readConfig(env);
  assert.equal(c.mode, "observe");
  assert.match(c.error, /config/);
});

test("readConfig: SKILL_CHECK=off and SKILL_CHECK_MODE=off win over the file, and read nothing else", () => {
  const { env } = box({ config: "{not json" });
  assert.deepEqual(readConfig({ ...env, SKILL_CHECK: "off" }), { ...DEFAULTS, mode: "off" });
  assert.deepEqual(readConfig({ ...env, SKILL_CHECK_MODE: "off" }), { ...DEFAULTS, mode: "off" });
  setConfig(env, { mode: "observe", minToolCalls: 2 });
  assert.equal(readConfig({ ...env, SKILL_CHECK_MODE: "block" }).mode, "block");
  assert.equal(readConfig({ ...env, SKILL_CHECK_MODE: "block" }).minToolCalls, 2);
  assert.match(readConfig({ ...env, SKILL_CHECK_MODE: "nope" }).error, /SKILL_CHECK_MODE/);
});

test("readConfig: mode off in the file", () => {
  const { env } = box({ config: { mode: "off" } });
  assert.equal(readConfig(env).mode, "off");
  assert.equal(existsSync(join(env.XDG_STATE_HOME, "skill-check")), false);
});
