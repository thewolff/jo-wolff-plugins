// test/prune.test.mjs — scripts/prune.mjs: whole idle sessions only, edits.jsonl never rotated,
// errors.log rotated, and a session that resumes at each point of a prune, forced by the prune's
// and the writer's test hooks (never by sleeping).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimEdit, readLog, recordEdits, saveCandidate, sessionDir, sessionsRoot, stateDir } from "../lib/edits.mjs";
import { prune, survey } from "../scripts/prune.mjs";
import { PLUGIN_ROOT, box } from "./helpers.mjs";

const S = "sess-old";
const DAY = 24 * 3_600_000;
const edit = (env, id, path = "/w/a.html", hooks) => recordEdits(env, { session_id: S, tool_use_id: id }, [path], { hooks });
const owedIds = (env) => readLog(env, S).unsettled.map((e) => e.id);
const pruningLeft = (env) => (existsSync(join(sessionsRoot(env), ".pruning")) ? readdirSync(join(sessionsRoot(env), ".pruning")) : []);

/** Set every file and folder under `dir` to `days` days old. */
function age(dir, days) {
  const t = (Date.now() - days * DAY) / 1000;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      utimesSync(p, t, t);
    }
  };
  walk(dir);
}

/** A session idle for 40 days with one unsettled edit, a claim and a candidate. */
function oldSession(env) {
  edit(env, "old1");
  claimEdit(env, S, "old1#0", { gate: "stop" });
  saveCandidate(env, S, "toolu_x", ["old1#0"]);
  age(sessionDir(env, S), 40);
}

test("an idle session is removed whole; a recent one is kept whole", () => {
  const b = box();
  try {
    oldSession(b.env);
    recordEdits(b.env, { session_id: "sess-new", tool_use_id: "n1" }, ["/w/a.html"]);
    const r = prune(stateDir(b.env), { days: 30 });
    assert.equal(existsSync(sessionDir(b.env, S)), false);
    assert.equal(existsSync(sessionDir(b.env, "sess-new")), true);
    assert.equal(r.removed, 3);
    assert.deepEqual(pruningLeft(b.env), []);
  } finally {
    b.done();
  }
});

test("prune run twice over a session whose edits.jsonl is past 256 KiB keeps every unsettled edit", () => {
  const b = box();
  try {
    for (let i = 0; i < 2000; i++) edit(b.env, `t${i}`, `/w/some/long/path/component-${i}.tsx`);
    const size = statSync(join(sessionDir(b.env, S), "edits.jsonl")).size;
    assert.ok(size > 256 * 1024, `${size} bytes`);
    prune(stateDir(b.env), { days: 30 });
    prune(stateDir(b.env), { days: 30 });
    assert.equal(owedIds(b.env).length, 2000);
    assert.deepEqual(readdirSync(sessionDir(b.env, S)).sort(), ["edits.jsonl"]);
  } finally {
    b.done();
  }
});

test("errors.log rotates past 256 KiB; an old errors.log.1 ages out", () => {
  const b = box();
  try {
    const log = join(stateDir(b.env), "errors.log");
    recordEdits(b.env, { session_id: "x", tool_use_id: "t" }, ["/w/a.html"]);
    writeFileSync(log, "x".repeat(300 * 1024));
    let r = prune(stateDir(b.env), { days: 30 });
    assert.deepEqual(r.rotated, [log]);
    assert.equal(existsSync(`${log}.1`), true);
    const t = (Date.now() - 40 * DAY) / 1000;
    utimesSync(`${log}.1`, t, t);
    r = prune(stateDir(b.env), { days: 30 });
    assert.equal(existsSync(`${log}.1`), false);
  } finally {
    b.done();
  }
});

test("a dry run changes nothing and counts what a real run would remove", () => {
  const b = box();
  try {
    oldSession(b.env);
    const dry = prune(stateDir(b.env), { days: 30, dryRun: true });
    assert.equal(existsSync(sessionDir(b.env, S)), true);
    const real = prune(stateDir(b.env), { days: 30 });
    assert.deepEqual([dry.removed, dry.bytes], [real.removed, real.bytes]);
  } finally {
    b.done();
  }
});

test("resume before the rename: the fresh edit sends the folder back, and it is owed", () => {
  const b = box();
  try {
    oldSession(b.env);
    const r = prune(stateDir(b.env), { days: 30, hooks: { beforeRename: () => edit(b.env, "new1") } });
    assert.deepEqual(r.putBack, [S]);
    assert.deepEqual(owedIds(b.env), ["old1#0", "new1#0"]);
    assert.deepEqual(pruningLeft(b.env), []);
  } finally {
    b.done();
  }
});

