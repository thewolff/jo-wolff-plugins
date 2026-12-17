// harness.test.mjs — lib/harness.mjs: detection, accessors, output stripping, and the Codex tool
// log (plan U3). Fixtures: test/fixtures/codex-0.175.0-run2 (Codex 0.175.0 captures) and
// test/fixtures/claude-2.1.345-plugin-root (the live Claude Code negative control). Every
// concurrency case runs real separate recorder processes (test/harness/tool-log-writer.mjs).

import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LINE_MAX_BYTES, LOG_MAX_CHARS, codexAnswer, codexOutput, recordPrompt, filesTouched, harnessOf, lastAssistantMessage, promptHistory, recordToolCall, shellCommand, toolHistory, toolLogDir,
} from "../lib/harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Every plugin that vendors lib/harness.mjs (D10). */
const HARNESS_COPIES = ["output-types", "ctx-watch", "brb", "ask-graham", "i-have-audhd", "continuity", "pattern-check", "skill-check"];
const REPO = join(HERE, "..", "..", "..");
const RUN2 = join(HERE, "fixtures", "codex-0.175.0-run2", "records");
const CLAUDE = join(HERE, "fixtures", "claude-2.1.345-plugin-root");
const rec = (rel) => JSON.parse(readFileSync(join(RUN2, rel), "utf8"));
const mainRec = (n) => rec(`main/${readdirSync(join(RUN2, "main")).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))}`);
const WRITER = join(HERE, "harness", "tool-log-writer.mjs");
const PLUGIN = "probe-plugin";
const SID = "11111111-2222-4333-8444-555555555555";

const call = (id, extra = {}) => ({ session_id: SID, turn_id: "turn-1", hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `echo ${id}` }, tool_response: `${id}\n`, tool_use_id: id, ...extra });

function stateEnv() {
  const root = mkdtempSync(join(tmpdir(), "harness-"));
  return { root, env: { ...process.env, NODE_TEST_CONTEXT: "", XDG_STATE_HOME: join(root, "state"), HOME: root } };
}

