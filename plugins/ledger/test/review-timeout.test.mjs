// review-timeout.test.mjs — review.timeoutSeconds per lab (0.4.14), and a timed-out or failed
// lab's output kept on its cc_reviews row. Fake labs are /bin/sh stubs; slow ones sleep under a
// short `timeoutMs` fallback passed to runReview in process, never under the 60 s config floor.

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, openDb, sandbox, PLUGIN_ROOT } from "./helpers.mjs";
import { repo, commit, stub, review, reviewRows, SID } from "./review-helpers.mjs";
import { REVIEW_TIMEOUT_MS, labTimeoutMs, runReview } from "../lib/review.mjs";
import { openStore } from "../lib/store.mjs";
import { retentionProblems } from "../lib/plugin-evals.mjs";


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

// ---- The runner keeps output (runProcess) ----

const runner = () => import("../lib/review/common.mjs");
/** Run /bin/sh -c `script` under runProcess; the rejection it gives. */
async function failure(script, timeoutMs = 400) {
  const { runProcess } = await runner();
  const b = sandbox();
  try {
    await runProcess("/bin/sh", ["-c", script], { cwd: b.root, timeoutMs, env: b.env });
  } catch (err) {
    return err;
  }
  assert.fail("runProcess resolved");
}

test("runProcess: a timeout rejects with both streams' byte counts in the message and their tails on err.output", async () => {
  const { renderKeptOutput, parseKeptOutput } = await runner();
  const err = await failure("printf 'partial\\n'; printf 'working\\n' >&2; sleep 5");
  assert.equal(err.message, "timed out after 0s (8 bytes on stdout, 8 on stderr; tail kept, see review status)");
  assert.deepEqual(err.output, { stdout: { bytes: 8, kept: 8, text: "partial\n" }, stderr: { bytes: 8, kept: 8, text: "working\n" } });
  const stored = renderKeptOutput(err.output);
  assert.equal(stored, "stdout: 8 bytes, all kept, 8 chars follow\npartial\n\nstderr: 8 bytes, all kept, 8 chars follow\nworking\n");
  assert.deepEqual(parseKeptOutput(stored).stderr, { header: "stderr: 8 bytes, all kept", bytes: 8, text: "working\n" });
});

test("runProcess: a non-zero exit keeps its existing message, appends the byte counts and keeps both tails", async () => {
  const err = await failure("printf 'out\\n'; printf 'boom\\n' >&2; exit 3", 5000);
  assert.equal(err.message, "/bin/sh exited 3: boom (4 bytes on stdout, 5 on stderr; tail kept, see review status)");
  assert.equal(err.output.stdout.text, "out\n");
  assert.equal(err.output.stderr.text, "boom\n");
});

