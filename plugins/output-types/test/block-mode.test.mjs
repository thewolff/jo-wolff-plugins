// block-mode.test.mjs - hooks/output-types-stop.mjs with `"block": true`, as a spawned process:
// the block on an unreceipted label and on a zero-label reply, the one bounce per turn (keyed on
// prompt_id, else the transcript's turn opener uuid, never on the reply text), stop_hook_active,
// the off switches, the fault inputs, two Stops at once, and the judge skipped on a block. Every
// case exits 0; every test that expects a block carries a stable turn key.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configPath } from "../lib/receipts.mjs";
import { BUDGET_MS, PLUGIN_ROOT, parseJson, sandbox } from "./helpers.mjs";

const STOP_HOOK = join(PLUGIN_ROOT, "hooks", "output-types-stop.mjs");
const SUBAGENT_HOOK = join(PLUGIN_ROOT, "hooks", "output-types-subagent-stop.mjs");
const LONG = "This reply describes the work in plain prose and labels nothing. ".repeat(11).trim(); // 714 chars
const BARE = "Done.\n\n**CLAIM** the handler returns early.";
const BARE_2 = "Rewritten.\n\n**CLAIM** the route returns 404 on a missing id.";
const RECEIPTED = "Done.\n\n**CLAIM** the handler returns early: /src/handler.ts:12.";
const WARNING_BARE = 'output-types: 1 labelled statement without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).\n  line 3 **CLAIM** "the handler returns early.": needs an absolute file:line, or the command and its result';

const user = (content, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
const assistant = (content) => ({ type: "assistant", message: { role: "assistant", content } });
const text = (t) => ({ type: "text", text: t });

/** A turn of `n` Bash calls with results, opened by a human prompt carrying `extra` (a uuid, say). */
function bashTurn(n, extra = {}) {
  const out = [user(`run ${n} commands`, extra)];
  for (let i = 0; i < n; i++) {
    out.push(assistant([{ type: "tool_use", id: `c${i}`, name: "Bash", input: { command: `echo step ${i}` } }]));
    out.push(user([{ type: "tool_result", tool_use_id: `c${i}`, content: `step ${i}` }], { toolUseResult: { stdout: `step ${i}`, stderr: "", interrupted: false } }));
  }
  return out;
}

function writeTranscript(box, entries, name = "s.jsonl") {
  const dir = join(box.home, ".claude", "projects", "x");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return path;
}

const payload = (box, transcriptPath, extra = {}) => JSON.stringify({ session_id: "s-block", transcript_path: transcriptPath, cwd: box.work, hook_event_name: "Stop", stop_hook_active: false, ...extra });

function blockEnv(box, config = { block: true }) {
  const dir = join(box.root, "config");
  mkdirSync(join(dir, "output-types"), { recursive: true });
  writeFileSync(join(dir, "output-types", "config.json"), JSON.stringify(config));
  return { XDG_CONFIG_HOME: dir };
}

function run(box, hook, input, env = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [hook], { cwd: box.work, env: { ...box.env, ...env }, input, encoding: "utf8", timeout: BUDGET_MS * 2, killSignal: "SIGKILL" });
  return { ...r, ms: Date.now() - started, json: parseJson(r.stdout) };
}
const runStop = (box, input, env) => run(box, STOP_HOOK, input, env);

function runStopAsync(box, input, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [STOP_HOOK], { cwd: box.work, env: { ...box.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), BUDGET_MS * 2);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, json: parseJson(stdout) });
    });
    if (input !== null) child.stdin.end(input);
  });
}

function assertNoBlock(r) {
  assert.equal(r.status, 0, r.stderr);
  if (r.json) {
    assert.equal(r.json.decision, undefined, JSON.stringify(r.json));
    assert.equal(r.json.continue, undefined);
    assert.equal(r.json.hookSpecificOutput, undefined);
  }
}

function assertBlock(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(r.json ?? {}).sort(), ["decision", "reason", "systemMessage"], r.stdout);
  assert.equal(r.json.decision, "block");
}

