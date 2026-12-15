// band-reply-hook.test.mjs - hooks/output-types-stop.mjs reading this turn's posted Band room
// replies (`mcp__jam__jam_reply_to_message` text) as a spawned process. Posted text is warned
// about in both modes and never blocked. The transcript the main cases read is the redacted real
// Band turn in test/fixtures/cc-band-reply.jsonl (BAND-FIXTURES.md: its reply carries an inserted
// unreceipted CLAIM; its final text is "Replied in the room.").

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { BUDGET_MS, PLUGIN_ROOT, parseJson, sandbox } from "./helpers.mjs";

const STOP_HOOK = join(PLUGIN_ROOT, "hooks", "output-types-stop.mjs");
const BAND = join(PLUGIN_ROOT, "test", "fixtures", "cc-band-reply.jsonl");
const REPLY = "mcp__jam__jam_reply_to_message";
const LONG = "This reply describes the work in plain prose and labels nothing. ".repeat(11).trim(); // 714 chars
const BAND_WARNING = 'output-types: 1 labelled statement without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).\n  jam_reply_to_message #1 line 3 **CLAIM** "the handler returns early on a missing id.": needs an absolute file:line, or the command and its result';

const user = (content, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
const assistant = (content, extra = {}) => ({ type: "assistant", message: { role: "assistant", content }, ...extra });
const text = (t) => ({ type: "text", text: t });
const call = (id, name, input, extra) => assistant([{ type: "tool_use", id, name, input }], extra);
const result = (id, isError = false, extra = {}) => user([{ type: "tool_result", tool_use_id: id, content: isError ? "denied" : "ok", is_error: isError }], extra);

function bashCalls(n, prefix = "c") {
  const out = [];
  for (let i = 0; i < n; i++) out.push(call(`${prefix}${i}`, "Bash", { command: `echo ${i}` }), result(`${prefix}${i}`));
  return out;
}

function writeTranscript(box, entries, name = "s.jsonl") {
  const path = join(box.root, name);
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return path;
}

function band(box) {
  const path = join(box.root, "band.jsonl");
  copyFileSync(BAND, path);
  return path;
}

const payload = (box, transcriptPath, extra = {}) => JSON.stringify({ session_id: "s-band", prompt_id: "p-band", transcript_path: transcriptPath, cwd: box.work, hook_event_name: "Stop", stop_hook_active: false, ...extra });

function blockEnv(box) {
  const dir = join(box.root, "config");
  mkdirSync(join(dir, "output-types"), { recursive: true });
  writeFileSync(join(dir, "output-types", "config.json"), JSON.stringify({ block: true }));
  return { XDG_CONFIG_HOME: dir };
}

function runStop(box, input, env = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [STOP_HOOK], { cwd: box.work, env: { ...box.env, ...env }, input, encoding: "utf8", timeout: BUDGET_MS * 2, killSignal: "SIGKILL" });
  return { ...r, ms: Date.now() - started, json: parseJson(r.stdout) };
}

function assertWarnOnly(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(r.json ?? {}), ["systemMessage"], r.stdout);
}

const noClaims = (box) => !existsSync(join(box.root, "state", "output-types", "claims"));

test("criterion 10, warn mode: the captured Band turn's posted reply with an unreceipted CLAIM is named `jam_reply_to_message #1 line N`; the final text has no label", () => {
  const box = sandbox();
  const r = runStop(box, payload(box, band(box)));
  assertWarnOnly(r);
  assert.equal(r.json.systemMessage, BAND_WARNING);
});

test("block mode, an unreceipted CLAIM only in a posted Band reply: the same warning, never a block, no claim", () => {
  const box = sandbox();
  const r = runStop(box, payload(box, band(box)), blockEnv(box));
  assertWarnOnly(r);
  assert.equal(r.json.systemMessage, BAND_WARNING);
  assert.ok(noClaims(box));
});

test("block mode, a failing final reply plus a failing Band reply: the block names only the final reply's line; the warning on the continuation names both, final first", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const path = writeTranscript(box, [
    user("band message"),
    call("r1", REPLY, { message_id: "m", text: "Posted.\n\n**CITE** the vendor caps it at 100." }),
    result("r1"),
    assistant([text("Done.\n\n**CLAIM** the handler returns early.")]),
  ]);
  const blocked = runStop(box, payload(box, path), env);
  assert.equal(blocked.json.decision, "block");
  assert.ok(blocked.json.reason.includes('  line 3 **CLAIM** "the handler returns early."'), blocked.json.reason);
  assert.ok(!blocked.json.reason.includes("vendor"), "posted text is never part of a block");
  const cont = runStop(box, payload(box, path, { stop_hook_active: true }), env);
  assertWarnOnly(cont);
  assert.deepEqual(cont.json.systemMessage.split("\n").slice(1), [
    '  line 3 **CLAIM** "the handler returns early.": needs an absolute file:line, or the command and its result',
    '  jam_reply_to_message #1 line 3 **CITE** "the vendor caps it at 100.": needs the URL fetched, or the test run with its command',
  ]);
});