/** Start one recorder process; resolves with its exit code and stderr. */
function writer(env, payload, maxBytes, barrier, name, at = "rotate") {
  const args = [WRITER, PLUGIN, JSON.stringify(payload), String(maxBytes), ...(barrier ? [barrier, name, at] : [])];
  const p = spawn(process.execPath, args, { env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => (err += d));
  return new Promise((resolve) => p.on("exit", (code) => resolve({ code, err })));
}

async function until(pred, ms = 15_000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("tool log (R13, Jo's binding case): two writers both see the same full log, A rotates and writes, then B rotates and writes; all six ids survive", async () => {
  const { root, env } = stateEnv();
  const seeds = ["S1", "S2", "S3", "S4"];
  for (const id of seeds) recordToolCall(PLUGIN, call(id), { env, maxBytes: 1 << 30 });
  const current = join(toolLogDir(PLUGIN, env), `${SID}.jsonl`);
  const cap = statSync(current).size; // the four seeds fill the current file exactly to the cap
  const barrier = join(root, "barrier");
  mkdirSync(barrier);
  const a = writer(env, call("A"), cap, barrier, "A");
  const b = writer(env, call("B"), cap, barrier, "B");
  // Both have read the full file's size and stopped just before rotating.
  await until(() => existsSync(join(barrier, "A.seen")) && existsSync(join(barrier, "B.seen")));
  writeFileSync(join(barrier, "A.go"), "");
  assert.deepEqual(await a, { code: 0, err: "" });
  writeFileSync(join(barrier, "B.go"), "");
  assert.deepEqual(await b, { code: 0, err: "" });
  const ids = toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id);
  assert.deepEqual([...ids].sort(), ["A", "B", "S1", "S2", "S3", "S4"], `files: ${readdirSync(toolLogDir(PLUGIN, env)).join(", ")}`);
});

// ---- detection (v7, R8) ----

test("harnessOf: every captured Codex hook, lifecycle and tool event, routes to Codex by its recorded env", () => {
  for (const rel of ["smoke/001-SessionStart-plugin-root.json", "compact-2/005-SessionStart-plugin-root.json", "compact-2/010-SessionStart-plugin-root.json", "main/042-SessionEnd-claude-root.json", "main/009-PostToolUse-m=_.json"]) {
    assert.equal(harnessOf(rec(rel).env), "codex", rel);
  }
});

test("harnessOf: the live Claude Code control (SessionStart, PreToolUse, PostToolUse, Stop, SessionEnd) routes to Claude", () => {
  const events = readdirSync(CLAUDE).map((f) => JSON.parse(readFileSync(join(CLAUDE, f), "utf8")));
  assert.deepEqual(events.map((e) => e.event).sort(), ["PostToolUse", "PreToolUse", "SessionEnd", "SessionStart", "Stop"]);
  for (const e of events) assert.equal(harnessOf(e.env), "claude", e.event);
});

test("harnessOf: empty, malformed or unrecognised env is unknown, never Codex, never throws", () => {
  for (const env of [undefined, null, "PLUGIN_ROOT", {}, { PLUGIN_ROOT: "" }, { PLUGIN_ROOT: 1 }, { HOME: "/h" }]) assert.equal(harnessOf(env), "unknown", JSON.stringify(env));
});

// ---- accessors ----

test("shellCommand: the same answer for a Codex and a Claude Bash call; null for anything else", () => {
  const codex = mainRec("009").payload;
  assert.equal(shellCommand(codex), "echo probe-shell-ok");
  assert.equal(shellCommand({ tool_name: "Bash", tool_input: { command: "echo probe-shell-ok" }, tool_response: { stdout: "probe-shell-ok\n", stderr: "", interrupted: false } }), "echo probe-shell-ok");
  for (const p of [null, {}, "x", { tool_name: "Bash" }, { tool_name: "Bash", tool_input: { command: 3 } }, mainRec("026").payload]) assert.equal(shellCommand(p), null);
});

test("filesTouched: every path an apply_patch names, the same as the equivalent Claude Write calls", () => {
  assert.deepEqual(filesTouched(mainRec("026").payload), ["probe-a.txt", "probe-b.txt"]);
  const claude = ["probe-a.txt", "probe-b.txt"].flatMap((f) => filesTouched({ tool_name: "Write", tool_input: { file_path: f, content: "a\n" } }));
  assert.deepEqual(claude, ["probe-a.txt", "probe-b.txt"]);
  const patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n*** Move to: b.txt\n*** Delete File: c.txt\n*** End Patch";
  assert.deepEqual(filesTouched({ tool_name: "apply_patch", tool_input: { command: patch } }), ["a.txt", "b.txt", "c.txt"]);
  assert.deepEqual(filesTouched({ tool_name: "Edit", tool_input: { file_path: "/r/x.mjs" } }), ["/r/x.mjs"]);
  assert.deepEqual(filesTouched({ tool_name: "NotebookEdit", tool_input: { notebook_path: "/r/n.ipynb" } }), ["/r/n.ipynb"]);
  for (const p of [null, {}, { tool_name: "apply_patch" }, { tool_name: "apply_patch", tool_input: {} }, mainRec("009").payload]) assert.equal(filesTouched(p), null);
});

test("lastAssistantMessage: Codex reads the payload; Claude gets exactly what the plugin's own transcript reader returns", () => {
  const stop = mainRec("041");
  assert.equal(lastAssistantMessage(stop.payload, stop.env, () => assert.fail("Codex must not read the transcript")), stop.payload.last_assistant_message);
  const claudeEnv = JSON.parse(readFileSync(join(CLAUDE, "Stop.json"), "utf8")).env;
  const seen = [];
  const reader = (p) => (seen.push(p), "from the transcript");
  const payload = { hook_event_name: "Stop", transcript_path: "/t.jsonl" };
  assert.equal(lastAssistantMessage(payload, claudeEnv, reader), "from the transcript");
  assert.deepEqual(seen, [payload]);
  assert.equal(lastAssistantMessage({}, stop.env, reader), null);
});

// ---- output (v7, R10) ----

test("codexOutput (stripped control): the captured deny-plus-unknown-field output becomes the supported deny shape Codex honoured", () => {
  const unknown = rec("outputs/012-PreToolUse-m=Bash.json");
  const honoured = rec("outputs/007-PreToolUse-m=Bash.json");
  const out = codexOutput("PreToolUse", unknown.responded.stdout);
  assert.equal("probeUnknownField" in out, false);
  assert.deepEqual(Object.keys(out), Object.keys(honoured.responded.stdout));
  assert.deepEqual(Object.keys(out.hookSpecificOutput).sort(), Object.keys(honoured.responded.stdout.hookSpecificOutput).sort());
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  // As captured: the supported deny stopped its command (no PostToolUse for it) ...
  const outputs = readdirSync(join(RUN2, "outputs")).filter((f) => f.includes("PostToolUse") && f.endsWith(".json")).map((f) => rec(`outputs/${f}`).payload.tool_input?.command);
  assert.equal(outputs.includes(honoured.payload.tool_input.command), false);
});

test("codexOutput (not-stripped control): unstripped, the captured output failed open and its command ran", () => {
  const unknown = rec("outputs/012-PreToolUse-m=Bash.json");
  assert.equal(rec("outputs/013-PostToolUse-m=_.json").payload.tool_input.command, unknown.payload.tool_input.command);
});

test("codexOutput: F8's parsed-but-unsupported fields and per-event unknown fields are removed; nothing left is null", () => {
  const out = codexOutput("PreToolUse", { continue: false, stopReason: "x", suppressOutput: true, decision: "approve", systemMessage: "m", hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "r", additionalContext: "c" } });
  assert.deepEqual(out, { systemMessage: "m", hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "c" } });
  assert.deepEqual(codexOutput("Stop", { decision: "block", reason: "r", hookSpecificOutput: { hookEventName: "Stop", additionalContext: "c" } }), { decision: "block", reason: "r" });
  assert.deepEqual(codexOutput("SessionStart", { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } }), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } });
  assert.equal(codexOutput("SessionStart", { continue: true, suppressOutput: true }), null);
  assert.equal(codexOutput("SessionEnd", { systemMessage: "m" }), null);
  for (const bad of [null, "x", []]) assert.equal(codexOutput("Stop", bad), null);
});

// ---- the recorder hook, as a spawned process ----

