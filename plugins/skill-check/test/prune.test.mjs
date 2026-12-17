// test/prune.test.mjs — scripts/prune.mjs: turn records age out after retentionDays (config,
// default 30, never below 14); only errors.log rotates; nothing under turns/ is ever renamed.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_LOG_BYTES, prune, resolveDays } from "../scripts/prune.mjs";
import { ROOT, box, setConfig, stateRoot } from "./helpers.mjs";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14);

function put(path, bytes = 10, ageDays = 0) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x".repeat(bytes));
  const t = (NOW - ageDays * DAY) / 1000;
  utimesSync(path, t, t);
}

test("turn records older than the window are removed, younger kept; empty session dirs go", () => {
  const { env } = box();
  const dir = stateRoot(env);
  put(join(dir, "turns", "old", "a.marker.json"), 10, 31);
  put(join(dir, "turns", "s1", "b.marker.json"), 10, 31);
  put(join(dir, "turns", "s1", "b.verdict.json"), 10, 29);
  const r = prune(dir, { days: 30, now: NOW });
  assert.equal(r.removed, 2);
  assert.equal(existsSync(join(dir, "turns", "old")), false);
  assert.deepEqual(readdirSync(join(dir, "turns", "s1")), ["b.verdict.json"]);
});

test("only errors.log rotates; a large turn record or tool log is never renamed", () => {
  const { env } = box();
  const dir = stateRoot(env);
  put(join(dir, "errors.log"), MAX_LOG_BYTES + 1, 0);
  put(join(dir, "turns", "s1", "big.verdict.json"), MAX_LOG_BYTES + 1, 0);
  put(join(dir, "codex-tools", "s1.jsonl"), MAX_LOG_BYTES + 1, 0);
  const r = prune(dir, { days: 30, now: NOW });
  assert.deepEqual(r.rotated, [join(dir, "errors.log")]);
  assert.ok(existsSync(join(dir, "errors.log.1")));
  assert.deepEqual(readdirSync(join(dir, "turns", "s1")), ["big.verdict.json"]);
  assert.deepEqual(readdirSync(join(dir, "codex-tools")), ["s1.jsonl"]);
});

test("errors.log is kept whatever its age", () => {
  const { env } = box();
  put(join(stateRoot(env), "errors.log"), 10, 400);
  prune(stateRoot(env), { days: 30, now: NOW });
  assert.ok(existsSync(join(stateRoot(env), "errors.log")));
});

test("resolveDays: --days wins, else config retentionDays, else 30; below 14 is refused", () => {
  const { env } = box();
  assert.deepEqual(resolveDays([], env), { days: 30 });
  setConfig(env, { retentionDays: 45 });
  assert.deepEqual(resolveDays([], env), { days: 45 });
  assert.deepEqual(resolveDays(["--days", "20"], env), { days: 20 });
  assert.match(resolveDays(["--days", "13"], env).error, /14/);
  assert.match(resolveDays(["--days", "x"], env).error, /usage/);
});

test("the script: --days 13 is refused with a message and exit 1, nothing removed", () => {
  const { env } = box();
  put(join(stateRoot(env), "turns", "s1", "a.marker.json"), 10, 100);
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "prune.mjs"), "--days", "13"], { env, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refuses --days 13: turn records are the week's measurement; the minimum is 14/);
  assert.ok(existsSync(join(stateRoot(env), "turns", "s1", "a.marker.json")));
});

test("the script: --dry-run prints the contract line and removes nothing", () => {
  const { env } = box();
  put(join(stateRoot(env), "turns", "s1", "a.marker.json"), 10, 100);
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "prune.mjs"), "--dry-run"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^pruned: 1 file\(s\), 10 bytes freed \(dry run\); kept 0$/m);
  assert.ok(existsSync(join(stateRoot(env), "turns", "s1", "a.marker.json")));
});

// A directory prune cannot read, or an entry it cannot stat, makes the summary untrue: it is
// named on stderr with its error code, listed in `unread`, and the summary line says incomplete.
// ENOENT (no state directory yet, or a concurrent delete) is not an error.
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;
const PRUNE = join(ROOT, "scripts", "prune.mjs");

function withMode(path, mode, fn) {
  chmodSync(path, mode);
  try {
    return fn();
  } finally {
    chmodSync(path, 0o755);
  }
}

test("the script: no state directory is a normal first run (exit 0, nothing on stderr)", () => {
  const { env } = box();
  const r = spawnSync(process.execPath, [PRUNE], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^pruned: 0 file\(s\), 0 bytes freed; kept 0$/m);
});

test("an unreadable directory is named with its code, listed in unread, and the run is incomplete", { skip: ROOT_USER && "root reads every directory" }, () => {
  const { env } = box();
  const dir = stateRoot(env);
  put(join(dir, "turns", "s1", "a.marker.json"), 10, 100);
  put(join(dir, "turns", "s2", "b.marker.json"), 10, 100);
  const locked = join(dir, "turns", "s2");
  withMode(locked, 0o000, () => {
    const r = prune(dir, { days: 30, now: NOW });
    assert.equal(r.removed, 1);
    assert.deepEqual(r.unread, [{ path: locked, code: "EACCES" }]);
    const cli = spawnSync(process.execPath, [PRUNE], { env, encoding: "utf8" });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, new RegExp(`prune: could not read ${locked.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: EACCES`));
    assert.match(cli.stdout.trim().split("\n").pop(), /^pruned: 0 file\(s\), 0 bytes freed; kept 0; incomplete: 1 path\(s\) unread$/);
  });
});

test("an entry that cannot be stat'ed is named with its code and the run is incomplete", { skip: ROOT_USER && "root stats every entry" }, () => {
  const { env } = box();
  const dir = stateRoot(env);
  put(join(dir, "turns", "s1", "a.marker.json"), 10, 100);
  const noSearch = join(dir, "turns", "s1");
  withMode(noSearch, 0o444, () => {
    const r = prune(dir, { days: 30, now: NOW });
    assert.equal(r.removed, 0);
    assert.deepEqual(r.unread, [{ path: join(noSearch, "a.marker.json"), code: "EACCES" }]);
  });
});

test("a clean run has an empty unread list", () => {
  const { env } = box();
  put(join(stateRoot(env), "turns", "s1", "a.marker.json"), 10, 1);
  assert.deepEqual(prune(stateRoot(env), { days: 30, now: NOW }).unread, []);
  assert.deepEqual(prune(join(stateRoot(env), "missing"), { days: 30, now: NOW }).unread, []);
});
