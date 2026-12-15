// band-reply-gate.test.mjs - hooks/output-types-band-reply-gate.mjs as a spawned process: the
// PreToolUse check of a Band room reply before it is posted, in block mode only.
//
// The payload these tests start from is test/fixtures/cc-band-pretooluse-payload.json, which is
// DERIVED, not captured: its tool call comes from a redacted real Band turn and its key set from
// delegation's captured MCP PreToolUse payload (test/fixtures/BAND-FIXTURES.md says which field
// came from where, and what is inferred). Every test that expects a deny carries a prompt_id (the
// derived payload has one) or a transcript opener uuid.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configPath } from "../lib/receipts.mjs";
import { BUDGET_MS, PLUGIN_ROOT, parseJson, sandbox } from "./helpers.mjs";

const GATE = join(PLUGIN_ROOT, "hooks", "output-types-band-reply-gate.mjs");
const FIXTURES = join(PLUGIN_ROOT, "test", "fixtures");
const DERIVED = JSON.parse(readFileSync(join(FIXTURES, "cc-band-pretooluse-payload.json"), "utf8"));
const LONG = "This reply describes the work in plain prose and labels nothing. ".repeat(11).trim(); // 714 chars
const SHORT = "Plain prose, no labels, about two hundred characters long. ".repeat(3).trim();

const user = (content, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
const call = (id, name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (id) => user([{ type: "tool_result", tool_use_id: id, content: "ok" }]);

function bashTurn(n, extra = {}) {
  const out = [user("band message", extra)];
  for (let i = 0; i < n; i++) out.push(call(`c${i}`, "Bash", { command: `echo ${i}` }), result(`c${i}`));
  return out;
}

function writeTranscript(box, entries, name = "s.jsonl") {
  const path = join(box.root, name);
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return path;
}

/** The derived payload with its transcript in the box (a copy of the redacted Band turn by default), `text`, and `extra`. */
function payload(box, { text = DERIVED.tool_input.text, transcript, ...extra } = {}) {
  let path = transcript;
  if (path === undefined) {
    path = join(box.root, "band.jsonl");
    if (!existsSync(path)) copyFileSync(join(FIXTURES, "cc-band-reply.jsonl"), path);
  }
  const { $comment, ...rest } = DERIVED;
  return JSON.stringify({ ...rest, transcript_path: path, cwd: box.work, tool_input: { ...DERIVED.tool_input, text }, ...extra });
}

function blockEnv(box, config = { block: true }) {
  const dir = join(box.root, "config");
  mkdirSync(join(dir, "output-types"), { recursive: true });
  writeFileSync(join(dir, "output-types", "config.json"), JSON.stringify(config));
  return { XDG_CONFIG_HOME: dir };
}

function runGate(box, input, env = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [GATE], { cwd: box.work, env: { ...box.env, ...env }, input, encoding: "utf8", timeout: BUDGET_MS * 2, killSignal: "SIGKILL" });
  return { ...r, ms: Date.now() - started, json: parseJson(r.stdout) };
}

function runGateAsync(box, input, env = {}, { holdOpen = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [GATE], { cwd: box.work, env: { ...box.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.on("error", () => {});
    const timer = setTimeout(() => child.kill("SIGKILL"), BUDGET_MS * 2);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, json: parseJson(stdout), ms: Date.now() - started });
    });
    if (holdOpen) child.stdin.write(input);
    else child.stdin.end(input);
  });
}

const isDeny = (r) => r.json?.hookSpecificOutput?.permissionDecision === "deny";

function assertDeny(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(r.json ?? {}), ["hookSpecificOutput"], r.stdout);
  assert.equal(r.json.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "deny");
}

function assertSilent(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "", r.stdout);
}

function assertNoDeny(r) {
  assert.equal(r.status, 0, r.stderr);
  if (r.json) {
    assert.equal(r.json.hookSpecificOutput, undefined, r.stdout);
    assert.equal(r.json.decision, undefined);
  }
}

const claims = (box) => {
  const dir = join(box.root, "state", "output-types", "claims");
  return existsSync(dir) ? readdirSync(dir).flatMap((s) => readdirSync(join(dir, s)).map((f) => `${s}/${f}`)) : [];
};

// ─── criterion 8 and 9 ──────────────────────────────────────────────────────────────────