const HOOK = (plugin) => join(REPO, "plugins", plugin, "hooks", "codex-tool-log.mjs");
function runRecorder(plugin, payload, env) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [HOOK(plugin)], { input, env, encoding: "utf8", timeout: 20_000 });
}
const codexEnv = (env) => ({ ...env, PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" });

test("recorder (Records): main 009, 015, 026, 031, 037 in order yield five lines, returned in order; mcp__ctx__status is MCP to server ctx", () => {
  const { env } = stateEnv();
  for (const n of ["009", "015", "026", "031", "037"]) {
    const r = runRecorder("output-types", mainRec(n).payload, codexEnv(env));
    assert.deepEqual([r.status, r.stdout], [0, ""], `${n}: ${r.stderr}`);
  }
  const sid = mainRec("009").payload.session_id;
  const files = readdirSync(toolLogDir("output-types", env));
  assert.deepEqual(files, [`${sid}.jsonl`]);
  assert.equal(readFileSync(join(toolLogDir("output-types", env), files[0]), "utf8").trim().split("\n").length, 5);
  const h = toolHistory("output-types", sid, { env });
  assert.deepEqual(h.map((c) => c.tool_name), ["Bash", "Bash", "apply_patch", "mcp__probe__probe_echo", "mcp__ctx__status"]);
  assert.deepEqual(h.map((c) => c.tool_use_id), ["009", "015", "026", "031", "037"].map((n) => mainRec(n).payload.tool_use_id));
  assert.deepEqual(h.map((c) => [c.is_mcp, c.mcp_server]), [[false, null], [false, null], [false, null], [true, "probe"], [true, "ctx"]]);
  assert.match(h[3].response_text, /^probe-echo: probe-mcp$/);
  assert.match(h[1].response_text, /No such file/);
});

// The Claude baseline is main as merged (b143e15): main may change Claude files; this branch may not.
const CLAUDE_BASE = "b143e15";
const atBase = (path) => spawnSync("git", ["show", `${CLAUDE_BASE}:${path}`], { cwd: REPO, encoding: "utf8" });
const claudeFiles = (list) => list.filter((f) => /^plugins\/[^/]+\/(hooks\/hooks\.json|\.claude-plugin\/plugin\.json)$/.test(f)).sort();
// Plan D6 (part 2, reviewed): Ledger's handlers moved from command "node" + args [script] to one command string.
const d6 = (hooks) => JSON.parse(JSON.stringify(hooks), (k, v) => (v && v.command === "node" && Array.isArray(v.args) && v.args.length === 1 ? (({ args, ...rest }) => ({ ...rest, command: `node "${args[0]}"` }))(v) : v));

// Plugins added to main after b143e15. Each new plugin's PR adds its name here; the list keeps the
// guard that no plugin that existed at b143e15 silently gains or loses a Claude hook file.
const ADDED_AFTER_BASE = ["skill-check", "visual-proof"];

test("U3 invariant: every plugin's Claude hooks.json and .claude-plugin manifest equal main's at b143e15, except the release version and Ledger's reviewed D6 handler strings", () => {
  const base = claudeFiles(spawnSync("git", ["ls-tree", "-r", "--name-only", CLAUDE_BASE, "plugins"], { cwd: REPO, encoding: "utf8" }).stdout.split("\n"));
  const all = claudeFiles(readdirSync(join(REPO, "plugins")).flatMap((p) => [`plugins/${p}/hooks/hooks.json`, `plugins/${p}/.claude-plugin/plugin.json`]).filter((f) => existsSync(join(REPO, f))));
  const added = (f) => ADDED_AFTER_BASE.includes(f.split("/")[1]);
  const head = all.filter((f) => !added(f));
  assert.deepEqual(head, base, "the set of Claude hook files and manifests changed");
  for (const p of ADDED_AFTER_BASE) {
    for (const f of [`plugins/${p}/hooks/hooks.json`, `plugins/${p}/.claude-plugin/plugin.json`]) assert.ok(all.includes(f), `${f}: a plugin listed in ADDED_AFTER_BASE lacks its Claude file`);
  }
  assert.ok(base.length >= 26, `only ${base.length} files compared`);
  for (const f of base) {
    const then = atBase(f).stdout;
    const now = readFileSync(join(REPO, f), "utf8");
    if (f.endsWith("plugin.json")) {
      const t = JSON.parse(then);
      assert.deepEqual({ ...JSON.parse(now), version: t.version }, t, `${f}: changed beyond its version`);
    } else if (f === "plugins/ledger/hooks/hooks.json") {
      assert.deepEqual(JSON.parse(now), d6(JSON.parse(then)), `${f}: changed beyond the D6 handler strings`);
    } else {
      assert.equal(now, then, `${f}: changed since ${CLAUDE_BASE}`);
    }
  }
});

test("recorder (Claude never runs it): neither Claude file names the recorder; hooks.codex.json does", () => {
  for (const p of ["output-types", "ctx-watch"]) {
    for (const f of [`plugins/${p}/.claude-plugin/plugin.json`, `plugins/${p}/hooks/hooks.json`]) assert.equal(readFileSync(join(REPO, f), "utf8").includes("codex-tool-log"), false, f);
    assert.equal(readFileSync(join(REPO, `plugins/${p}/hooks/hooks.codex.json`), "utf8").includes("codex-tool-log"), true);
  }
});

test("recorder (second guard): every Claude PostToolUse fixture in the repository, under Claude's env, writes no file", () => {
  const { root, env } = stateEnv();
  const claudeEnv = { ...env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
  delete claudeEnv.PLUGIN_ROOT;
  const scenarios = ["ctx-watch/evals/failed-other-call", "ctx-watch/evals/failed-ctx-call-down", "delegation/evals/delegation-guard-reset-on-spawn", "delegation/evals/send-message-check-deny-undelivered", "delegation/evals/send-message-check-silent-delivered", "ledger/evals/post-tool-use-commit", "ledger/evals/post-tool-use-failure-commit"];
  let fed = 0;
  for (const s of scenarios) {
    const sc = JSON.parse(readFileSync(join(REPO, "plugins", `${s}.scenario.json`), "utf8"));
    const stdin = JSON.parse(JSON.stringify(sc.stdin ?? sc.input ?? {}).replaceAll("${SESSION_ID}", SID).replaceAll("${TRANSCRIPT}", "/t.jsonl").replaceAll("${CWD}", root));
    for (const p of ["output-types", "ctx-watch"]) {
      const r = runRecorder(p, { ...stdin, hook_event_name: "PostToolUse", tool_use_id: stdin.tool_use_id ?? "toolu_synthetic" }, claudeEnv);
      assert.deepEqual([r.status, r.stdout], [0, ""], s);
      fed++;
    }
  }
  assert.equal(fed, scenarios.length * 2);
  assert.equal(existsSync(join(root, "state")), false, "a Claude payload wrote state");
});

test("recorder (keying): two session ids write two files; a session id of ../x writes nothing", () => {
  const { root, env } = stateEnv();
  assert.equal(runRecorder("output-types", call("k1"), codexEnv(env)).status, 0);
  assert.equal(runRecorder("output-types", call("k2", { session_id: "aaaaaaaa-0000-4000-8000-000000000000" }), codexEnv(env)).status, 0);
  assert.deepEqual(readdirSync(toolLogDir("output-types", env)).sort(), ["11111111-2222-4333-8444-555555555555.jsonl", "aaaaaaaa-0000-4000-8000-000000000000.jsonl"]);
  const { root: root2, env: env2 } = stateEnv();
  assert.equal(runRecorder("output-types", call("k3", { session_id: "../x" }), codexEnv(env2)).status, 0);
  assert.equal(existsSync(join(root2, "state")), false);
  assert.equal(existsSync(join(root2, "x.jsonl")), false);
  assert.ok(root);
});

test("tool history (turn scoping): lines from an earlier turn_id are not counted for the current turn", () => {
  const { env } = stateEnv();
  for (const [id, turn] of [["t1a", "turn-1"], ["t1b", "turn-1"], ["t2a", "turn-2"]]) recordToolCall(PLUGIN, call(id, { turn_id: turn }), { env });
  assert.deepEqual(toolHistory(PLUGIN, SID, { env, turnId: "turn-2" }).map((c) => c.tool_use_id), ["t2a"]);
  assert.equal(toolHistory(PLUGIN, SID, { env }).length, 3);
});

test("recorder (bounds): a 30,000-character tool_response is stored cut, with truncated: true", () => {
  const { env } = stateEnv();
  recordToolCall(PLUGIN, call("big", { tool_response: "x".repeat(30_000) }), { env });
  const [c] = toolHistory(PLUGIN, SID, { env });
  assert.equal(c.truncated, true);
  assert.equal(JSON.stringify(c.tool_input).length + c.response_text.length, LOG_MAX_CHARS);
  recordToolCall(PLUGIN, call("huge-input", { tool_input: { command: "y".repeat(30_000) } }), { env });
  const h = toolHistory(PLUGIN, SID, { env }).find((x) => x.tool_use_id === "huge-input");
  assert.equal(h.truncated, true);
  assert.equal(typeof h.tool_input, "string");
  assert.equal(h.tool_input.length, LOG_MAX_CHARS);
});

test("tool log (overlap): 20 writers at once with distinct ids, plus 2 sharing one id, read back as exactly 21 ids, once each", async () => {
  const { env } = stateEnv();
  const ids = Array.from({ length: 20 }, (_, i) => `ov${i}`);
  const runs = await Promise.all([...ids.map((id) => writer(env, call(id), 1 << 30)), writer(env, call("shared"), 1 << 30), writer(env, call("shared"), 1 << 30)]);
  for (const r of runs) assert.deepEqual(r, { code: 0, err: "" });
  const got = toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id);
  assert.equal(got.length, 21);
  assert.deepEqual([...got].sort(), [...ids, "shared"].sort());
});

test("tool log (retry): the same payload replayed is returned once", () => {
  const { env } = stateEnv();
  for (let i = 0; i < 3; i++) recordToolCall(PLUGIN, call("retried"), { env });
  assert.deepEqual(toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id), ["retried"]);
});

test("tool log (rotation): writers crossing the cap at once lose nothing recent; only the oldest history is lost, and at least one cap of it is kept", async () => {
  const { env } = stateEnv();
  const one = statSync((recordToolCall(PLUGIN, call("p000"), { env, maxBytes: 1 << 30 }), join(toolLogDir(PLUGIN, env), `${SID}.jsonl`))).size;
  const cap = one * 5;
  // Phase 1, one writer at a time: 40 lines, eight caps, so earlier segments are pruned.
  const phase1 = ["p000", ...Array.from({ length: 39 }, (_, i) => `p${String(i + 1).padStart(3, "0")}`)];
  for (const id of phase1.slice(1)) recordToolCall(PLUGIN, call(id), { env, maxBytes: cap });
  // Phase 2, eight writers at once, after the current file is filled to the cap, so they all
  // cross it together (several see it full and rotate).
  while (statSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`)).size < cap) recordToolCall(PLUGIN, call(`fill${Math.random()}`), { env, maxBytes: 1 << 30 });
  const phase2 = Array.from({ length: 8 }, (_, i) => `c${i}`);
  for (const r of await Promise.all(phase2.map((id) => writer(env, call(id), cap)))) assert.deepEqual(r, { code: 0, err: "" });
  const got = toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id);
  for (const id of phase2) assert.ok(got.includes(id), `${id} lost`);
  const lost = phase1.filter((id) => !got.includes(id));
  assert.ok(lost.length > 0, "nothing was pruned; the case did not exercise loss");
  assert.deepEqual(lost, phase1.slice(0, lost.length), "a lost id is not from the oldest history");
  const dir = toolLogDir(PLUGIN, env);
  const rotated = readdirSync(dir).filter((f) => f !== `${SID}.jsonl`).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  assert.ok(rotated >= cap, `rotated history kept is ${rotated} bytes, under one cap (${cap})`);
});

test("recorder (cleanup at SessionStart): a log last written 8 days ago goes to the Trash; one 6 days old stays", () => {
  const { root, env } = stateEnv();
  mkdirSync(join(root, ".Trash"));
  const dir = toolLogDir("output-types", env);
  mkdirSync(dir, { recursive: true });
  const day = 86_400_000;
  for (const [name, age] of [["old-session.jsonl", 8], ["new-session.jsonl", 6]]) {
    writeFileSync(join(dir, name), "{}\n");
    const t = new Date(Date.now() - age * day);
    utimesSync(join(dir, name), t, t);
  }
  const r = runRecorder("output-types", { session_id: SID, hook_event_name: "SessionStart", source: "startup" }, codexEnv(env));
  assert.deepEqual([r.status, r.stdout], [0, ""], r.stderr);
  assert.deepEqual(readdirSync(dir), ["new-session.jsonl"]);
  const trashed = readdirSync(join(root, ".Trash"));
  assert.equal(trashed.length, 1);
  assert.match(trashed[0], /^output-types-codex-tools-old-session\.jsonl-/);
});

test("recorder (fail-open): an unwritable state directory, empty stdin and malformed JSON each exit 0 with no stdout", () => {
  const { root, env } = stateEnv();
  mkdirSync(join(root, "state"));
  chmodSync(join(root, "state"), 0o500);
  try {
    for (const input of [call("unwritable"), "", "{not json"]) {
      const r = runRecorder("output-types", input, codexEnv(env));
      assert.deepEqual([r.status, r.stdout], [0, ""], `${JSON.stringify(input).slice(0, 40)}: ${r.stderr}`);
    }
  } finally {
    chmodSync(join(root, "state"), 0o700);
  }
  assert.equal(existsSync(toolLogDir("output-types", env)), false);
});

test("tool history (fail-open): one corrupt line still yields the others; a missing log is null", () => {
  const { env } = stateEnv();
  recordToolCall(PLUGIN, call("before"), { env });
  writeFileSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`), '{"tool_use_id": "cut\n', { flag: "a" });
  recordToolCall(PLUGIN, call("after"), { env });
  assert.deepEqual(toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id), ["before", "after"]);
  assert.equal(toolHistory(PLUGIN, "bbbbbbbb-0000-4000-8000-000000000000", { env }), null);
  assert.equal(toolHistory(PLUGIN, "../x", { env }), null);
  assert.equal(promptHistory(PLUGIN, "bbbbbbbb-0000-4000-8000-000000000000", { env }), null);
});

