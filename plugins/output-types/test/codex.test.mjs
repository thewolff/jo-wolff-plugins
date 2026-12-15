// test/codex.test.mjs — the Stop check under Codex (plan U5, v6): the zero-label rule and the judge's
// evidence lookup read the session's tool calls from output-types' Codex tool log, never Codex's
// transcript. The calls are the captured Codex 0.175.0 PostToolUse payloads, recorded by the real
// recorder hook; the Stop payload is the captured one. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PLUGIN_ROOT, sandbox } from "./helpers.mjs";

const RUN2 = join(PLUGIN_ROOT, "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records");
const mainRec = (n) => JSON.parse(readFileSync(join(RUN2, "main", readdirSync(join(RUN2, "main")).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))), "utf8"));
const STOP = mainRec("041").payload; // turn_id is the captured turn's
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
const LONG = `${"The cache work is finished and the staging window now matches production. ".repeat(10)}`;
const RECEIPTED = "Checked the probe.\n\n**CLAIM** the probe prints its marker:\n\n```\n$ echo probe-shell-ok\nprobe-shell-ok\n```\n";

const hook = (file, payload, env) => spawnSync(process.execPath, [join(PLUGIN_ROOT, "hooks", file)], { input: JSON.stringify(payload), env, encoding: "utf8", timeout: 20_000 });
const codexEnv = (box, extra = {}) => ({ ...box.env, ...CODEX, ...extra });
const record = (box, n, over = {}) => assert.equal(hook("codex-tool-log.mjs", { ...mainRec(n).payload, ...over }, codexEnv(box)).status, 0);
const stop = (box, text, extra = {}) => hook("output-types-stop.mjs", { ...STOP, cwd: box.work, last_assistant_message: text }, codexEnv(box, extra));

test("zero-label on Codex: a long unlabelled reply after three logged calls in this turn is flagged; with two in this turn (and more in another) it is not", () => {
  const a = sandbox();
  for (const n of ["009", "015", "026"]) record(a, n);
  const flagged = stop(a, LONG);
  assert.equal(flagged.status, 0, flagged.stderr);
  assert.match(JSON.parse(flagged.stdout).systemMessage, /3 tool calls/);
  const b = sandbox();
  for (const n of ["009", "015"]) record(b, n);
  for (const n of ["026", "031", "037"]) record(b, n, { turn_id: "an-earlier-turn" });
  const quiet = stop(b, LONG);
  assert.deepEqual([quiet.status, quiet.stdout], [0, ""]);
});

function judgeFor(box) {
  const calls = join(box.root, "judge-calls");
  const script = join(box.root, "judge.sh");
  writeFileSync(script, `#!/bin/sh\ncat >> "${calls}"\necho '{"verdict":"pass","reason":"ok"}'\n`);
  chmodSync(script, 0o755);
  const dir = join(box.root, "config");
  mkdirSync(join(dir, "output-types"), { recursive: true });
  writeFileSync(join(dir, "output-types", "config.json"), JSON.stringify({ judge: true }));
  return { env: { XDG_CONFIG_HOME: dir, OUTPUT_TYPES_JUDGE_BIN: script, OUTPUT_TYPES_STOP_DEADLINE_MS: "20000" }, calls: () => (existsSync(calls) ? readFileSync(calls, "utf8") : "") };
}

test("judge evidence on Codex: a statement naming `echo probe-shell-ok` reaches the judge with the logged call's response; with that call absent it takes the skip path and writes its skipped.log line", () => {
  const a = sandbox();
  record(a, "009");
  const ja = judgeFor(a);
  const r = stop(a, RECEIPTED, ja.env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(ja.calls(), /echo probe-shell-ok/);
  assert.match(ja.calls(), /probe-shell-ok\n/);
  const b = sandbox();
  record(b, "015");
  const jb = judgeFor(b);
  const s = stop(b, RECEIPTED, jb.env);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(jb.calls(), "", "not judged");
  assert.match(readFileSync(join(b.root, "state", "output-types", "skipped.log"), "utf8"), /judge not run: .*matches/);
});

test("under Claude Code the Stop check still reads the transcript: no log is consulted and no Codex transcript is parsed", () => {
  const box = sandbox();
  record(box, "009"); // recorded under Codex env
  const r = hook("output-types-stop.mjs", { ...STOP, cwd: box.work, transcript_path: join(box.root, "none.jsonl"), last_assistant_message: LONG }, { ...box.env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.deepEqual([r.status, r.stdout], [0, ""], "no transcript, no zero-label verdict");
});