test("the derived payload (cc-band-pretooluse-payload.json) with block on: its bare CLAIM is denied, naming the line, the fix and both off switches; a reply claim and a blocks.log line are written", () => {
  const box = sandbox();
  const env = blockEnv(box);
  assert.equal(DERIVED.tool_name, "mcp__jam__jam_reply_to_message");
  assert.equal(typeof DERIVED.prompt_id, "string");
  const r = runGate(box, payload(box), env);
  assertDeny(r);
  const reason = r.json.hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.startsWith("output-types refused this Band reply before it was posted: it breaks the labelling contract.\n"), reason);
  assert.ok(reason.includes('  line 3 **CLAIM** "the handler returns early on a missing id.": needs an absolute file:line'), reason);
  assert.ok(reason.includes("Then call jam_reply_to_message again with the same message_id."));
  assert.ok(reason.includes(`\`"block": false\` in ${configPath({ ...box.env, ...env })}`));
  assert.ok(reason.includes("`OUTPUT_TYPES_BLOCK=off`"));
  assert.ok(!reason.includes("jam_send"));
  assert.equal(claims(box).length, 1);
  assert.match(claims(box)[0], /\/reply-[0-9a-f]{32}\.json$/);
  const log = readFileSync(join(box.root, "state", "output-types", "blocks.log"), "utf8");
  assert.match(log, new RegExp(`^\\S+Z PreToolUse denied session=${DERIVED.session_id} turn=prompt:${DERIVED.prompt_id} findings=1 zeroLabel=false\\n$`));
  assert.equal(box.readErrors(), "");
});

test("quiet otherwise: block off (no config, false, a string), a passing reply, another tool, an empty text: no output and no claim", () => {
  const box = sandbox();
  assertSilent(runGate(box, payload(box)));
  assertSilent(runGate(box, payload(box), blockEnv(box, { block: false })));
  assertSilent(runGate(box, payload(box), blockEnv(box, { block: "true" })));
  const env = blockEnv(box);
  assertSilent(runGate(box, payload(box, { text: "Checked.\n\n**CLAIM** the handler returns early: /src/handler.ts:12." }), env));
  assertSilent(runGate(box, payload(box, { text: "Short unlabeled reply." }), env));
  assertSilent(runGate(box, payload(box, { text: "" }), env));
  assertSilent(runGate(box, payload(box, { tool_name: "mcp__jam__jam_send" }), env));
  assertSilent(runGate(box, payload(box, { tool_name: "Bash", tool_input: { command: "ls" } }), env));
  assert.deepEqual(claims(box), []);
});

// ─── the bound ──────────────────────────────────────────────────────────────────────────

test("one deny per turn: the second failing reply in the same turn (different text) is allowed silently; a new prompt_id is denied again", () => {
  const box = sandbox();
  const env = blockEnv(box);
  assertDeny(runGate(box, payload(box), env));
  assertSilent(runGate(box, payload(box, { text: "Still wrong.\n\n**CITE** the vendor caps it at 100." }), env));
  assertDeny(runGate(box, payload(box, { prompt_id: "p-next-turn" }), env));
  assert.equal(claims(box).length, 2);
});

test("no prompt_id: the turn opener's uuid keys the turn (denied once, then allowed); with neither, the reply is allowed", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const keyed = writeTranscript(box, bashTurn(1, { uuid: "u-open" }), "keyed.jsonl");
  assertDeny(runGate(box, payload(box, { transcript: keyed, prompt_id: undefined }), env));
  assertSilent(runGate(box, payload(box, { transcript: keyed, prompt_id: undefined, text: "**CLAIM** other." }), env));
  const bare = writeTranscript(box, bashTurn(1), "bare.jsonl");
  assertSilent(runGate(box, payload(box, { transcript: bare, prompt_id: undefined, session_id: "other" }), env));
  assertSilent(runGate(box, payload(box, { transcript: join(box.root, "missing.jsonl"), prompt_id: undefined, session_id: "third" }), env));
});

test("two gate processes spawned at once with the same failing payload: at most one deny (exactly one here, the state being writable)", async () => {
  const box = sandbox();
  const env = blockEnv(box);
  for (let round = 0; round < 3; round++) {
    const input = payload(box, { prompt_id: `p-race-${round}` });
    const results = await Promise.all([runGateAsync(box, input, env), runGateAsync(box, input, env)]);
    for (const r of results) assert.equal(r.status, 0, r.stderr);
    assert.equal(results.filter(isDeny).length, 1, JSON.stringify(results.map((r) => r.json)));
    assert.equal(results.find((r) => !isDeny(r)).stdout, "");
  }
});