test("ctx-watch recorder (R9): a Codex user prompt is recorded with its turn_id; output-types records none", () => {
  const { env } = stateEnv();
  const prompt = mainRec("004").payload;
  for (const p of ["ctx-watch", "output-types"]) {
    const r = runRecorder(p, prompt, codexEnv(env));
    assert.deepEqual([r.status, r.stdout], [0, ""], r.stderr);
  }
  assert.deepEqual(promptHistory("ctx-watch", prompt.session_id, { env }), [{ turn_id: prompt.turn_id, prompt: prompt.prompt, ts: promptHistory("ctx-watch", prompt.session_id, { env })[0].ts }]);
  assert.equal(promptHistory("output-types", prompt.session_id, { env }), null);
  assert.deepEqual(toolHistory("ctx-watch", prompt.session_id, { env }), []);
});

test("harness.mjs copies (D10): every plugin's copy is byte-identical to plugin-kit's", () => {
  const source = readFileSync(join(HERE, "..", "lib", "harness.mjs"));
  for (const p of HARNESS_COPIES) assert.ok(readFileSync(join(REPO, "plugins", p, "lib", "harness.mjs")).equals(source), `${p}/lib/harness.mjs differs; copy plugin-kit/lib/harness.mjs again`);
});

// ---- review round 1 (R16, R17, R20, permissions, R19) ----

