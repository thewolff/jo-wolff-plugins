// block.test.mjs - lib/block.mjs: the turn key (prompt_id, else the session plus the turn opener's
// uuid, else none), the session key, the exclusive claim per session, turn and kind (including two
// processes racing for one key), and the blocks.log record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLAIM_KINDS, blocksLogPath, claimPath, claimTurn, recordBlock, sessionKey, turnKey } from "../lib/block.mjs";
import { readSession, turnOpenerUuid } from "../lib/transcript.mjs";
import { BUDGET_MS, PLUGIN_ROOT, sandbox } from "./helpers.mjs";

const user = (content, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
const assistant = (t, extra = {}) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] }, ...extra });

function writeTranscript(box, entries, name = "s.jsonl") {
  const path = join(box.root, name);
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return path;
}

// ─── the turn key ───────────────────────────────────────────────────────────────────────

test("turnKey: a non-empty prompt_id wins and the transcript is not read; else session plus the opener's uuid", () => {
  let read = 0;
  const session = () => {
    read++;
    return { entries: [user("go", { uuid: "u-open" })], whole: true };
  };
  assert.equal(turnKey({ prompt_id: "p1", session_id: "s1" }, session), "prompt:p1");
  assert.equal(read, 0, "no transcript read when prompt_id is there");
  assert.equal(turnKey({ prompt_id: "", session_id: "s1" }, session), "turn:s1:u-open");
  assert.equal(turnKey({ prompt_id: 7, session_id: "s1" }, session), "turn:s1:u-open", "a non-string prompt_id is no key");
  assert.equal(turnKey({ session_id: "s1" }, session()), "turn:s1:u-open", "a session object works too");
});

test("turnKey: the opener key is the same when a later assistant entry is appended to the same turn, and changes with a new opener", () => {
  const box = sandbox();
  const entries = [user("first", { uuid: "u-1" }), assistant("a"), user("second", { uuid: "u-2" }), assistant("**CLAIM** x.")];
  const path = writeTranscript(box, entries);
  const before = turnKey({ session_id: "s" }, readSession(path));
  writeTranscript(box, [...entries, assistant("**CLAIM** a different reply.")]);
  assert.equal(turnKey({ session_id: "s" }, readSession(path)), before);
  assert.equal(before, "turn:s:u-2");
  writeTranscript(box, [...entries, user("third", { uuid: "u-3" }), assistant("z")]);
  assert.equal(turnKey({ session_id: "s" }, readSession(path)), "turn:s:u-3");
});

test("turnKey: no prompt_id and no opener in a window that did not start at offset 0 → null; an opener with no uuid → null; no transcript → null", () => {
  const box = sandbox();
  const path = writeTranscript(box, [user("opener", { uuid: "u-far" }), ...Array.from({ length: 50 }, (_, i) => assistant(`reply ${i} `.repeat(20)))]);
  const window = readSession(path, { maxBytes: 4096 });
  assert.equal(window.whole, false);
  assert.equal(turnKey({ session_id: "s" }, window), null);
  assert.equal(turnKey({ session_id: "s" }, { entries: [user("go"), assistant("x")], whole: true }), null);
  assert.equal(turnKey({ session_id: "s" }, { entries: [user("go", { uuid: "" })], whole: true }), null);
  assert.equal(turnKey({ session_id: "s" }, null), null);
  assert.equal(turnKey({ session_id: "s" }, () => null), null);
});

test("turnOpenerUuid: a sidechain opener is ignored; the main thread's opener is used", () => {
  const entries = [user("main prompt", { uuid: "u-main" }), assistant("x"), user("subagent prompt", { uuid: "u-side", isSidechain: true }), assistant("y", { isSidechain: true })];
  assert.equal(turnOpenerUuid({ entries }), "u-main");
  assert.equal(turnKey({ session_id: "s" }, { entries }), "turn:s:u-main");
  assert.equal(turnOpenerUuid({ entries: [] }), null);
  assert.equal(turnOpenerUuid(null), null);
});

test("sessionKey: a safe session_id as is; anything else hashed to 32 hex; `.` and `..` hashed; none → no-session", () => {
  assert.equal(sessionKey({ session_id: "814ca04e-abd9-48ba-a7be-85c1d1052a50" }), "814ca04e-abd9-48ba-a7be-85c1d1052a50");
  for (const bad of ["../escape", "a/b", "..", ".", "x".repeat(129), "with space"]) assert.match(sessionKey({ session_id: bad }), /^[0-9a-f]{32}$/, bad);
  assert.notEqual(sessionKey({ session_id: "a/b" }), sessionKey({ session_id: "a/c" }));
  assert.equal(sessionKey({}), "no-session");
  assert.equal(sessionKey({ session_id: 4 }), "no-session");
  assert.equal(sessionKey(null), "no-session");
});

// ─── the claim ──────────────────────────────────────────────────────────────────────────