test("runProcess: a silent lab is kept as 0 bytes on both streams", async () => {
  const { renderKeptOutput } = await runner();
  const err = await failure("sleep 5");
  assert.match(err.message, /^timed out after 0s \(0 bytes on stdout, 0 on stderr/);
  assert.equal(renderKeptOutput(err.output), "stdout: 0 bytes, all kept, 0 chars follow\n\nstderr: 0 bytes, all kept, 0 chars follow\n");
});

test("RT-001: one 20,000-byte JSON line, with or without a final newline, keeps 8192 bytes after a line-cut marker", async () => {
  for (const end of ["\\n", ""]) {
    const err = await failure(`printf '{"x":"'; head -c 19990 /dev/zero | tr '\\0' a; printf '"}${end}'; sleep 5`, 1500);
    const out = err.output.stdout;
    assert.equal(out.bytes, 19998 + (end ? 1 : 0), JSON.stringify(end));
    assert.equal(out.kept, 8192);
    assert.ok(out.text.startsWith("…[line cut]a"), out.text.slice(0, 20));
    assert.equal(Buffer.byteLength(out.text.slice("…[line cut]".length)), 8192);
    assert.ok(out.text.endsWith(`"}${end ? "\n" : ""}`));
  }
});

test("RT-001: a cut inside a three-byte character drops only its continuation bytes and decodes with no replacement character", async () => {
  // 1 + 3 × 3000 bytes of "€" (e2 82 ac): the last 8192 bytes start 2 bytes into a character.
  const err = await failure(`printf 'x'; i=0; while [ $i -lt 3000 ]; do printf '\\342\\202\\254'; i=$((i+1)); done; sleep 5`, 1500);
  const out = err.output.stdout;
  assert.equal(out.bytes, 9001);
  assert.ok(out.kept >= 8189 && out.kept <= 8192, String(out.kept));
  const body = out.text.slice("…[line cut]".length);
  assert.ok(out.text.startsWith("…[line cut]€"));
  assert.ok(!body.includes("�"));
  assert.equal(Buffer.byteLength(body), out.kept);
});

test("a cut that falls exactly after a newline keeps whole lines and no marker", async () => {
  const err = await failure(`printf 'first\\n'; head -c 8191 /dev/zero | tr '\\0' b; printf '\\n'; sleep 5`, 1500);
  assert.equal(err.output.stdout.bytes, 8198);
  assert.equal(err.output.stdout.kept, 8192);
  assert.ok(err.output.stdout.text.startsWith("bbb"));
});

test("RT-002: lab stdout that imitates a header does not move where the stderr block starts", async () => {
  const { renderKeptOutput, parseKeptOutput, keptOutputLines } = await runner();
  const err = await failure("printf 'stderr: 5 bytes, all kept, 5 chars follow\\nfake!\\n'; printf 'real\\n' >&2; exit 2", 5000);
  const parsed = parseKeptOutput(renderKeptOutput(err.output));
  assert.equal(parsed.stdout.text, "stderr: 5 bytes, all kept, 5 chars follow\nfake!\n");
  assert.deepEqual(parsed.stderr, { header: "stderr: 5 bytes, all kept", bytes: 5, text: "real\n" });
  assert.deepEqual(keptOutputLines(renderKeptOutput(err.output)), ["stdout: 48 bytes, all kept", "  stderr: 5 bytes, all kept, 5 chars follow", "  fake!", "stderr: 5 bytes, all kept", "  real"]);
});

// ---- runReview keeps the output on the row, and the CLI and review status show it ----

const KIMI_META = '{"role":"meta","type":"system.version","version":"2.1.1"}';

/** runReview in process against the sandbox store, with a short fallback timeout. */
async function reviewIn(b, envBins, { timeoutMs = 1000, labs = null } = {}) {
  const store = openStore({ env: b.env, cwd: b.work });
  try {
    return await runReview({ db: store.db, dbPath: store.dbPath, cwd: b.work, env: { ...b.env, ...envBins }, config: store.config, labs, sessionId: SID, forceRound: true, timeoutMs });
  } finally {
    store.db.close();
  }
}
const lastRow = (b, lab) => reviewRows(b).filter((r) => r.lab === lab).at(-1);

test("per-lab timeout end to end: kimi's 60 s entry beats its 2 s reply while codex keeps the 1 s fallback and times out with its output kept", async () => {
  const b = repo({ labs: ["codex", "kimi"], timeoutSeconds: { kimi: 60 } });
  const codex = shStub(b, "codex", "printf 'partial-codex\\n'; printf 'working\\n' >&2; sleep 5");
  const kimi = shStub(b, "kimi", `sleep 2\ncat <<'EOF'\n${KIMI_META}\n${JSON.stringify({ role: "assistant", content: "PASS" })}\nEOF`);
  const started = Date.now();
  const r = await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: codex, LEDGER_REVIEW_BIN_KIMI: kimi });
  assert.ok(Date.now() - started < 10_000, "the review took 10 s or more");
  assert.equal(lastRow(b, "kimi").verdict, "pass", r.text);
  const row = lastRow(b, "codex");
  assert.equal(row.verdict, "unavailable");
  assert.match(row.reason, /^timed out after 1s \(14 bytes on stdout, 8 on stderr; tail kept, see review status\)$/);
  assert.ok(row.output.includes("partial-codex") && row.output.includes("working"), row.output);
  assert.equal(lastRow(b, "kimi").output, null);
});

test("output kept with the cap: 20,480 bytes per stream keep the last 8192 of each, the final marker line and not the first", async () => {
  const b = repo({ labs: ["codex"] });
  const fill = (tag, fd) => `{ printf 'FIRST-${tag}\\n'; head -c 20460 /dev/zero | tr '\\0' x; printf '\\nLAST-${tag}\\n'; }${fd}`;
  const codex = shStub(b, "codex", `${fill("OUT", "")}; ${fill("ERR", " >&2")}; sleep 5`);
  await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: codex });
  const { output, reason } = lastRow(b, "codex");
  assert.match(reason, /\(20480 bytes on stdout, 20480 on stderr; /);
  assert.ok(output.startsWith("stdout: 20480 bytes, last 8192 kept"), output.slice(0, 80));
  assert.match(output, /\nstderr: 20480 bytes, last 8192 kept, \d+ chars follow\n/);
  for (const t of ["LAST-OUT", "LAST-ERR"]) assert.ok(output.includes(t), t);
  for (const t of ["FIRST-OUT", "FIRST-ERR"]) assert.ok(!output.includes(t), t);
  assert.ok(Buffer.byteLength(output) <= 16384 + 200, String(Buffer.byteLength(output)));
});