function seed(env, ids) {
  for (const id of ids) recordToolCall(PLUGIN, call(id), { env, maxBytes: 1 << 30 });
  return statSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`)).size;
}

test("tool log (R16): a writer paused after choosing its segment name, while another rotates and appends 05, then finishing with 06, loses nothing", async () => {
  const { root, env } = stateEnv();
  const cap = seed(env, ["01", "02", "03", "04"]);
  const barrier = join(root, "barrier");
  mkdirSync(barrier);
  const a = writer(env, call("06"), cap, barrier, "A");
  await until(() => existsSync(join(barrier, "A.seen")));
  assert.deepEqual(await writer(env, call("05"), cap), { code: 0, err: "" });
  writeFileSync(join(barrier, "A.go"), "");
  assert.deepEqual(await a, { code: 0, err: "" });
  assert.deepEqual(toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id), ["01", "02", "03", "04", "05", "06"]);
});

test("tool log (R17): a writer that rotates and appends between a reader's first and later reads hides nothing that was on disk when the read began", () => {
  const { env } = stateEnv();
  const cap = seed(env, ["01", "02", "03", "04"]);
  let ran = false;
  const ids = toolHistory(PLUGIN, SID, {
    env,
    afterFirstRead: () => {
      const r = spawnSync(process.execPath, [WRITER, PLUGIN, JSON.stringify(call("05")), String(cap)], { env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      ran = true;
    },
  }).map((c) => c.tool_use_id);
  assert.ok(ran);
  for (const id of ["01", "02", "03", "04"]) assert.ok(ids.includes(id), `${id} hidden: got ${ids}`);
  assert.deepEqual(toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id), ["01", "02", "03", "04", "05"]);
});

const lastLineBytes = (env) => {
  const text = readFileSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`), "utf8").trimEnd().split("\n");
  return Buffer.byteLength(`${text.at(-1)}\n`);
};

