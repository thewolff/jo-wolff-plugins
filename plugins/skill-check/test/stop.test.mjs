// test/stop.test.mjs — hooks/stop.mjs: the canonical verdict, the block-event record, the block.
// Spawned as a process (AGENTS.md item 2) except the block-record-fault case, which injects a
// failing writer into handle() because no file-system state lets the verdict be created while the
// block record in the same directory cannot be.

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { handle } from "../hooks/stop.mjs";
import { createRecord } from "../lib/records.mjs";
import { blockReason } from "../lib/text.mjs";
import { DERIVED, writeTranscript } from "./derive.mjs";
import { FIXTURES, box, errorsLog, ofKind, records, runHook, setConfig, turnsDir } from "./helpers.mjs";

const WORK = "review the diff in this repo for security problems";
// The payload's prompt_id is the opener's `promptId` in the transcript (as in the captured
// ask-graham Stop payload and its transcript): the captured Band turn's, which every DERIVED
// transcript copies, and the captured ask-graham turn's.
const P = "00000000-0000-4000-8000-000000000002";
const P_GRAHAM = "82c2a839-af3f-40f5-a669-8ceaed3943f1";
const prompt = (env, promptId = P, text = WORK, session = "s1") => runHook("user-prompt-submit", { session_id: session, transcript_path: "/t", prompt_id: promptId, hook_event_name: "UserPromptSubmit", prompt: text }, env);
const stopPayload = (transcript, promptId = P, extra = {}) => ({ session_id: "s1", transcript_path: transcript, cwd: "/w", prompt_id: promptId, permission_mode: "default", hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Replied in the room.", ...extra });
const stop = (env, transcript, promptId = P, extra = {}) => runHook("stop", stopPayload(transcript, promptId, extra), env);
const BAND = join(FIXTURES, "cc-band-reply.jsonl");
const verdicts = (env) => ofKind(records(env, "s1"), "verdict");
const blocks = (env) => ofKind(records(env, "s1"), "block");

test("all six verdicts from fixtures", () => {
  const cases = [
    ["fail", BAND, {}],
    ["exempt-notools", BAND, { minToolCalls: 9 }],
    ["pass-skill", join(FIXTURES, "claude-code", "new-idea.transcript.jsonl"), {}, P_GRAHAM],
    ["pass-none", writeTranscript(DERIVED["text-statement-first"]()), {}],
    ["pass-statement", writeTranscript(DERIVED["band-statement-first"]()), {}],
    ["unchecked", "/nonexistent/t.jsonl", {}],
  ];
  for (const [want, transcript, config, promptId = P] of cases) {
    const { env } = box({ config });
    prompt(env, promptId);
    const r = stop(env, transcript, promptId);
    assert.deepEqual([r.status, r.stdout], [0, ""], want);
    const [v] = verdicts(env);
    assert.equal(v.verdict, want);
    if (want === "unchecked") assert.deepEqual([v.uncheckedReason, v.work, v.invoked, v.declared], ["no-turn", null, null, null]);
  }
});

test("the verdict record holds every field section 5 reads (band-statement-first, deep-equal)", () => {
  const { env } = box();
  prompt(env);
  const entries = DERIVED["band-statement-first"]();
  stop(env, writeTranscript(entries));
  const [v] = verdicts(env);
  const reply = entries[7];
  assert.equal(v.v, 1);
  assert.deepEqual(
    { session: v.session, promptId: v.promptId, harness: v.harness, mode: v.mode, minToolCalls: v.minToolCalls, verdict: v.verdict, work: v.work, invoked: v.invoked, firstSkill: v.firstSkill, declared: v.declared, statementOrder: v.statementOrder, skillOrder: v.skillOrder, order: v.order, firstWork: v.firstWork, openerUuid: v.openerUuid, band: v.band, from: v.from },
    {
      session: "s1", promptId: P, harness: "claude", mode: "observe", minToolCalls: 1, verdict: "pass-statement", work: 8, invoked: [], firstSkill: null,
      declared: { none: false, names: ["research"], text: "Skills: research", source: "band-reply", pos: { turnOffset: 7, partIndex: 0, entryUuid: reply.uuid } },
      statementOrder: "before", skillOrder: "-", order: "before",
      firstWork: { turnOffset: 10, partIndex: 0, entryUuid: entries[10].uuid }, openerUuid: entries[0].uuid, band: false, from: null,
    },
  );
  assert.match(v.at, /^\d{4}-/);
});

test("no marker, or a skip marker → null and no verdict file", () => {
  const { env } = box();
  assert.deepEqual([stop(env, BAND).stdout, verdicts(env)], ["", []]);
  prompt(env, "p2", "ok");
  assert.deepEqual([stop(env, BAND, "p2").stdout, verdicts(env)], ["", []]);
});

test("stop_hook_active → null and no verdict", () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env);
  const r = stop(env, BAND, P, { stop_hook_active: true });
  assert.deepEqual([r.stdout, verdicts(env), blocks(env)], ["", [], []]);
});

test("two Stops, same session and prompt_id, observe mode → exactly one verdict, no output", () => {
  const { env } = box();
  prompt(env);
  const a = stop(env, BAND);
  const b = stop(env, writeTranscript(DERIVED["text-statement-first"]()));
  assert.deepEqual([a.stdout, b.stdout], ["", ""]);
  const vs = verdicts(env);
  assert.equal(vs.length, 1);
  assert.equal(vs[0].verdict, "fail");
});