test("the reply and stop claims are separate: a reply deny does not use up the Stop block's claim kind", () => {
  const box = sandbox();
  const env = blockEnv(box);
  assertDeny(runGate(box, payload(box), env));
  const stop = spawnSync(process.execPath, [join(PLUGIN_ROOT, "hooks", "output-types-stop.mjs")], {
    env: { ...box.env, ...env },
    input: JSON.stringify({ session_id: DERIVED.session_id, prompt_id: DERIVED.prompt_id, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done.\n\n**CLAIM** the handler returns early." }),
    encoding: "utf8",
    timeout: BUDGET_MS * 2,
  });
  assert.equal(JSON.parse(stop.stdout).decision, "block");
  assert.deepEqual(claims(box).map((c) => c.split("/")[1].split("-")[0]).sort(), ["reply", "stop"]);
});

// ─── the zero-label check ───────────────────────────────────────────────────────────────

test("zero-label check on the reply alone: 700 unlabeled after 3 Bash calls is denied; after 2 Bash plus an earlier Band reply it is allowed; 200 characters is allowed; no readable transcript skips it", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const three = writeTranscript(box, bashTurn(3), "three.jsonl");
  const denied = runGate(box, payload(box, { transcript: three, text: LONG, prompt_id: "p-z1" }), env);
  assertDeny(denied);
  assert.ok(denied.json.hookSpecificOutput.permissionDecisionReason.includes("\n  3 tool calls this turn, 0 labelled statements in a 714-character reply.\n"), denied.stdout);
  const twoPlusReply = writeTranscript(box, [...bashTurn(2), call("r", "mcp__jam__jam_reply_to_message", { message_id: "m", text: "earlier" }), result("r")], "two.jsonl");
  assertSilent(runGate(box, payload(box, { transcript: twoPlusReply, text: LONG, prompt_id: "p-z2" }), env));
  assertSilent(runGate(box, payload(box, { transcript: three, text: SHORT, prompt_id: "p-z3" }), env));
  assert.ok(SHORT.length < 600 && SHORT.length > 150);
  assertSilent(runGate(box, payload(box, { transcript: join(box.root, "missing.jsonl"), text: LONG, prompt_id: "p-z4" }), env));
  assertSilent(runGate(box, payload(box, { transcript: 42, text: LONG, prompt_id: "p-z5" }), env));
});

test("the captured Band turn as the transcript: its 8 counted tool calls make a long unlabeled reply a deny", () => {
  const box = sandbox();
  const r = runGate(box, payload(box, { text: LONG, prompt_id: "p-captured" }), blockEnv(box));
  assertDeny(r);
  assert.ok(r.json.hookSpecificOutput.permissionDecisionReason.includes("  8 tool calls this turn, 0 labelled statements in a 714-character reply."));
});

test("OUTPUT_TYPES_ZERO_LABEL=off drops the zero-label check alone: the long unlabeled reply passes, the bare CLAIM is still denied", () => {
  const box = sandbox();
  const env = { ...blockEnv(box), OUTPUT_TYPES_ZERO_LABEL: "off" };
  const three = writeTranscript(box, bashTurn(3), "three.jsonl");
  assertSilent(runGate(box, payload(box, { transcript: three, text: LONG, prompt_id: "p-zl1" }), env));
  assertDeny(runGate(box, payload(box, { transcript: three, prompt_id: "p-zl2" }), env));
});

// ─── switches and faults ────────────────────────────────────────────────────────────────

test("OUTPUT_TYPES_BLOCK=off (any case) and OUTPUT_TYPES_CHECK=off: no output and no claim", () => {
  const box = sandbox();
  const env = blockEnv(box);
  for (const extra of [{ OUTPUT_TYPES_BLOCK: "off" }, { OUTPUT_TYPES_BLOCK: "OFF" }, { OUTPUT_TYPES_CHECK: "off" }]) assertSilent(runGate(box, payload(box), { ...env, ...extra }));
  assert.deepEqual(claims(box), []);
});

test("a non-string tool_input.text: allowed, one skipped.log line naming this hook", () => {
  const box = sandbox();
  const r = runGate(box, payload(box, { tool_input: { message_id: "m", text: { blocks: [] } } }), blockEnv(box));
  assertSilent(r);
  const line = readFileSync(join(box.root, "state", "output-types", "skipped.log"), "utf8");
  assert.match(line, /^\S+Z hooks\/output-types-band-reply-gate\.mjs PreToolUse mcp__jam__jam_reply_to_message: tool_input\.text is object, not a string; the reply was not checked\n$/);
});

test("unwritable state: no deny; a systemMessage starting `output-types PreToolUse failed open:`; exit 0 (the claims directory alone unwritable: one errors.log line too)", () => {
  const box = sandbox();
  const env = blockEnv(box);
  const state = join(box.root, "state", "output-types");
  mkdirSync(join(state, "claims"), { recursive: true });
  chmodSync(join(state, "claims"), 0o555);
  try {
    const r = runGate(box, payload(box), env);
    assertNoDeny(r);
    assert.match(r.json.systemMessage, /^output-types PreToolUse failed open: could not record the deny \(.*EACCES.*\), so this Band reply was allowed$/);
    const lines = box.readErrors().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\S+Z PreToolUse output-types PreToolUse failed open: could not record the deny/);
  } finally {
    chmodSync(join(state, "claims"), 0o755);
  }
  // The whole state directory read-only, with nothing under it yet.
  const fresh = sandbox();
  const freshState = join(fresh.root, "state", "output-types");
  mkdirSync(freshState, { recursive: true });
  chmodSync(freshState, 0o555);
  try {
    const r = runGate(fresh, payload(fresh, { prompt_id: "p-ro" }), blockEnv(fresh));
    assertNoDeny(r);
    assert.match(r.json.systemMessage, /^output-types PreToolUse failed open:/);
  } finally {
    chmodSync(freshState, 0o755);
  }
});