const claimsOf = (box) => {
  const dir = join(box.root, "state", "output-types", "claims");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((s) => readdirSync(join(dir, s)).map((f) => join(s, f)));
};
const blocksLog = (box) => {
  const p = join(box.root, "state", "output-types", "blocks.log");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

// ─── criterion 2 and 3: what blocks ─────────────────────────────────────────────────────

test("block on, an unreceipted label, a prompt_id: one { decision: block, reason, systemMessage }, exit 0; the reason names the line, the fix and both off switches; the claim and a blocks.log line are on disk", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-1" }), env);
  assertBlock(r);
  assert.ok(r.json.reason.startsWith("output-types blocked this reply once: it breaks the labelling contract.\n"), r.json.reason);
  assert.ok(r.json.reason.includes('  line 3 **CLAIM** "the handler returns early.": needs an absolute file:line'), r.json.reason);
  assert.ok(r.json.reason.includes("Fix it now: give each statement named above its receipt"));
  assert.ok(r.json.reason.includes(`\`"block": false\` in ${configPath({ ...box.env, ...env })}`));
  assert.ok(r.json.reason.includes("`OUTPUT_TYPES_BLOCK=off`"));
  assert.equal(r.json.systemMessage, `output-types: bounced this reply once (1 labelled statement without a receipt); the agent was asked to fix it. Off: "block": false in ${configPath({ ...box.env, ...env })}.`);
  assert.equal(claimsOf(box).length, 1);
  assert.match(claimsOf(box)[0], /^s-block\/stop-[0-9a-f]{32}\.json$/);
  assert.match(blocksLog(box), /^\S+Z Stop blocked session=s-block turn=prompt:p-1 findings=1 zeroLabel=false\n$/);
  assert.equal(box.readErrors(), "");
});

test("block on, a zero-label reply of 600+ characters after 3 Bash calls: blocked with the zero-label line as its finding", () => {
  const box = sandbox();
  const path = writeTranscript(box, [...bashTurn(3), assistant([text(LONG)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-zero" }), blockEnv(box));
  assertBlock(r);
  assert.ok(r.json.reason.includes("\n  3 tool calls this turn, 0 labelled statements in a 714-character reply.\n"), r.json.reason);
  assert.ok(r.json.reason.includes("Fix it now: label what you checked"));
  assert.match(r.json.systemMessage, /^output-types: bounced this reply once \(0 labels after 3 tool calls\)/);
  assert.match(blocksLog(box), /findings=0 zeroLabel=true\n$/);
});

test("block on, nothing to fix (a receipted label, a short unlabeled reply, too few tool calls): no output, no claim", () => {
  const box = sandbox();
  const env = blockEnv(box);
  for (const [i, entries] of [[user("go"), assistant([text(RECEIPTED)])], [...bashTurn(5), assistant([text("Short.")])], [...bashTurn(2), assistant([text(LONG)])]].entries()) {
    const r = runStop(box, payload(box, writeTranscript(box, entries, `t${i}.jsonl`), { prompt_id: `p-${i}` }), env);
    assertNoBlock(r);
    assert.equal(r.stdout, "", String(i));
  }
  assert.deepEqual(claimsOf(box), []);
});

// ─── criterion 1: default unchanged ─────────────────────────────────────────────────────

test("default: no config, `\"block\": false` and `\"block\": \"true\"` all give the 0.3.3 warning, byte for byte, and write no claim", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const none = runStop(box, payload(box, path, { prompt_id: "p-d" }));
  assertNoBlock(none);
  assert.deepEqual(none.json, { systemMessage: WARNING_BARE });
  for (const config of [{ block: false }, { block: "true" }, { judge: false }]) {
    const r = runStop(box, payload(box, path, { prompt_id: "p-d" }), blockEnv(box, config));
    assert.equal(r.stdout, none.stdout, JSON.stringify(config));
  }
  assert.deepEqual(claimsOf(box), []);
});

// ─── criterion 4 and 5: the bound ───────────────────────────────────────────────────────

test("stop_hook_active: true stands the hook down: the 0.3.3 warning, no decision, no claim", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-a", stop_hook_active: true }), blockEnv(box));
  assertNoBlock(r);
  assert.deepEqual(r.json, { systemMessage: WARNING_BARE });
  assert.deepEqual(claimsOf(box), []);
});

test("one block per turn by prompt_id: a second Stop with the same prompt_id and a different failing reply gets the warning; a new prompt_id is blocked again", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  assertBlock(runStop(box, payload(box, path, { prompt_id: "p-same" }), env));
  writeTranscript(box, [user("go"), assistant([text(BARE)]), assistant([text(BARE_2)])]);
  const second = runStop(box, payload(box, path, { prompt_id: "p-same" }), env);
  assertNoBlock(second);
  assert.match(second.json.systemMessage, /^output-types: 1 labelled statement without a receipt that holds\..*\n {2}line 3 \*\*CLAIM\*\* "the route returns 404/);
  assertBlock(runStop(box, payload(box, path, { prompt_id: "p-next" }), env));
  assert.equal(claimsOf(box).length, 2);
});

test("review finding 1: no prompt_id, stop_hook_active false on every run, an opener uuid: the first Stop blocks; a second Stop that appends a different failing reply in the same turn does not", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const turn = [user("check the handler", { uuid: "u-open-1" }), assistant([text(BARE)])];
  const path = writeTranscript(box, turn);
  const first = runStop(box, payload(box, path), env);
  assertBlock(first);
  assert.match(blocksLog(box), /turn=turn:s-block:u-open-1 /);
  writeTranscript(box, [...turn, assistant([text(BARE_2)])]);
  const second = runStop(box, payload(box, path), env);
  assertNoBlock(second);
  assert.match(second.json.systemMessage, /the route returns 404 on a missing id/);
  assert.equal(claimsOf(box).length, 1);
  // A new opener in the same session is a new turn.
  writeTranscript(box, [...turn, assistant([text(BARE_2)]), user("next question", { uuid: "u-open-2" }), assistant([text(BARE)])]);
  assertBlock(runStop(box, payload(box, path), env));
});

test("no prompt_id and no opener uuid in the transcript: never blocked, the warning instead", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const r = runStop(box, payload(box, path), blockEnv(box));
  assertNoBlock(r);
  assert.deepEqual(r.json, { systemMessage: WARNING_BARE });
  const direct = runStop(box, JSON.stringify({ session_id: "s", hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: BARE }), blockEnv(box));
  assertNoBlock(direct);
  assert.deepEqual(direct.json, { systemMessage: WARNING_BARE });
  assert.deepEqual(claimsOf(box), []);
});

