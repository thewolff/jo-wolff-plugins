// test/edits.test.mjs — lib/edits.mjs: the session log, settle records by id, claims, candidates,
// observe records, file modes, torn lines, and the write-again rule when a folder is moved aside.

import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendRecord, candidatePath, claimEdit, dropCandidate, lastEdit, logPath, observeOnce, readCandidate, readLog, recordEdits, saveCandidate, sessionDir, sessionKey, settle, writeVerified } from "../lib/edits.mjs";
import { box } from "./helpers.mjs";

const S = "sess-1";
const edit = (env, id, path = "/w/a.html", extra = {}) => recordEdits(env, { session_id: S, tool_use_id: id, ...extra }, [path]);

test("sessionKey keeps a plain id and hashes anything else", () => {
  assert.equal(sessionKey("abc-DEF_1"), "abc-DEF_1");
  assert.match(sessionKey("../../etc"), /^h-[0-9a-f]{32}$/);
  assert.match(sessionKey("x".repeat(200)), /^h-[0-9a-f]{32}$/);
  assert.equal(sessionKey(""), null);
  assert.equal(sessionKey(null), null);
  assert.equal(sessionKey(5), null);
});

test("recordEdits writes one line per path with id, time, tool_use_id and agent_id, never contents", () => {
  const b = box();
  try {
    const recs = recordEdits(b.env, { session_id: S, tool_use_id: "toolu_1", agent_id: "agent-9", tool_input: { content: "SECRET" } }, ["/w/a.html", "/w/b.css"]);
    assert.deepEqual(recs.map((r) => r.id), ["toolu_1#0", "toolu_1#1"]);
    const text = readFileSync(logPath(b.env, S), "utf8");
    assert.doesNotMatch(text, /SECRET/);
    const lines = text.trim().split("\n").map(JSON.parse);
    assert.deepEqual(Object.keys(lines[0]).sort(), ["agent_id", "at", "id", "ms", "path", "tool_use_id", "type"]);
    assert.equal(lines[1].agent_id, "agent-9");
    assert.equal(statSync(sessionDir(b.env, S)).mode & 0o777, 0o700);
    assert.equal(statSync(logPath(b.env, S)).mode & 0o777, 0o600);
  } finally {
    b.done();
  }
});

test("a call with no tool_use_id still gets a distinct id; no paths writes nothing", () => {
  const b = box();
  try {
    const [a] = recordEdits(b.env, { session_id: S }, ["/w/a.html"]);
    const [c] = recordEdits(b.env, { session_id: S }, ["/w/a.html"]);
    assert.notEqual(a.id, c.id);
    assert.deepEqual(recordEdits(b.env, { session_id: "other" }, []), []);
    assert.equal(existsSync(sessionDir(b.env, "other")), false);
    assert.throws(() => recordEdits(b.env, { session_id: null }, ["/w/a.html"]), /no session id/);
  } finally {
    b.done();
  }
});

test("readLog: unsettled are the edits no settle names; settles name ids, not positions", () => {
  const b = box();
  try {
    edit(b.env, "t1");
    edit(b.env, "t2", "/w/b.css");
    settle(b.env, S, ["t1#0"], { how: "proof", proof: "/x.png" });
    edit(b.env, "t3");
    const log = readLog(b.env, S);
    assert.deepEqual(log.unsettled.map((e) => e.id), ["t2#0", "t3#0"]);
    assert.equal(lastEdit(log.unsettled).id, "t3#0");
    assert.equal(settle(b.env, S, [], { how: "proof" }), null);
  } finally {
    b.done();
  }
});

test("readLog: a repeated id counts once, torn and foreign lines are skipped", () => {
  const b = box();
  try {
    edit(b.env, "t1");
    const p = logPath(b.env, S);
    const first = readFileSync(p, "utf8");
    appendFileSync(p, first);
    appendFileSync(p, '{"type":"edit","id":"t9#0","pa');
    appendFileSync(p, '\n{"type":"other"}\n[1,2]\n');
    const log = readLog(b.env, S);
    assert.deepEqual(log.edits.map((e) => e.id), ["t1#0"]);
    assert.equal(log.skipped, 3);
  } finally {
    b.done();
  }
});

test("a record appended after a torn last line starts its own line: the next edit is not lost", () => {
  const b = box();
  try {
    edit(b.env, "e1");
    appendFileSync(logPath(b.env, S), '{"type":"edit","id":"torn');
    edit(b.env, "e2");
    settle(b.env, S, ["e1#0"], { how: "proof" });
    const log = readLog(b.env, S);
    assert.deepEqual(log.edits.map((e) => e.id), ["e1#0", "e2#0"]);
    assert.deepEqual(log.unsettled.map((e) => e.id), ["e2#0"]);
    assert.equal(log.skipped, 1);
    assert.doesNotMatch(readFileSync(logPath(b.env, S), "utf8"), /\n\n/, "a whole last line gets no extra newline");
  } finally {
    b.done();
  }
});