test("tool log (R20, revised ruling): every serialized line is at most LINE_MAX_BYTES, for Code Reviewer's four cases", () => {
  const { env } = stateEnv();
  const cases = {
    "capped ASCII": call("ascii", { tool_response: "x".repeat(30_000) }),
    "three-byte UTF-8": call("utf8", { tool_response: "€".repeat(30_000) }),
    "escaped control characters": call("ctrl", { tool_response: "\u0001".repeat(30_000) }),
    "oversized id": call("i".repeat(180_000), { tool_response: "" }),
    "oversized input": call("bigin", { tool_input: { command: "€".repeat(30_000) } }),
  };
  for (const [name, payload] of Object.entries(cases)) {
    recordToolCall(PLUGIN, payload, { env, maxBytes: 1 << 30 });
    assert.ok(lastLineBytes(env) <= LINE_MAX_BYTES, `${name}: ${lastLineBytes(env)} bytes`);
  }
  const h = toolHistory(PLUGIN, SID, { env });
  assert.deepEqual(h.map((c) => c.truncated), [true, true, true, true, true]);
  assert.equal(h[3].tool_use_id, `${"i".repeat(200)}~sha256:${createHash("sha256").update("i".repeat(180_000)).digest("hex").slice(0, 32)}`);
  // Cut to fit, not emptied: the three-byte response keeps about LINE_MAX_BYTES / 3 characters.
  assert.ok(h[1].response_text.length > LINE_MAX_BYTES / 3 - 200, `${h[1].response_text.length} characters kept`);
  recordPrompt(PLUGIN, { session_id: SID, turn_id: "t".repeat(180_000), prompt: "\u0001".repeat(30_000) }, { env, maxBytes: 1 << 30 });
  assert.ok(lastLineBytes(env) <= LINE_MAX_BYTES, `prompt: ${lastLineBytes(env)} bytes`);
  assert.equal(promptHistory(PLUGIN, SID, { env })[0].turn_id, `${"t".repeat(200)}~sha256:${createHash("sha256").update("t".repeat(180_000)).digest("hex").slice(0, 32)}`);
});