test("two Stop hooks spawned at once on the same failing input and prompt_id: exactly one block, the other the warning", async () => {
  const box = sandbox();
  const env = blockEnv(box);
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  for (let round = 0; round < 3; round++) {
    const input = payload(box, path, { prompt_id: `p-race-${round}` });
    const results = await Promise.all([runStopAsync(box, input, env), runStopAsync(box, input, env)]);
    for (const r of results) assert.equal(r.status, 0, r.stderr);
    const blocks = results.filter((r) => r.json?.decision === "block");
    assert.equal(blocks.length, 1, JSON.stringify(results.map((r) => r.json)));
    const other = results.find((r) => r.json?.decision !== "block");
    assert.deepEqual(other.json, { systemMessage: WARNING_BARE });
  }
});

// ─── criterion 6 and 7: faults and switches ─────────────────────────────────────────────

test("unwritable state: no decision; a systemMessage beginning `output-types Stop failed open:` and carrying the warning; exit 0", () => {
  const box = sandbox();
  const state = join(box.root, "state", "output-types");
  mkdirSync(state, { recursive: true });
  chmodSync(state, 0o555);
  try {
    const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
    const r = runStop(box, payload(box, path, { prompt_id: "p-ro" }), blockEnv(box));
    assertNoBlock(r);
    assert.ok(r.json.systemMessage.startsWith("output-types Stop failed open: could not record the block ("), r.json.systemMessage);
    assert.ok(r.json.systemMessage.includes("so this stop was allowed\n" + WARNING_BARE), r.json.systemMessage);
    const zero = runStop(box, payload(box, writeTranscript(box, [...bashTurn(3), assistant([text(LONG)])], "z.jsonl"), { prompt_id: "p-ro-z" }), blockEnv(box));
    assertNoBlock(zero);
    assert.match(zero.json.systemMessage, /^output-types Stop failed open: could not record the block .*\noutput-types: 3 tool calls this turn, 0 labelled statements\./s);
  } finally {
    chmodSync(state, 0o755);
  }
});

test("a state path that is a file (nothing under it can be written): still exit 0, no decision, and the failed-open message", () => {
  const box = sandbox();
  const file = join(box.root, "state-file");
  writeFileSync(file, "");
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-f" }), { ...blockEnv(box), XDG_STATE_HOME: file });
  assertNoBlock(r);
  assert.match(r.json.systemMessage, /^output-types Stop failed open: could not record the block/);
});

test("the claim directory is unwritable but errors.log is not: one errors.log line names the failed claim", () => {
  const box = sandbox();
  const claims = join(box.root, "state", "output-types", "claims");
  mkdirSync(claims, { recursive: true });
  chmodSync(claims, 0o555);
  try {
    const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
    const r = runStop(box, payload(box, path, { prompt_id: "p-c" }), blockEnv(box));
    assertNoBlock(r);
    const lines = box.readErrors().split("\n").filter(Boolean);
    assert.equal(lines.length, 1, box.readErrors());
    assert.match(lines[0], /^\S+Z Stop output-types Stop failed open: could not record the block \(.*EACCES/);
  } finally {
    chmodSync(claims, 0o755);
  }
});

test("SubagentStop with block on: never a decision, the warning only", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go", { isSidechain: true, uuid: "u-sub" }), { ...assistant([text(BARE)]), isSidechain: true }], "agent.jsonl");
  const r = run(box, SUBAGENT_HOOK, JSON.stringify({ session_id: "s", prompt_id: "p-sub", hook_event_name: "SubagentStop", agent_type: "reader", agent_transcript_path: path, stop_hook_active: false }), blockEnv(box));
  assertNoBlock(r);
  assert.deepEqual(r.json, { systemMessage: WARNING_BARE });
  assert.deepEqual(claimsOf(box), []);
});