test("two Stops, block mode, fail → one verdict, one block record, one block output with the exact text", () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env);
  const a = stop(env, BAND);
  const b = stop(env, BAND);
  assert.equal(a.json.decision, "block");
  assert.equal(a.json.reason, blockReason(8));
  assert.equal(a.json.reason, "skill-check: this turn ran 8 tool calls without loading a skill or saying which skills apply. Add one line `Skills: <names>` (or `Skills: none`) to your reply and finish. To turn this off, set \"mode\": \"observe\" in ~/.config/skill-check/config.json.");
  assert.match(a.json.systemMessage, /^skill-check: blocked once/);
  assert.equal(b.stdout, "");
  assert.equal(verdicts(env).length, 1);
  const bl = blocks(env);
  assert.equal(bl.length, 1);
  assert.deepEqual([bl[0].session, bl[0].promptId, bl[0].work], ["s1", P, 8]);
});

test("block mode never blocks a pass, an exempt or an unchecked turn", () => {
  for (const [transcript, config] of [[writeTranscript(DERIVED["band-statement-first"]()), {}], [BAND, { minToolCalls: 20 }], ["/nonexistent", {}]]) {
    const { env } = box({ config: { mode: "block", ...config } });
    prompt(env);
    assert.equal(stop(env, transcript).stdout, "");
    assert.deepEqual(blocks(env), []);
  }
});

test("dup-work-at-threshold in block mode with minToolCalls 2: exempt, no block", () => {
  const { env } = box({ config: { mode: "block", minToolCalls: 2 } });
  prompt(env);
  assert.equal(stop(env, writeTranscript(DERIVED["dup-work-at-threshold"]())).stdout, "");
  assert.deepEqual([verdicts(env)[0].verdict, verdicts(env)[0].work, blocks(env)], ["exempt-notools", 1, []]);
});

test("observe mode never blocks a fail", () => {
  const { env } = box();
  prompt(env);
  assert.equal(stop(env, BAND).stdout, "");
  assert.deepEqual(blocks(env), []);
});

test("mode inject and mode off: Stop writes no verdict", () => {
  for (const mode of ["inject", "off"]) {
    const { env } = box({ config: { mode: "observe" } });
    prompt(env);
    setConfig(env, { mode });
    assert.equal(stop(env, BAND).stdout, "");
    assert.deepEqual(verdicts(env), [], mode);
  }
});

test("verdict file unwritable (read-only turn directory) → no block, errors.log line, failed-open systemMessage", () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env);
  const dir = turnsDir(env, "s1");
  chmodSync(dir, 0o555);
  try {
    const r = stop(env, BAND);
    assert.equal(r.status, 0);
    assert.notEqual(r.json?.decision, "block");
    assert.equal(r.json.systemMessage, "skill-check Stop failed open: could not record the verdict");
    assert.equal(errorsLog(env).length, 1);
  } finally {
    chmodSync(dir, 0o755);
  }
});

test("block file cannot be created → no block, errors.log line, failed-open systemMessage (injected writer)", async () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env);
  const io = { createRecord: (e, s, k, kind, body) => (kind === "block" ? { error: "EACCES: injected" } : createRecord(e, s, k, kind, body)) };
  const out = await handle(stopPayload(BAND), { env, io });
  assert.deepEqual(out, { systemMessage: "skill-check Stop failed open: could not record the block" });
  assert.equal(verdicts(env).length, 1);
  assert.deepEqual(blocks(env), []);
  assert.equal(errorsLog(env).length, 1);
});

test("a block file that already exists (state copied) → no block", async () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env);
  const io = { createRecord: (e, s, k, kind, body) => (kind === "block" ? "exists" : createRecord(e, s, k, kind, body)) };
  assert.equal(await handle(stopPayload(BAND), { env, io }), null);
});

test("two openers in the transcript, Stop for the earlier prompt: the earlier turn is judged (fail, 8 work, blocked once)", () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env, P);
  const entries = DERIVED["two-openers"]();
  const r = stop(env, writeTranscript(entries), P);
  assert.equal(r.json.decision, "block");
  assert.equal(r.json.reason, blockReason(8));
  const [v] = verdicts(env);
  assert.deepEqual([v.promptId, v.verdict, v.work, v.invoked, v.openerUuid], [P, "fail", 8, [], entries[0].uuid]);
});

test("a marker whose prompt has no opener in the transcript → unchecked opener-unmatched, never blocked", () => {
  const { env } = box({ config: { mode: "block" } });
  prompt(env, "p-elsewhere");
  assert.equal(stop(env, BAND, "p-elsewhere").stdout, "");
  const [v] = verdicts(env);
  assert.deepEqual([v.verdict, v.uncheckedReason, v.work], ["unchecked", "opener-unmatched", null]);
  assert.deepEqual(blocks(env), []);
});

test("no prompt_id → nothing written, null", () => {
  const { env } = box();
  prompt(env);
  const p = stopPayload(BAND);
  delete p.prompt_id;
  assert.equal(runHook("stop", p, env).stdout, "");
  assert.deepEqual(verdicts(env), []);
});

test("malformed payloads exit 0 and never block, in block mode", () => {
  const { env } = box({ config: { mode: "block" } });
  for (const raw of ["", "{not json", "[]", JSON.stringify({ session_id: "s1", prompt_id: "p1", transcript_path: 5 }), JSON.stringify({ session_id: {}, prompt_id: "p1" })]) {
    const r = runHook("stop", raw, env);
    assert.equal(r.status, 0, raw);
    assert.notEqual(r.json?.decision, "block", raw);
  }
});