test("tool log (R20 bound): 16 writers that all decided under the cap overshoot it by at most 16 x LINE_MAX_BYTES, with maximal records", async () => {
  const { root, env } = stateEnv();
  const cap = seed(env, ["b00"]) * 4;
  const barrier = join(root, "barrier");
  mkdirSync(barrier);
  const names = Array.from({ length: 16 }, (_, i) => `w${String(i + 1).padStart(2, "0")}`);
  const big = { tool_response: "€".repeat(30_000) };
  const runs = names.map((n) => writer(env, call(n, big), cap, barrier, n, "append"));
  await until(() => names.every((n) => existsSync(join(barrier, `${n}.seen`))));
  for (const n of names) writeFileSync(join(barrier, `${n}.go`), "");
  for (const r of await Promise.all(runs)) assert.deepEqual(r, { code: 0, err: "" });
  const current = statSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`)).size;
  assert.ok(current > cap + 15 * (LINE_MAX_BYTES / 2), `the burst did not overshoot with large records (current ${current}, cap ${cap}); the control did not run`);
  assert.ok(current <= cap + 16 * LINE_MAX_BYTES, `current ${current} > cap ${cap} + 16 x ${LINE_MAX_BYTES}`);
  recordToolCall(PLUGIN, call("b17"), { env, maxBytes: cap });
  const dir = toolLogDir(PLUGIN, env);
  const rotated = readdirSync(dir).filter((f) => f !== `${SID}.jsonl`).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  assert.ok(rotated <= cap + (cap + 16 * LINE_MAX_BYTES), `rotated ${rotated}`);
  assert.equal(toolHistory(PLUGIN, SID, { env }).length, 18);
});

test("tool log (permissions, manager's ruling): under umask 022 the log folder is 0700 and every log file 0600, rotated segments included", () => {
  const { env } = stateEnv();
  const old = process.umask(0o022);
  try {
    recordPrompt(PLUGIN, { session_id: SID, turn_id: "turn-1", prompt: "synthetic prompt" }, { env });
    recordToolCall(PLUGIN, call("m1"), { env, maxBytes: 1 });
    recordToolCall(PLUGIN, call("m2"), { env, maxBytes: 1 });
  } finally {
    process.umask(old);
  }
  const dir = toolLogDir(PLUGIN, env);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const files = readdirSync(dir);
  assert.ok(files.length >= 2, `${files}`);
  for (const f of files) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
});

test("codexOutput (R19): PermissionRequest's nested decision keeps only its schema's fields; opaque updatedInput is left alone", () => {
  const out = codexOutput("PermissionRequest", { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", extraField: 1, updatedInput: { anything: { nested: true } } } } });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedInput: { anything: { nested: true } } } } });
  assert.equal(codexOutput("PermissionRequest", { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "ask" } } }), null);
  assert.equal(codexOutput("PermissionRequest", { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: "allow" } }), null);
});

// ---- review round 3 (manager's single further cycle) ----

test("tool log (R16 follow-up): a write paused after opening, while another process appends four calls across two rotations that prune its file, still survives", () => {
  const { env } = stateEnv();
  const cap = 2 * seed(env, ["01"]);
  let ran = false;
  recordToolCall(PLUGIN, call("06"), {
    env,
    maxBytes: cap,
    beforeWrite: () => {
      for (const id of ["02", "03", "04", "05"]) {
        const r = spawnSync(process.execPath, [WRITER, PLUGIN, JSON.stringify(call(id)), String(cap)], { env, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
      }
      ran = true;
    },
  });
  assert.ok(ran);
  const ids = toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id);
  assert.deepEqual(ids.slice(-4), ["03", "04", "05", "06"], `got ${ids}`);
});

test("tool log (R20 follow-up): two ids sharing their first 256 characters, plus a retry of the first, are two history entries", () => {
  const { env } = stateEnv();
  const stem = "k".repeat(256);
  for (const id of [`${stem}A`, `${stem}B`, `${stem}A`]) recordToolCall(PLUGIN, call(id), { env });
  const raw = readFileSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`), "utf8").trim().split("\n");
  assert.equal(raw.length, 3);
  const h = toolHistory(PLUGIN, SID, { env });
  assert.equal(h.length, 2);
  assert.notEqual(h[0].tool_use_id, h[1].tool_use_id);
  for (const c of h) assert.ok(c.tool_use_id.length <= 256 && c.truncated);
});