test("nothing kept on success: a pass row and a findings row have output null", async () => {
  const b = repo({ labs: ["codex", "claude"] });
  await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS").path, LEDGER_REVIEW_BIN_CLAUDE: stub(b, "claude", "1. [should] b.txt:1 x").path });
  assert.deepEqual(reviewRows(b).map((r) => [r.lab, r.verdict, r.output]), [["codex", "pass", null], ["claude", "findings", null]]);
});

test("a non-zero exit keeps its reason text, appends the byte counts and keeps both streams on the row", async () => {
  const b = repo({ labs: ["codex"] });
  await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: shStub(b, "codex", "printf 'said-out\\n'; printf 'said-err\\n' >&2; exit 3") });
  const row = lastRow(b, "codex");
  assert.match(row.reason, /exited 3: said-err \(9 bytes on stdout, 9 on stderr; tail kept, see review status\)$/);
  assert.ok(row.output.includes("said-out") && row.output.includes("said-err"), row.output);
});

test("a carried row keeps the output: round 1 findings, round 2 times out", async () => {
  const b = repo({ labs: ["codex"] });
  await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] b.txt:1 off by one").path });
  commit(b, "c.txt", "three\n");
  const r = await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: shStub(b, "codex-slow", "printf 'still-going\\n'; sleep 5") });
  const row = lastRow(b, "codex");
  assert.equal(row.verdict, "findings");
  assert.match(row.reason, /^unavailable \(timed out after 1s \(12 bytes on stdout, 0 on stderr; tail kept, see review status\)\); its findings from round 1 stay open$/);
  assert.ok(row.output.includes("still-going"), row.output);
  assert.match(r.text, /^codex: findings.*\n(?:.*\n)*  stdout: 12 bytes, all kept\n    still-going\n  stderr: 0 bytes, all kept$/m);
});

// RT-002: two useful stdout lines and 40 stderr lines; the block shows every header, both
// stdout lines and the last 5 stderr lines, per stream, wherever the row is printed.
const NOISY = "printf 'progress one\\nprogress two\\n'; i=1; while [ $i -le 40 ]; do echo \"noise $i\" >&2; i=$((i+1)); done";
const BLOCK = ["  stdout: 26 bytes, all kept", "    progress one", "    progress two", "  stderr: 351 bytes, all kept", "    noise 36", "    noise 37", "    noise 38", "    noise 39", "    noise 40"].join("\n");

test("RT-002: an exit-3 lab shows the per-stream block under its unavailable line in ledger review and under its row in review status", () => {
  const b = repo({ labs: ["codex"] });
  const out = review(b, [], { LEDGER_REVIEW_BIN_CODEX: shStub(b, "codex", `${NOISY}; exit 3`) }).out;
  assert.match(out, /^codex: unavailable: .* exited 3: .*noise 40 \(26 bytes on stdout, 351 on stderr; tail kept, see review status\)$/m);
  assert.ok(out.includes(`see review status)\n${BLOCK}\n`) || out.endsWith(`see review status)\n${BLOCK}`), out);
  const status = review(b, ["status"]).out;
  assert.ok(status.includes(`see review status)\n${BLOCK}`), status);
  assert.ok(!status.includes("\n    noise 35\n"), status);
});

test("RT-002: the same lab timing out shows the same block in the review text and in review status", async () => {
  const b = repo({ labs: ["codex"] });
  const r = await reviewIn(b, { LEDGER_REVIEW_BIN_CODEX: shStub(b, "codex", `${NOISY}; sleep 5`) });
  assert.ok(r.text.includes(`codex: unavailable: timed out after 1s (26 bytes on stdout, 351 on stderr; tail kept, see review status)\n${BLOCK}`), r.text);
  assert.ok(review(b, ["status"]).out.includes(`see review status)\n${BLOCK}`));
});

test("retention: no new state path and no new review write site", () => {
  const r = retentionProblems(PLUGIN_ROOT);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(
    r.declared.map((d) => d.path),
    ["$XDG_STATE_HOME/ledger/canary", "$XDG_STATE_HOME/ledger/errors.log", "$XDG_DATA_HOME/ledger/ledger.db", "$XDG_CONFIG_HOME/ledger/config.json", "<worktree>/.ai/decision-log", "$TMPDIR/ledger-*"],
  );
  assert.deepEqual(
    r.sites.filter((s) => s.file.startsWith("lib/review")).map((s) => s.file),
    ["lib/review/claudex.mjs", "lib/review/claudex.mjs", "lib/review/common.mjs", "lib/review/common.mjs", "lib/review/kimi.mjs", "lib/review/omp.mjs", "lib/review.mjs", "lib/review.mjs", "lib/review.mjs"],
  );
});
