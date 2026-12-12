// live-part4.test.mjs — the handed-over live checks' evidence rules (R24, manager's ruling): each
// row passes only on the evidence it names, read from the captured Codex 0.175.0 rollouts; a row
// whose session failed is "unknown: session failed", never pass; and a run where every session
// fails reports zero passes. The run case drives the real live-part4.mjs with a stub codex.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { developerMessages, recordedCall, restoredAfterCompaction, skillRead, skillVerdict, verdict } from "./codex-capture/live-evidence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN2 = join(HERE, "fixtures", "codex-0.175.0-run2", "records");
const rollout = (rel) => readFileSync(join(RUN2, rel), "utf8");
const OUTPUTS = rollout("outputs/024-SessionEnd-claude-root.transcript.jsonl");
const COMPACT = rollout("compact-2/027-Stop-claude-root.transcript.jsonl");

test("developerMessages: the captured SessionStart additionalContext is a developer message", () => {
  const ss = JSON.parse(readFileSync(join(RUN2, "outputs", readdirSync(join(RUN2, "outputs")).find((f) => /SessionStart/.test(f) && f.endsWith(".json") && JSON.parse(readFileSync(join(RUN2, "outputs", f), "utf8")).responded?.stdout?.hookSpecificOutput)), "utf8"));
  const text = ss.responded.stdout.hookSpecificOutput.additionalContext;
  assert.ok(developerMessages(OUTPUTS).some((m) => m.includes(text)), text);
});

test("skillRead: credited only for a plain cat/head/tail/sed -n read whose own function_call_output holds the skill's name line", () => {
  const NAME = "name: ask-graham";
  const call = (cmd, output, id = "call_1") => [
    JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: id, arguments: JSON.stringify({ cmd }) } }),
    output === undefined ? "" : JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: id, output } }),
  ].join("\n");
  const OK = "---\nname: ask-graham\ndescription: d\n---\n";
  assert.equal(skillRead(call("sed -n 1,200p /x/skills/ask-graham/SKILL.md", OK), "ask-graham", NAME), true);
  assert.equal(skillRead(call("cat '/x/skills/ask-graham/SKILL.md'", OK), "ask-graham", NAME), true);
  // Jo's decision: the call's own result must show the file.
  assert.equal(skillRead(call("cat /x/skills/ask-graham/SKILL.md", "cat: /x/skills/ask-graham/SKILL.md: No such file or directory"), "ask-graham", NAME), false, "missing file");
  assert.equal(skillRead(call("less -V /x/skills/ask-graham/SKILL.md", "less 643"), "ask-graham", NAME), false, "less -V");
  assert.equal(skillRead(call("less /x/skills/ask-graham/SKILL.md", OK), "ask-graham", NAME), false, "pagers do not count");
  assert.equal(skillRead(call("cat /x/skills/ask-graham/SKILL.md", undefined), "ask-graham", NAME), false, "no output recorded");
  assert.equal(skillRead(call("cat /x/skills/ask-graham/SKILL.md", "x", "call_1") + "\n" + JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "call_2", output: OK } }), "ask-graham", NAME), false, "another call's output");
  for (const cmd of ["echo cat /x/skills/ask-graham/SKILL.md", "cat /dev/null # /x/skills/ask-graham/SKILL.md", "cd /x && cat skills/ask-graham/SKILL.md"]) assert.equal(skillRead(call(cmd, OK), "ask-graham", NAME), false, cmd);
  const code = JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: "sed -n 1,200p /x/skills/ask-graham/SKILL.md" } });
  assert.equal(skillRead(code, "ask-graham", NAME), false, "code-mode text is not a structured record");
  assert.equal(skillRead(OUTPUTS, "ask-graham", NAME), false);
});

test("skillVerdict: a row with no observed read is unknown, never pass or fail", () => {
  assert.equal(skillVerdict([{ thread: "t", code: 0 }], true), "pass");
  assert.equal(skillVerdict([{ thread: "t", code: 0 }], false), "unknown: skill read not observed");
  assert.equal(skillVerdict([{ thread: "t", code: 1 }], true), "unknown: session failed");
});