test("tool log (R16, Jo's decision): a late write into a rotated segment does not make it newest; with a two-record cap, 06 paused after open, 02-04 appended, then 07, keeps 03,04,06,07", () => {
  const { env } = stateEnv();
  const cap = 2 * seed(env, ["01"]);
  let ran = false;
  recordToolCall(PLUGIN, call("06"), {
    env,
    maxBytes: cap,
    beforeWrite: () => {
      for (const id of ["02", "03", "04"]) {
        const r = spawnSync(process.execPath, [WRITER, PLUGIN, JSON.stringify(call(id)), String(cap)], { env, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
      }
      ran = true;
    },
  });
  assert.ok(ran);
  recordToolCall(PLUGIN, call("07"), { env, maxBytes: cap });
  const ids = toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id);
  for (const id of ["03", "04", "06", "07"]) assert.ok(ids.includes(id), `${id} lost: got ${ids}`);
});

// Known limit (Jo's decision, 2026-12-11): segments are ordered by their first line's millisecond
// `ts`, then by name. Two segments whose first lines share a millisecond can sort in rotation order
// rather than write order, and pruning then drops a recent call. Kept here, skipped, so it stays
// visible; Code Reviewer's reproduction (jo-rotation-tied.mjs writer).
const TIE_LIMIT = "KNOWN LIMIT, accepted by Jo: two segments starting in the same millisecond can drop one recent call";
test(`tool log (${TIE_LIMIT}): 06 paused before its rename while 05 rotates and writes in the same millisecond keeps all six`, { skip: TIE_LIMIT }, () => {
  const { env } = stateEnv();
  for (const id of ["01", "02", "03", "04"]) recordToolCall(PLUGIN, call(id), { env, now: 0, maxBytes: 1 << 30 });
  const cap = statSync(join(toolLogDir(PLUGIN, env), `${SID}.jsonl`)).size;
  recordToolCall(PLUGIN, call("06"), { env, now: 0, maxBytes: cap, beforeRotate: () => recordToolCall(PLUGIN, call("05"), { env, now: 0, maxBytes: cap }) });
  assert.deepEqual([...toolHistory(PLUGIN, SID, { env }).map((c) => c.tool_use_id)].sort(), ["01", "02", "03", "04", "05", "06"]);
});

// ---- part 4: answers Codex applies (plan U5 "Must stay true") ----

test("codexAnswer: a Stop or SubagentStop block becomes exit 2 with the reason on stderr, as Codex continues the turn only for that (stop-exit2 vs stop-block captures)", () => {
  assert.deepEqual(codexAnswer("Stop", { decision: "block", reason: "R", systemMessage: "m" }), { stdout: "", stderr: "R", code: 2 });
  assert.deepEqual(codexAnswer("SubagentStop", { decision: "block", reason: "R" }), { stdout: "", stderr: "R", code: 2 });
  // Stop has no hookSpecificOutput on Codex; a continuation carried there (brb keep-working) is the same exit 2.
  assert.deepEqual(codexAnswer("Stop", { hookSpecificOutput: { hookEventName: "Stop", additionalContext: "keep going" } }), { stdout: "", stderr: "keep going", code: 2 });
  assert.equal(rec("stop-exit2/007-Stop-claude-root.json").responded.exitCode, 2);
});

test("codexAnswer: a Stop warning stays JSON on stdout, exit 0; nothing to say is empty stdout", () => {
  assert.deepEqual(codexAnswer("Stop", { systemMessage: "m" }), { stdout: JSON.stringify({ systemMessage: "m" }), stderr: "", code: 0 });
  for (const out of [null, undefined, {}, "", { continue: true }]) assert.deepEqual(codexAnswer("Stop", out), { stdout: "", stderr: "", code: 0 }, JSON.stringify(out));
});

test("codexAnswer: a UserPromptSubmit block stays JSON (Codex applies it, ups-block capture), with fields Codex rejects removed", () => {
  const out = { decision: "block", reason: "r", systemMessage: "s", hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } };
  assert.deepEqual(JSON.parse(codexAnswer("UserPromptSubmit", out).stdout), { decision: "block", reason: "r", systemMessage: "s" });
  assert.equal(codexAnswer("UserPromptSubmit", out).code, 0);
  assert.equal(rec("ups-block/004-UserPromptSubmit-claude-root.json").responded.stdout.decision, "block");
});

test("codexAnswer: injector answers Codex applies pass through unchanged", () => {
  for (const [event, out] of [
    ["SessionStart", { systemMessage: "s", hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } }],
    ["UserPromptSubmit", { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "c" } }],
    ["PreCompact", { systemMessage: "s" }],
  ]) assert.deepEqual(JSON.parse(codexAnswer(event, out).stdout), out, event);
});

const ANSWER_HOOK = join(HERE, "harness", "codex-answer-hook.mjs");
function runAnswer(event, answer, env) {
  return spawnSync(process.execPath, [ANSWER_HOOK, event], { input: JSON.stringify({ hook_event_name: event, answer }), env, encoding: "utf8", timeout: 20_000 });
}

test("codexRunOptions: under Codex a runHook Stop block exits 2 with the reason on stderr; under Claude Code the same answer is JSON on stdout, exit 0", () => {
  const { env } = stateEnv();
  const block = { decision: "block", reason: "finish the report" };
  const codex = runAnswer("Stop", block, codexEnv(env));
  assert.deepEqual([codex.status, codex.stdout, codex.stderr], [2, "", "finish the report"]);
  const claude = runAnswer("Stop", block, { ...env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.deepEqual([claude.status, JSON.parse(claude.stdout), claude.stderr], [0, block, ""]);
  const warn = runAnswer("Stop", { systemMessage: "w" }, codexEnv(env));
  assert.deepEqual([warn.status, JSON.parse(warn.stdout)], [0, { systemMessage: "w" }]);
});

test("toolHistory: each call carries its record time (ts), which ctx-watch's Codex entries are stamped with (plan U5)", () => {
  const { env } = stateEnv();
  recordToolCall(PLUGIN, call("timed"), { env, now: Date.parse("2026-12-11T10:00:00.000Z") });
  assert.equal(toolHistory(PLUGIN, SID, { env })[0].ts, "2026-12-11T10:00:00.000Z");
});

test("tool log (R25): a write that fails leaves an .incomplete marker, which toolLogIncomplete reports; a clean log reports none", async () => {
  const { toolLogIncomplete } = await import("../lib/harness.mjs");
  const { env } = stateEnv();
  recordToolCall(PLUGIN, call("ok1"), { env });
  assert.equal(toolLogIncomplete(PLUGIN, SID, env), false);
  const log = join(toolLogDir(PLUGIN, env), `${SID}.jsonl`);
  chmodSync(log, 0o400);
  try {
    assert.throws(() => recordToolCall(PLUGIN, call("lost"), { env }));
  } finally {
    chmodSync(log, 0o600);
  }
  assert.equal(toolLogIncomplete(PLUGIN, SID, env), true);
  assert.equal(toolLogIncomplete(PLUGIN, "../x", env), false);
});