test("fault inputs with block on: empty stdin, malformed JSON, a missing config file and stdin held open exit 0 with no deny", async () => {
  const box = sandbox();
  const env = blockEnv(box);
  assertSilent(runGate(box, "", env));
  const bad = runGate(box, "{not json", env);
  assertNoDeny(bad);
  assert.match(bad.json.systemMessage, /^output-types PreToolUse failed open: stdin not JSON/);
  assertSilent(runGate(box, payload(box), { XDG_CONFIG_HOME: join(box.root, "no-config") }));
  const open = await runGateAsync(box, payload(box).slice(0, 40), env, { holdOpen: true });
  assertNoDeny(open);
  assert.ok(open.ms < BUDGET_MS, `took ${open.ms} ms`);
  assert.match(open.json.systemMessage, /failed open: no answer within 4000 ms/);
  assert.deepEqual(claims(box), []);
});

test("a 200 MiB sparse transcript: the zero-label count still answers inside the 4 s deadline", async () => {
  const box = sandbox();
  const { closeSync, ftruncateSync, openSync, writeSync } = await import("node:fs");
  const path = join(box.root, "huge.jsonl");
  const tail = bashTurn(3).map((e) => JSON.stringify(e)).join("\n") + "\n";
  const fd = openSync(path, "w");
  ftruncateSync(fd, 200 * 1024 * 1024);
  writeSync(fd, "\n" + tail, 200 * 1024 * 1024);
  closeSync(fd);
  const r = runGate(box, payload(box, { transcript: path, text: LONG, prompt_id: "p-huge" }), blockEnv(box));
  assertDeny(r);
  assert.ok(r.ms < 4_000, `took ${r.ms} ms`);
});

test("blocks.log cannot be appended (a directory in its place) but the claim can be created: no deny, the failed-open systemMessage, exit 0; the next reply this turn is allowed", () => {
  const box = sandbox();
  const env = blockEnv(box);
  mkdirSync(join(box.root, "state", "output-types", "blocks.log"), { recursive: true });
  const r = runGate(box, payload(box), env);
  assertNoDeny(r);
  assert.match(r.json.systemMessage, /^output-types PreToolUse failed open: could not record the deny in blocks\.log \(.*\), so this Band reply was allowed$/);
  assert.equal(claims(box).length, 1);
  assert.match(box.readErrors(), /PreToolUse output-types PreToolUse failed open: could not record the deny in blocks\.log/);
  assertSilent(runGate(box, payload(box, { text: "**CLAIM** still bare." }), env));
});