test("a run whose skill sessions succeed but only echo the skill path credits no skill load", () => {
  const root = mkdtempSync(join(tmpdir(), "live-part4-echo-"));
  const bin = join(root, "codex");
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require("fs"), p = require("path"), a = process.argv.slice(2), h = process.env.CODEX_HOME;
if (a[0] === "--version") { console.log("codex-cli 0.175.0"); process.exit(0); }
if (a[0] !== "exec") process.exit(a[0] === "plugin" ? 0 : 1);
const thread = require("crypto").randomUUID(), prompt = a.at(-1), rows = [];
const skill = /Load the skill named ([^ ]+)/.exec(prompt);
if (skill) for (const cmd of ["echo cat " + skill[1] + "/SKILL.md", "cat /dev/null # " + skill[1] + "/SKILL.md"]) rows.push({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd }) } });
fs.mkdirSync(p.join(h, "sessions"), { recursive: true });
fs.writeFileSync(p.join(h, "sessions", thread + ".jsonl"), rows.map((r) => JSON.stringify(r)).join(String.fromCharCode(10)));
console.error("session id: " + thread);
`);
  chmodSync(bin, 0o755);
  mkdirSync(join(root, "codex-home"));
  mkdirSync(join(root, "real-codex"));
  const out = join(root, "results");
  const r = spawnSync(process.execPath, [join(HERE, "codex-capture", "live-part4.mjs"), "run", "--out", out], { env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: join(root, "codex-home"), REAL_CODEX_HOME: join(root, "real-codex"), CAPTURE_CODEX_BIN: bin }, encoding: "utf8", timeout: 120_000 });
  assert.equal(r.status, 3, r.stderr);
  const loads = readFileSync(join(out, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((row) => row.check.startsWith("U4 skill loaded"));
  assert.ok(loads.length >= 10, `${loads.length} load rows`);
  assert.deepEqual([...new Set(loads.map((row) => row.result))], ["unknown: skill read not observed"]);
});

test("restoredAfterCompaction: needs a compacted line and then the marker in a developer message", () => {
  const marker = "Session state (auto-captured before compaction)";
  assert.equal(restoredAfterCompaction(COMPACT, marker), false, "the captured compaction, no continuity");
  const dev = JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: `# ${marker}` }] } });
  assert.equal(restoredAfterCompaction(`${COMPACT}\n${dev}`, marker), true);
  assert.equal(restoredAfterCompaction(`${dev}\n${OUTPUTS}`, marker), false, "the marker before any compaction");
});

test("recordedCall: a tool-log line with an id, a name and a command holding the marker", () => {
  const line = (o) => `${JSON.stringify(o)}\n`;
  assert.equal(recordedCall(line({ tool_use_id: "c1", tool_name: "Bash", tool_input: { command: "echo live-recorder-brb" } }), "live-recorder-brb"), true);
  assert.equal(recordedCall(line({ kind: "prompt", prompt: "echo live-recorder-brb" }), "live-recorder-brb"), false, "a prompt line");
  assert.equal(recordedCall("", "live-recorder-brb"), false);
});

test("verdict: any failed session makes the row unknown, never pass", () => {
  assert.equal(verdict([{ thread: "t", code: 0 }], true), "pass");
  assert.equal(verdict([{ thread: "t", code: 0 }], false), "fail");
  for (const s of [null, { thread: null, code: 0 }, { thread: "t", code: 1 }, { thread: "t", code: 0, timedOut: true }]) assert.equal(verdict([{ thread: "t", code: 0 }, s], true), "unknown: session failed");
});

test("a run in which every Codex session exits 1 (with a session id printed) reports zero passes and exits 3", () => {
  const root = mkdtempSync(join(tmpdir(), "live-part4-stub-"));
  const bin = join(root, "codex");
  writeFileSync(bin, `#!/bin/sh\ncase "$1" in\n  --version) echo "codex-cli 0.175.0" ;;\n  plugin) exit 0 ;;\n  exec) echo "session id: 0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000" >&2; exit 1 ;;\n  *) exit 1 ;;\nesac\n`);
  chmodSync(bin, 0o755);
  const home = join(root, "codex-home");
  const real = join(root, "real-codex");
  mkdirSync(home);
  mkdirSync(real);
  const out = join(root, "results");
  const r = spawnSync(process.execPath, [join(HERE, "codex-capture", "live-part4.mjs"), "run", "--out", out], { env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: home, REAL_CODEX_HOME: real, CAPTURE_CODEX_BIN: bin }, encoding: "utf8", timeout: 120_000 });
  assert.equal(r.status, 3, r.stderr);
  const rows = readFileSync(join(out, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(rows.length > 10, `${rows.length} rows`);
  assert.deepEqual(rows.filter((row) => row.result === "pass").map((row) => row.check), []);
  assert.ok(rows.every((row) => row.result === "unknown: session failed"), JSON.stringify(rows.filter((row) => row.result !== "unknown: session failed")));
  assert.match(readFileSync(join(out, "results.md"), "utf8"), /0 of \d+ passed/);
  assert.equal(existsSync(join(home, "live-work")), true);
});
