// prune.test.mjs - scripts/prune.mjs over block mode's claim files: the declared 30-day prune
// (.claude-plugin/plugin.json `state`) removes a claims/<session>/<kind>-….json older than the
// cutoff, keeps a recent one, and removes a session directory once it is empty. Spawned as the
// canary runs it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimPath, claimTurn } from "../lib/block.mjs";
import { BUDGET_MS, PLUGIN_ROOT, sandbox } from "./helpers.mjs";

const PRUNE = join(PLUGIN_ROOT, "scripts", "prune.mjs");
const DAY = 24 * 3_600_000;

test("prune --days 30: a 31-day-old stop claim and its now-empty session directory are removed; a 1-day-old claim and its directory are kept", () => {
  const box = sandbox();
  assert.equal(claimTurn(box.env, { sessionKey: "old-session", turnKey: "prompt:old", kind: "stop" }), "claimed");
  assert.equal(claimTurn(box.env, { sessionKey: "new-session", turnKey: "prompt:new", kind: "stop" }), "claimed");
  const old = claimPath(box.env, "old-session", "prompt:old", "stop");
  const recent = claimPath(box.env, "new-session", "prompt:new", "stop");
  const past = (days) => new Date(Date.now() - days * DAY);
  utimesSync(old, past(31), past(31));
  utimesSync(recent, past(1), past(1));
  const r = spawnSync(process.execPath, [PRUNE, "--days", "30"], { env: box.env, encoding: "utf8", timeout: BUDGET_MS });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.trim().split("\n").pop(), /^pruned: 1 file\(s\), \d+ bytes freed; kept 1$/);
  assert.ok(!existsSync(old), "the old claim was not pruned");
  assert.ok(!existsSync(join(box.root, "state", "output-types", "claims", "old-session")), "the empty session directory was left");
  assert.ok(existsSync(recent));
  assert.equal(JSON.parse(readFileSync(recent, "utf8")).kind, "stop");
  // A pruned turn can be claimed again: the claim is only a once-per-turn bound, not a record.
  assert.equal(claimTurn(box.env, { sessionKey: "old-session", turnKey: "prompt:old", kind: "stop" }), "claimed");
});

test("prune --dry-run names nothing as removed for real: the old claim is still on disk", () => {
  const box = sandbox();
  const dir = join(box.root, "state", "output-types", "claims", "s");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "reply-0123456789abcdef0123456789abcdef.json");
  writeFileSync(file, "{}\n");
  utimesSync(file, new Date(Date.now() - 40 * DAY), new Date(Date.now() - 40 * DAY));
  const r = spawnSync(process.execPath, [PRUNE, "--days", "30", "--dry-run"], { env: box.env, encoding: "utf8", timeout: BUDGET_MS });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /pruned: 1 file\(s\), 3 bytes freed \(dry run\)/);
  assert.ok(existsSync(file));
});