test("readLog: missing is { missing }, unreadable is { error }", () => {
  const b = box();
  try {
    assert.equal(readLog(b.env, S).missing, true);
    assert.equal(readLog(b.env, null).missing, true);
    mkdirSync(logPath(b.env, S), { recursive: true });
    const log = readLog(b.env, S);
    assert.match(log.error, /unreadable/);
    assert.deepEqual(log.unsettled, []);
  } finally {
    b.done();
  }
});

test("claimEdit: claimed once, then spent; an unwritable folder is an error, never a throw", () => {
  const b = box();
  try {
    assert.equal(claimEdit(b.env, S, "t1#0", { gate: "stop" }), "claimed");
    assert.equal(claimEdit(b.env, S, "t1#0", { gate: "band" }), "spent");
    assert.equal(claimEdit(b.env, S, "t2#0", { gate: "band" }), "claimed");
    assert.equal(claimEdit(b.env, S, "t1#0", { gate: "stop", kind: "observe" }), "claimed", "observe has its own claim");
    assert.ok(claimEdit(b.env, null, "t1#0", { gate: "stop" }).error);
    // A file where the claims folder should be: the create cannot happen.
    const other = "sess-2";
    mkdirSync(sessionDir(b.env, other), { recursive: true });
    writeFileSync(join(sessionDir(b.env, other), "claims"), "");
    assert.match(claimEdit(b.env, other, "t3#0", { gate: "stop" }).error, /EEXIST|ENOTDIR/);
  } finally {
    b.done();
  }
});

test("candidates: saved, read, dropped; a missing or torn one reads as null", () => {
  const b = box();
  try {
    assert.equal(readCandidate(b.env, S, "toolu_r"), null);
    saveCandidate(b.env, S, "toolu_r", ["t1#0", "t2#0"]);
    assert.deepEqual(readCandidate(b.env, S, "toolu_r"), ["t1#0", "t2#0"]);
    writeFileSync(candidatePath(b.env, S, "toolu_x"), "{torn");
    assert.equal(readCandidate(b.env, S, "toolu_x"), null);
    dropCandidate(b.env, S, "toolu_r");
    dropCandidate(b.env, S, "toolu_r");
    assert.equal(readCandidate(b.env, S, "toolu_r"), null);
    assert.throws(() => saveCandidate(b.env, null, "t", []), /no session id/);
  } finally {
    b.done();
  }
});

test("observeOnce records once per last edit and reports a write it could not make", () => {
  const b = box();
  try {
    assert.equal(observeOnce(b.env, S, "stop", { lastEditId: "t1#0", would: "block" }), null);
    assert.equal(observeOnce(b.env, S, "band", { lastEditId: "t1#0", would: "block" }), null);
    const lines = readFileSync(join(sessionDir(b.env, S), "observed.jsonl"), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.match(observeOnce(b.env, null, "stop", { lastEditId: "t1#0" }), /observe record not written/);
  } finally {
    b.done();
  }
});

test("writeVerified writes again at the path when its file was moved aside after the open", () => {
  const b = box();
  try {
    edit(b.env, "t1");
    const dir = sessionDir(b.env, S);
    let moved = false;
    appendRecord(b.env, S, { type: "edit", id: "t2#0", ms: Date.now(), at: "x", path: "/w/b.css" }, {
      hooks: {
        afterOpen: () => {
          if (moved) return;
          moved = true;
          renameSync(dir, `${dir}.aside`);
        },
      },
    });
    const log = readLog(b.env, S);
    assert.deepEqual(log.edits.map((e) => e.id), ["t2#0"], "the record is at the path, in a new folder");
    assert.match(readFileSync(join(`${dir}.aside`, "edits.jsonl"), "utf8"), /t2#0/, "the first write went into the moved file");
  } finally {
    b.done();
  }
});

test("writeVerified gives up after three writes that all land in a moved file", () => {
  const b = box();
  try {
    const dir = join(b.root, "d");
    let k = 0;
    assert.throws(() => writeVerified(join(dir, "f.jsonl"), "x\n", { sessionFolder: dir, hooks: { afterOpen: () => renameSync(dir, `${dir}.${k++}`) } }), /written 3 times/);
  } finally {
    b.done();
  }
});

test("an exclusive create in a folder moved aside before its open is made again at the path", () => {
  const b = box();
  try {
    const dir = join(b.root, "d");
    let once = false;
    const r = writeVerified(join(dir, "claims", "c.json"), "x\n", { flag: "wx", sessionFolder: dir, hooks: { afterOpen: () => { if (!once) { once = true; renameSync(dir, `${dir}.old`); } } } });
    assert.equal(r, "written");
    assert.equal(existsSync(join(dir, "claims", "c.json")), true);
    assert.equal(writeVerified(join(dir, "claims", "c.json"), "x\n", { flag: "wx", sessionFolder: dir }), "exists");
  } finally {
    b.done();
  }
});