test("OUTPUT_TYPES_BLOCK=off (any case): the warning, no block; OUTPUT_TYPES_CHECK=off: nothing", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  for (const off of ["off", "OFF"]) {
    const r = runStop(box, payload(box, path, { prompt_id: "p-off" }), { ...blockEnv(box), OUTPUT_TYPES_BLOCK: off });
    assertNoBlock(r);
    assert.deepEqual(r.json, { systemMessage: WARNING_BARE });
  }
  const check = runStop(box, payload(box, path, { prompt_id: "p-off" }), { ...blockEnv(box), OUTPUT_TYPES_CHECK: "off" });
  assert.equal(check.status, 0);
  assert.equal(check.stdout, "");
  assert.deepEqual(claimsOf(box), []);
});

test("fault inputs with block on: empty stdin, malformed JSON, a missing config file and stdin held open all exit 0 with no decision", async () => {
  const box = sandbox();
  const env = blockEnv(box);
  assertNoBlock(runStop(box, "", env));
  const bad = runStop(box, "{not json", env);
  assertNoBlock(bad);
  assert.match(bad.json.systemMessage, /^output-types Stop failed open: stdin not JSON/);
  const missing = runStop(box, payload(box, join(box.root, "missing.jsonl"), { prompt_id: "p-m", last_assistant_message: BARE }), { XDG_CONFIG_HOME: join(box.root, "no-config") });
  assertNoBlock(missing);
  const open = await new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [STOP_HOOK], { cwd: box.work, env: { ...box.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stdin.on("error", () => {});
    child.stdin.write('{"hook_event_name":"Stop","prompt_id":"p-open"');
    const timer = setTimeout(() => child.kill("SIGKILL"), BUDGET_MS);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, json: parseJson(stdout), ms: Date.now() - started });
    });
  });
  assertNoBlock(open);
  assert.ok(open.ms < BUDGET_MS, `took ${open.ms} ms`);
  assert.match(open.json.systemMessage, /failed open: no answer within 4000 ms/);
  assert.deepEqual(claimsOf(box), []);
});

// ─── the judge ──────────────────────────────────────────────────────────────────────────

test("judge on plus a blocking finding: the judge is not called and the block stands; on the continuation (stop_hook_active) the judge runs on the receipted statement", () => {
  const box = sandbox();
  const calls = join(box.root, "judge-calls");
  const script = join(box.root, "judge.sh");
  writeFileSync(script, `#!/bin/sh\ncat >> "${calls}"\necho '{"verdict":"pass","reason":"ok"}'\n`);
  chmodSync(script, 0o755);
  const env = { ...blockEnv(box, { block: true, judge: true, judgeCommand: script }) };
  const reply = `${RECEIPTED}\n\n**CLAIM** the route returns 404 on a missing id.`;
  const path = writeTranscript(box, [user("go"), assistant([text(reply)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-j" }), env);
  assertBlock(r);
  assert.ok(!existsSync(calls), "the judge ran on a blocking Stop");
  const cont = runStop(box, payload(box, path, { prompt_id: "p-j", stop_hook_active: true }), env);
  assertNoBlock(cont);
  assert.ok(existsSync(calls), "the fake judge never ran, so the first assertion proves nothing");
  assert.match(cont.json.systemMessage, /line 5 \*\*CLAIM\*\* "the route returns 404/);
});

test("blocks.log cannot be appended (a directory in its place) but the claim can be created: no block, the failed-open systemMessage, exit 0; the turn stays used", () => {
  const box = sandbox();
  const env = blockEnv(box);
  mkdirSync(join(box.root, "state", "output-types", "blocks.log"), { recursive: true });
  const path = writeTranscript(box, [user("go"), assistant([text(BARE)])]);
  const r = runStop(box, payload(box, path, { prompt_id: "p-nolog" }), env);
  assertNoBlock(r);
  assert.ok(r.json.systemMessage.startsWith("output-types Stop failed open: could not record the block in blocks.log ("), r.json.systemMessage);
  assert.ok(r.json.systemMessage.endsWith("so this stop was allowed\n" + WARNING_BARE), r.json.systemMessage);
  assert.equal(claimsOf(box).length, 1);
  assert.match(box.readErrors(), /Stop output-types Stop failed open: could not record the block in blocks\.log/);
  const again = runStop(box, payload(box, path, { prompt_id: "p-nolog" }), env);
  assertNoBlock(again);
  assert.deepEqual(again.json, { systemMessage: WARNING_BARE });
});