test("resume between a writer's open and its append: a whole prune runs in between, the edit is written again at the path", () => {
  const b = box();
  try {
    oldSession(b.env);
    let ran = false;
    edit(b.env, "new1", "/w/b.css", {
      afterOpen: () => {
        if (ran) return;
        ran = true;
        prune(stateDir(b.env), { days: 30 }); // sees an idle folder, moves it aside, removes it
      },
    });
    assert.equal(ran, true);
    assert.deepEqual(owedIds(b.env), ["new1#0"]);
    assert.deepEqual(pruningLeft(b.env), []);
  } finally {
    b.done();
  }
});

test("resume between the rename and the recheck: the writer makes a new live folder; the idle one goes", () => {
  const b = box();
  try {
    oldSession(b.env);
    prune(stateDir(b.env), { days: 30, hooks: { afterRename: () => edit(b.env, "new1") } });
    assert.deepEqual(owedIds(b.env), ["new1#0"]);
    assert.deepEqual(pruningLeft(b.env), []);
  } finally {
    b.done();
  }
});

test("resume during the put-back: a live folder appears, so the fresh state is merged into it", () => {
  const b = box();
  try {
    oldSession(b.env);
    let merged = 0;
    const r = prune(stateDir(b.env), {
      days: 30,
      hooks: {
        beforeRename: () => edit(b.env, "a1"), // makes the folder fresh, so it is put back
        beforePutBack: () => edit(b.env, "b1"), // a writer recreates the live folder first
        duringMerge: (name) => name === "edits.jsonl" && merged++ === 0 && edit(b.env, "c1"),
      },
    });
    assert.deepEqual(r.putBack, [S]);
    assert.deepEqual(owedIds(b.env).sort(), ["a1#0", "b1#0", "c1#0", "old1#0"]);
    assert.equal(claimEdit(b.env, S, "old1#0", { gate: "stop" }), "spent", "the claim came back");
    assert.equal(existsSync(join(sessionDir(b.env, S), "candidates")), true, "the candidate came back");
    assert.deepEqual(pruningLeft(b.env), []);
    // A line merged twice still counts once.
    const lines = readFileSync(join(sessionDir(b.env, S), "edits.jsonl"), "utf8").trim().split("\n");
    assert.equal(readLog(b.env, S).edits.length, 4);
    assert.ok(lines.length >= 4);
  } finally {
    b.done();
  }
});

test("a crash after the rename is recovered by the next run: idle state goes, fresh state comes back", () => {
  const b = box();
  try {
    oldSession(b.env);
    assert.throws(() => prune(stateDir(b.env), { days: 30, hooks: { afterRename: () => { throw new Error("crash"); } } }), /crash/);
    assert.equal(pruningLeft(b.env).length, 1);
    edit(b.env, "new1"); // the session resumes: a new live folder
    prune(stateDir(b.env), { days: 30 });
    assert.deepEqual(owedIds(b.env), ["new1#0"]);
    assert.deepEqual(pruningLeft(b.env), []);

    // The same crash, but the moved folder had a fresh write: it is merged back.
    const c = box();
    try {
      oldSession(c.env);
      let aside;
      assert.throws(() => prune(stateDir(c.env), { days: 30, hooks: { afterRename: (k, p) => { aside = p; throw new Error("crash"); } } }));
      writeFileSync(join(aside, "edits.jsonl"), `${JSON.stringify({ type: "edit", id: "late#0", at: "x", ms: Date.now(), tool_use_id: "late", agent_id: null, path: "/w/c.vue" })}\n`, { flag: "a" });
      edit(c.env, "new1");
      prune(stateDir(c.env), { days: 30 });
      assert.deepEqual(owedIds(c.env).sort(), ["late#0", "new1#0", "old1#0"]);
    } finally {
      c.done();
    }
  } finally {
    b.done();
  }
});

test("survey counts regular files only and finds the newest", () => {
  const b = box();
  try {
    edit(b.env, "t1");
    const s = survey(sessionDir(b.env, S));
    assert.equal(s.files, 1);
    assert.ok(s.newest > Date.now() - 60_000);
    assert.deepEqual(survey(join(b.root, "nowhere")), { newest: 0, files: 0, bytes: 0 });
  } finally {
    b.done();
  }
});

test("the CLI: the contract last line, a dry run, no state directory, a bad --days", () => {
  const b = box();
  try {
    const run = (...args) => spawnSync(process.execPath, [join(PLUGIN_ROOT, "scripts", "prune.mjs"), ...args], { env: b.env, encoding: "utf8" });
    let r = run("--dry-run");
    assert.equal(r.status, 0);
    assert.match(r.stdout.trim().split("\n").at(-1), /^pruned: 0 file\(s\), 0 bytes freed \(dry run\); kept 0$/);
    oldSession(b.env);
    r = run("--days", "30");
    assert.match(r.stdout.trim().split("\n").at(-1), /^pruned: 3 file\(s\), \d+ bytes freed; kept 0$/);
    r = run("--days", "x");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage/);
  } finally {
    b.done();
  }
});
