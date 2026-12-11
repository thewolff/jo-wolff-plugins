// review-timeout.test.mjs — review.timeoutSeconds per lab (0.4.14), and a timed-out or failed
// lab's output kept on its cc_reviews row. Fake labs are /bin/sh stubs; slow ones sleep under a
// short `timeoutMs` fallback passed to runReview in process, never under the 60 s config floor.

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, openDb } from "./helpers.mjs";
import { repo } from "./review-helpers.mjs";
import { REVIEW_TIMEOUT_MS, labTimeoutMs } from "../lib/review.mjs";

/** An executable /bin/sh stub whose body is `script` (stdin is drained first). */
function shStub(b, name, script) {
  const path = join(b.root, `stub-${name}`);
  writeFileSync(path, `#!/bin/sh\ncat > /dev/null\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

test("default unchanged: 240 s for every lab when review.timeoutSeconds is absent, null or names another lab", () => {
  assert.equal(REVIEW_TIMEOUT_MS, 240_000);
  assert.equal(labTimeoutMs(null, "kimi"), 240_000);
  assert.equal(labTimeoutMs(undefined, "kimi"), 240_000);
  assert.equal(labTimeoutMs({}, "kimi"), 240_000);
  assert.equal(labTimeoutMs({ timeoutSeconds: null }, "codex"), 240_000);
  assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: 600 } }, "codex"), 240_000);
});

test("labTimeoutMs: a named lab gets its seconds in ms; an out-of-bounds value from an in-process caller falls back", () => {
  assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: 600 } }, "kimi"), 600_000);
  assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: 600 } }, "kimi", 1000), 600_000);
  assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: 600 } }, "codex", 1000), 1000);
  for (const bad of [5, 1801, 600.5, "600", null]) assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: bad } }, "kimi", 1234), 1234, String(bad));
  assert.equal(labTimeoutMs({ timeoutSeconds: { kimi: 600 } }, "toString"), 240_000);
});

test("doctor: each lab line names its effective timeout and source; a key naming no lab is one warning", () => {
  const b = repo({ labs: ["codex", "kimi"], timeoutSeconds: { kimi: 600, kmi: 300 } });
  openDb(b).close();
  const r = cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath, LEDGER_REVIEW_BIN_KIMI: process.execPath } });
  assert.match(r.out, /^ok {3}review codex: .*; timeout 240s \(default\)$/m);
  assert.match(r.out, /^ok {3}review kimi: .*; timeout 600s \(review\.timeoutSeconds\)$/m);
  assert.match(r.out, /^warn review timeouts: review\.timeoutSeconds names kmi, not a lab \(codex, kimi, claude, glm\); those labs keep 240s$/m);
  b.writeConfig({ review: { mode: "gate", labs: ["codex"] } });
  assert.ok(!cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath } }).out.includes("review timeouts"));
});