test("block mode, a 20-character final reply plus a 700-character unlabeled Band reply after 3 Bash calls: the zero-label warning, no block", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("band message"), ...bashCalls(3), call("r1", REPLY, { message_id: "m", text: LONG }), result("r1"), assistant([text("Replied in the room.")])]);
  const r = runStop(box, payload(box, path), blockEnv(box));
  assertWarnOnly(r);
  assert.equal(r.json.systemMessage, "output-types: 3 tool calls this turn, 0 labelled statements. Label what you checked, or say nothing was checked.");
  assert.ok(noClaims(box));
});

test("Band calls from earlier turns, in sidechain entries, with error results, or named jam_no_reply are not checked", () => {
  const box = sandbox();
  const path = writeTranscript(box, [
    user("earlier band message"),
    call("e1", REPLY, { message_id: "m0", text: "**CLAIM** from an earlier turn." }),
    result("e1"),
    user("band message"),
    call("s1", REPLY, { message_id: "m", text: "**CLAIM** in a sidechain." }, { isSidechain: true }),
    result("s1", false, { isSidechain: true }),
    call("x1", REPLY, { message_id: "m", text: "**CLAIM** denied before it was posted." }),
    result("x1", true),
    call("n1", "mcp__jam__jam_no_reply", { message_id: "m", text: "**CLAIM** no reply." }),
    result("n1"),
    assistant([text("Replied in the room.")]),
  ]);
  const r = runStop(box, payload(box, path));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("a turn with no Band call gives the 0.3.3 output, byte for byte", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go"), assistant([text("Done.\n\n**CLAIM** the handler returns early.")])]);
  const r = runStop(box, payload(box, path));
  assert.equal(r.stdout, JSON.stringify({ systemMessage: 'output-types: 1 labelled statement without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).\n  line 3 **CLAIM** "the handler returns early.": needs an absolute file:line, or the command and its result' }));
  const zero = runStop(box, payload(box, writeTranscript(box, [user("go"), ...bashCalls(3), assistant([text(LONG)])], "z.jsonl")));
  assert.equal(zero.stdout, JSON.stringify({ systemMessage: "output-types: 3 tool calls this turn, 0 labelled statements. Label what you checked, or say nothing was checked." }));
});

test("a 200 MiB sparse transcript ending in a Band turn: the same answer as a small one, inside the 4 s mechanical deadline", () => {
  const box = sandbox();
  const path = join(box.root, "huge.jsonl");
  const tail = readFileSync(BAND, "utf8");
  const fd = openSync(path, "w");
  ftruncateSync(fd, 200 * 1024 * 1024);
  writeSync(fd, "\n" + tail, 200 * 1024 * 1024);
  closeSync(fd);
  const r = runStop(box, payload(box, path));
  assert.ok(r.ms < 4_000, `took ${r.ms} ms`);
  assertWarnOnly(r);
  assert.equal(r.json.systemMessage, BAND_WARNING);
});

test("block mode, a long unlabeled final reply after 3 Bash calls plus a posted Band reply with a receipted or an unreceipted label: blocked once for the final reply; a second Stop in the same turn does not block", () => {
  for (const [name, bandText] of [["receipted", "Posted.\n\n**CLAIM** the handler returns early: /src/handler.ts:12."], ["unreceipted", "Posted.\n\n**CLAIM** the handler returns early."]]) {
    const box = sandbox();
    const env = blockEnv(box);
    const path = writeTranscript(box, [user("band message"), ...bashCalls(3), call("r1", REPLY, { message_id: "m", text: bandText }), result("r1"), assistant([text(LONG)])]);
    const first = runStop(box, payload(box, path, { prompt_id: `p-${name}` }), env);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.json?.decision, "block", `${name}: ${first.stdout}`);
    assert.ok(first.json.reason.includes("\n  3 tool calls this turn, 0 labelled statements in a 714-character reply.\n"), first.json.reason);
    const second = runStop(box, payload(box, path, { prompt_id: `p-${name}` }), env);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.json?.decision, undefined, `${name}: ${second.stdout}`);
    if (name === "receipted") assert.equal(second.stdout, "", "warn mode flags nothing here");
    else assert.equal(second.json.systemMessage, BAND_WARNING.replace("the handler returns early on a missing id.", "the handler returns early."));
  }
});