test("claimTurn: claimed once, then spent for the same key; the file holds the turn key, kind and time under claims/<session>/<kind>-<32 hex>.json", () => {
  const box = sandbox();
  const at = new Date("2026-12-14T00:00:00Z");
  assert.equal(claimTurn(box.env, { sessionKey: "s1", turnKey: "prompt:p1", kind: "stop", now: at }), "claimed");
  assert.equal(claimTurn(box.env, { sessionKey: "s1", turnKey: "prompt:p1", kind: "stop" }), "spent");
  const path = claimPath(box.env, "s1", "prompt:p1", "stop");
  assert.match(path, new RegExp(`^${join(box.root, "state", "output-types", "claims", "s1")}/stop-[0-9a-f]{32}\\.json$`));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { turnKey: "prompt:p1", kind: "stop", at: "2026-12-14T00:00:00.000Z" });
  assert.equal(claimTurn(box.env, { sessionKey: "s1", turnKey: "prompt:p2", kind: "stop" }), "claimed", "another turn");
  assert.equal(claimTurn(box.env, { sessionKey: "s2", turnKey: "prompt:p1", kind: "stop" }), "claimed", "another session");
});

test("claimTurn: the stop and reply kinds are independent; an unknown kind or a missing key is { error }", () => {
  const box = sandbox();
  assert.deepEqual(CLAIM_KINDS, ["stop", "reply"]);
  assert.equal(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "reply" }), "claimed");
  assert.equal(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "stop" }), "claimed");
  assert.equal(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "reply" }), "spent");
  assert.equal(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "stop" }), "spent");
  assert.match(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "other" }).error, /claim kind/);
  assert.match(claimTurn(box.env, { sessionKey: "s", turnKey: "", kind: "stop" }).error, /turn key/);
  assert.match(claimTurn(box.env, {}).error, /claim kind/);
});

test("claimTurn: an unwritable state directory (or a file in its place) is { error }, never claimed and never a throw", () => {
  const box = sandbox();
  const state = join(box.root, "state", "output-types");
  mkdirSync(state, { recursive: true });
  chmodSync(state, 0o555);
  try {
    const r = claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "stop" });
    assert.equal(typeof r, "object");
    assert.match(r.error, /EACCES|permission/i);
  } finally {
    chmodSync(state, 0o755);
  }
  const file = join(box.root, "file-not-dir");
  writeFileSync(file, "");
  assert.ok(claimTurn({ ...box.env, XDG_STATE_HOME: file }, { sessionKey: "s", turnKey: "prompt:p", kind: "stop" }).error);
});

test("claimTurn: an existing claim file that is empty (a write that failed after the create) still reads as spent", () => {
  const box = sandbox();
  const path = claimPath(box.env, "s", "prompt:p", "reply");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  assert.equal(claimTurn(box.env, { sessionKey: "s", turnKey: "prompt:p", kind: "reply" }), "spent");
});

/** One child that signals ready, waits for `go` on stdin, claims, and prints its result. */
function racer(env, key) {
  const lib = pathToFileURL(join(PLUGIN_ROOT, "lib", "block.mjs")).href;
  const script = `import { claimTurn } from ${JSON.stringify(lib)};
process.stdout.write("ready\\n");
process.stdin.once("data", () => {
  const r = claimTurn(process.env, { sessionKey: "race", turnKey: ${JSON.stringify(key)}, kind: "stop" });
  process.stdout.write(JSON.stringify(r) + "\\n");
  process.exit(0);
});`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const ready = new Promise((resolve) => {
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("ready\n")) resolve();
    });
  });
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`racer timed out: ${out} ${err}`));
    }, BUDGET_MS);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, result: JSON.parse(out.split("\n").filter(Boolean).pop() ?? "null"), err });
    });
  });
  return { child, ready, done };
}

test("claimTurn race: two processes claim the same fresh key at once, 25 rounds; exactly one claims each round", async () => {
  const box = sandbox();
  for (let round = 0; round < 25; round++) {
    const key = `prompt:race-${round}`;
    const a = racer(box.env, key);
    const b = racer(box.env, key);
    await Promise.all([a.ready, b.ready]);
    a.child.stdin.write("go\n");
    b.child.stdin.write("go\n");
    const results = await Promise.all([a.done, b.done]);
    for (const r of results) assert.equal(r.status, 0, r.err);
    const claimed = results.filter((r) => r.result === "claimed").length;
    const spent = results.filter((r) => r.result === "spent").length;
    assert.equal(claimed, 1, `round ${round}: ${JSON.stringify(results.map((r) => r.result))}`);
    assert.equal(spent, 1, `round ${round}`);
  }
});

// ─── the record ─────────────────────────────────────────────────────────────────────────

test("recordBlock: one `<iso> <line>` per call in blocks.log, whitespace folded; null when it cannot write", () => {
  const box = sandbox();
  const at = new Date("2026-12-14T01:02:03Z");
  assert.equal(recordBlock(box.env, "Stop blocked\n session=s", at), blocksLogPath(box.env));
  recordBlock(box.env, "PreToolUse denied", at);
  assert.equal(readFileSync(blocksLogPath(box.env), "utf8"), "2026-12-14T01:02:03.000Z Stop blocked session=s\n2026-12-14T01:02:03.000Z PreToolUse denied\n");
  const file = join(box.root, "file-not-dir");
  writeFileSync(file, "");
  assert.equal(recordBlock({ ...box.env, XDG_STATE_HOME: file }, "x"), null);
  assert.ok(!existsSync(join(file, "output-types")));
});
