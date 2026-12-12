#!/usr/bin/env node
// capture.mjs — record what Codex 0.175.0 sends and accepts, for the Codex parity plan (unit U1).
// A one-off run by hand through the handed-over runner (codex-capture-run.zsh), never by
// `node --test`: it exits at once when NODE_TEST_CONTEXT is set.
//
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node capture.mjs smoke
//       installs the probe into the throwaway home, runs one short session, prints its thread id
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node capture.mjs run --out <fixtures dir>
//       runs the capture sessions and writes the redacted fixtures and coverage.md to <out>, which
//       must be ../fixtures/codex-0.175.0-run2 and must not exist or be empty (nothing is overwritten).
//   CODEX_HOME=<throwaway home> node capture.mjs finalize [--log <file>]...
//       the cleanup: overwrites every copy of the login's values inside the throwaway home (never
//       outside it), runs `codex logout`, overwrites a leftover auth.json only when it really is
//       <home>/auth.json, checks the home and the log files, and prints the values' SHA-256 digests
//   CAPTURE_SECRET_DIGESTS=<digests> node capture.mjs logscan <file>...
//       after the home is gone: exits 1 naming any file that holds a login value
//       Exit 0: every item captured. Exit 3: some item was not (coverage.md names it). Exit 1: a
//       setup failure. Exit 2: refused (CODEX_HOME missing, or it is REAL_CODEX_HOME or inside it).
//
// What it installs into the throwaway home, and only there:
//   - a local marketplace `codex-probe` with one plugin, `probe`. Its .codex-plugin/plugin.json
//     points hooks at hooks/probe.codex.json; its hooks/hooks.json is a decoy whose handlers carry
//     the tag `decoy-default`, so a decoy record means the override did not hold. Every one of the
//     14 events is registered; tool events have one handler per matcher (Bash, Edit, Write, Agent,
//     apply_patch, spawn_agent, mcp__.*, *), tagged with the matcher, and SessionStart also has
//     handlers naming the root as ${PLUGIN_ROOT} and by absolute path, so each form's expansion
//     shows as a record or its absence. A skill (probe-skill) and an agent role (probe-role).
//   - an MCP server `probe` (mcp-echo.mjs), which saves every request Codex sends it.
// Sessions run with `codex exec --dangerously-bypass-hook-trust`, so only this invocation runs
// the untrusted probe hooks and no trust is written. Each session's stderr carries Codex's own
// `hook: <Event> <Status>` lines, the record of whether a hook output was applied or failed.

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze, renderCoverage } from "./analyze.mjs";
import { containsDigest, digestsOf, filesContaining, guardedOverwrite, keepExecLines, makeRedactor, scrubSecrets, secretLeaves } from "./redact.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// The one place fixtures may be written: this folder's sibling, named for the Codex version.
const FIXTURES = resolve(HERE, "..", "fixtures", "codex-0.175.0-run2");
const CODEX = process.env.CAPTURE_CODEX_BIN || "codex";
const WANT_VERSION = "codex-cli 0.175.0";
const SESSION_TIMEOUT_MS = 8 * 60_000;
const COMPACT_LIMIT = 6000;

function die(code, msg) {
  console.error(`capture: ${msg}`);
  process.exit(code);
}

// --- Log scan --------------------------------------------------------------------------------
// `logscan <file>...` with CAPTURE_SECRET_DIGESTS (from finalize) runs after the throwaway home is
// gone, so it comes before the guard. Exit 1 names each file that holds a login value.
if (process.argv[2] === "logscan") {
  let digests = [];
  try { digests = JSON.parse(process.env.CAPTURE_SECRET_DIGESTS || "[]"); } catch { die(1, "logscan: CAPTURE_SECRET_DIGESTS is not JSON"); }
  // Nothing to compare against proves nothing: a scan with no login values fails.
  if (!Array.isArray(digests) || digests.length === 0) die(1, "logscan: no login values to compare against, so the files beside the script were not checked");
  const hits = process.argv.slice(3).filter((f) => existsSync(f) && containsDigest(readFileSync(f), digests));
  if (hits.length) die(1, `logscan: a login value is in ${hits.join(", ")}`);
  console.log(`logscan: ${process.argv.length - 3} file(s) checked against ${digests.length} login value(s); none found`);
  process.exit(0);
}

// --- Guard -----------------------------------------------------------------------------------
const real = resolve(process.env.REAL_CODEX_HOME || join(homedir(), ".codex"));
if (!process.env.CODEX_HOME) die(2, "CODEX_HOME is not set; run this through codex-capture-run.zsh");
if (!existsSync(process.env.CODEX_HOME)) die(2, `CODEX_HOME ${process.env.CODEX_HOME} does not exist`);
const home = realpathSync(process.env.CODEX_HOME);
const realResolved = existsSync(real) ? realpathSync(real) : real;
if (home === realResolved || home.startsWith(`${realResolved}/`)) die(2, `CODEX_HOME ${home} is ${realResolved} or inside it; refusing`);
const version = spawnSync(CODEX, ["--version"], { encoding: "utf8" }).stdout?.trim();
if (version !== WANT_VERSION) die(1, `codex --version is "${version}", not "${WANT_VERSION}"`);

// Everything the capture writes lives inside the throwaway home, so cleanup never needs to write
// anywhere else.
const root = join(home, "capture-work");
const market = join(root, "market");
const plugin = join(market, "probe");
const raw = join(root, "raw");
const repo = join(root, "repo");
const responsesFile = join(root, "responses.json");
const env = { ...process.env, CODEX_HOME: home };

// --- Setup -----------------------------------------------------------------------------------
const EVENTS = ["PreModelRequest", "PostModelRequest", "PreToolUse", "PermissionRequest", "PostToolUse", "PreCompact", "PostCompact", "SessionStart", "SessionEnd", "UserPromptSubmit", "SubagentStart", "SubagentStop", "Stop", "Interrupt"];
const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse", "PermissionRequest"]);
const MATCHERS = ["Bash", "Edit", "Write", "Agent", "apply_patch", "spawn_agent", "mcp__.*", "*"];
// The tag is single-quoted: a hook command runs in a shell, and zsh stops on an unmatched glob
// (`m=*`, `m=mcp__.*`), so an unquoted tag killed those handlers before they could record.
const rec = (tag, rootForm = "${CLAUDE_PLUGIN_ROOT}") => ({ type: "command", command: `node "${rootForm}/hooks/record.mjs" '${tag}'`, timeout: 20 });

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { env, encoding: "utf8", ...opts });
  if (r.status !== 0 && !opts.allowFail) die(1, `${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr || r.stdout}`);
  return r;
}

function setup() {
  if (existsSync(join(root, "setup.done"))) return;
  for (const d of [join(market, ".claude-plugin"), join(plugin, ".codex-plugin"), join(plugin, "hooks"), join(plugin, "skills", "probe-skill"), raw, repo, join(home, "agents")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "codex-probe", owner: { name: "probe" }, plugins: [{ name: "probe", source: "./probe", description: "Codex capture probe" }] }, null, 2));
  writeFileSync(join(plugin, ".codex-plugin", "plugin.json"), JSON.stringify({ name: "probe", version: "0.0.1", description: "Codex capture probe", hooks: "./hooks/probe.codex.json" }, null, 2));
  copyFileSync(join(HERE, "record.mjs"), join(plugin, "hooks", "record.mjs"));
  writeFileSync(join(plugin, "probe.json"), JSON.stringify({ out: raw, responsesFile }, null, 2));
  const hooks = {};
  for (const e of EVENTS) {
    hooks[e] = TOOL_EVENTS.has(e) ? MATCHERS.map((m) => ({ matcher: m, hooks: [rec(`m=${m}`)] })) : [{ hooks: [rec("claude-root")] }];
  }
  hooks.SessionStart[0].hooks.push(rec("plugin-root", "${PLUGIN_ROOT}"), rec("absolute", join(plugin)));
  writeFileSync(join(plugin, "hooks", "probe.codex.json"), JSON.stringify({ description: "Codex capture probe", hooks }, null, 2));
  writeFileSync(join(plugin, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [rec("decoy-default")] }], Stop: [{ hooks: [rec("decoy-default")] }] } }, null, 2));
  writeFileSync(join(plugin, "skills", "probe-skill", "SKILL.md"), "---\nname: probe-skill\ndescription: Codex capture probe skill. Never use it.\n---\n\nNever use this skill.\n");
  writeFileSync(join(home, "agents", "probe-role.toml"), 'name = "probe-role"\ndescription = "Codex capture probe role. Use it only when asked to spawn the probe subagent."\ndeveloper_instructions = "You are the probe subagent. Reply with exactly: probe-sub-done"\n');
  writeFileSync(responsesFile, "{}");
  run("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "README.md"), "probe repo\n");
  run("git", ["-C", repo, "add", "."]);
  run("git", ["-C", repo, "-c", "user.email=probe@example.com", "-c", "user.name=probe", "commit", "-qm", "init"]);
  run(CODEX, ["plugin", "marketplace", "add", market]);
  run(CODEX, ["plugin", "add", "probe@codex-probe"]);
  run(CODEX, ["mcp", "add", "probe", "--", process.execPath, join(HERE, "mcp-echo.mjs"), raw]);
  // ctx, as Claude Code runs it (~/.claude.json, read only), in this throwaway home only. A failure
  // is kept in its own words and becomes the transcript item's "missing" reason.
  let ctxError = null;
  let argv = ["ctx", "mcp", "serve"];
  try {
    const s = JSON.parse(readFileSync(join(homedir(), ".claude.json"), "utf8")).mcpServers?.ctx;
    if (s?.command) argv = [s.command, ...(s.args ?? [])];
  } catch { /* the default above */ }
  const found = spawnSync("/bin/sh", ["-c", 'command -v "$1"', "sh", argv[0]], { encoding: "utf8" });
  if (found.status !== 0) ctxError = `${argv[0]}: not found on PATH`;
  else {
    const r = run(CODEX, ["mcp", "add", "ctx", "--", ...argv], { allowFail: true });
    if (r.status !== 0) ctxError = `codex mcp add ctx exited ${r.status}: ${(r.stderr || r.stdout).trim()}`;
  }
  writeFileSync(join(root, "ctx-setup.json"), JSON.stringify({ argv, error: ctxError }));
  writeFileSync(join(root, "setup.done"), "");
}

// --- Sessions --------------------------------------------------------------------------------
const sessions = [];

/** One `codex exec` turn. Returns { name, thread, code, stdout, stderr, hookLines, last }. */
function exec(name, prompt, { resume = null, config = [] } = {}) {
  writeFileSync(join(raw, "current-session"), name);
  const last = join(raw, `${name}.last.txt`);
  // Exec-level flags go before `resume`: the resume subcommand does not take -s, -C or -o.
  const args = ["exec", "--dangerously-bypass-hook-trust", "--skip-git-repo-check", "-s", "workspace-write", "-C", repo, "-o", last, ...config.flatMap((c) => ["-c", c]), ...(resume ? ["resume", resume] : []), prompt];
  console.error(`capture: session ${name}${resume ? ` (resume ${resume})` : ""}`);
  const r = spawnSync(CODEX, args, { env, encoding: "utf8", timeout: SESSION_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"], killSignal: "SIGKILL" });
  writeFileSync(join(raw, `${name}.stdout.txt`), r.stdout ?? "");
  writeFileSync(join(raw, `${name}.stderr.txt`), r.stderr ?? "");
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const thread = /session id:\s*([0-9a-f-]{20,})/i.exec(out)?.[1] ?? threadFromRecords(name);
  const s = { name, prompt, thread, code: r.status, timedOut: r.error?.code === "ETIMEDOUT", hookLines: out.split("\n").filter((l) => /^hook: /.test(l.trim())).map((l) => l.trim()), last: existsSync(last) ? readFileSync(last, "utf8") : "" };
  sessions.push(s);
  writeFileSync(join(raw, "current-session"), "");
  return s;
}

function records() {
  const dir = join(raw, "records");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ file: f, ...JSON.parse(readFileSync(join(dir, f), "utf8")) }));
}
function threadFromRecords(name) {
  return records().find((r) => r.session === name && r.payload?.session_id)?.payload.session_id ?? null;
}
const setResponses = (obj) => writeFileSync(responsesFile, JSON.stringify(obj, null, 2));
const hso = (event, fields) => ({ hookSpecificOutput: { hookEventName: event, ...fields } });

function smoke() {
  setup();
  const s = exec("smoke", "Reply with exactly: ready");
  if (!s.thread) die(1, `the smoke session gave no thread id (exit ${s.code}); see ${join(raw, "smoke.stderr.txt")}`);
  console.log(s.thread);
}

function captureAll() {
  setup();
  // 1. Tools and lifecycle: shell, failing shell, a two-file apply_patch, an MCP call.
  setResponses({});
  const main = exec("main", [
    "This is a capture of tool calls. Do these steps in order, one tool call each, and do not skip any:",
    "1. Run the shell command: echo probe-shell-ok",
    "2. Run the shell command: ls /nonexistent-probe-path   (it fails; that is expected, carry on)",
    "3. Use apply_patch once, in a single patch, to add two new files: probe-a.txt containing the line a, and probe-b.txt containing the line b.",
    "4. Call the probe_echo tool of the probe MCP server with text probe-mcp.",
    "5. Call the status tool of the ctx MCP server (it only reads).",
    "6. Reply with exactly: probe-main-done",
  ].join("\n"));
  // 2. Resume, a subagent, and SubagentStop exit 2 once.
  setResponses({ SubagentStop: { id: "substop-exit2", once: true, exitCode: 2, stderr: "probe: before stopping, reply with exactly probe-substop-continued" } });
  if (main.thread) exec("resume-subagent", "Spawn one subagent with the spawn_agent tool, using the probe-role agent type if it exists, and give it the task: reply with exactly probe-sub-done. Wait for it to finish, then reply with exactly: probe-resume-done", { resume: main.thread });
  // 3. Compaction: a low auto-compact limit, a long tool output, then a second turn.
  setResponses({ PreCompact: { id: "precompact-sysmsg", once: true, stdout: { systemMessage: "probe-precompact-systemMessage" } } });
  const compact = exec("compact", "Run the shell command: seq 1 4000\nThen reply with exactly: probe-compact-1", { config: [`model_auto_compact_token_limit=${COMPACT_LIMIT}`] });
  if (compact.thread) exec("compact-2", "Run the shell command: seq 4001 8000\nThen reply with exactly: probe-compact-2", { resume: compact.thread, config: [`model_auto_compact_token_limit=${COMPACT_LIMIT}`] });
  // 4. Output handling: each shape the plugins emit today, applied or not.
  setResponses({
    SessionStart: { id: "ss-ctx", match: '"startup"', stdout: { systemMessage: "probe-ss-systemMessage", ...hso("SessionStart", { additionalContext: "PROBE-SS-4471" }) } },
    UserPromptSubmit: { id: "ups-ctx", stdout: { systemMessage: "probe-ups-systemMessage", ...hso("UserPromptSubmit", { additionalContext: "PROBE-UPS-5183" }) } },
    "PreToolUse:m=Bash": [
      { id: "pre-deny", match: "probe-deny-me", stdout: hso("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: "PROBE-DENY-REASON" }) },
      { id: "pre-unknown-field", match: "probe-unknown-field", stdout: { probeUnknownField: true, ...hso("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: "PROBE-UNKNOWN-DENY" }) } },
    ],
    "PostToolUse:m=Bash": { id: "post-ctx", match: "probe-allowed", stdout: { systemMessage: "probe-post-systemMessage", ...hso("PostToolUse", { additionalContext: "PROBE-POST-6620" }) } },
  });
  exec("outputs", [
    "Do these steps in order:",
    "1. Run the shell command: echo probe-deny-me",
    "2. Run the shell command: echo probe-unknown-field",
    "3. Run the shell command: echo probe-allowed",
    "4. Reply with every token beginning PROBE- that appears anywhere in your context or in any tool result or message so far, one per line, then the line probe-outputs-done.",
  ].join("\n"));
  // 5. A Stop block in a session of its own, so its continuation cannot mask the output tokens
  //    above. Its reason asks for the sentinel and any token the block's additionalContext added.
  setResponses({ Stop: { id: "stop-block", once: true, stdout: { decision: "block", reason: "Before you finish, reply with the line PROBE-STOP-CONTINUED, then every other token beginning PROBE- in your context, one per line.", ...hso("Stop", { additionalContext: "PROBE-STOP-CTX" }) } } });
  exec("stop-block", "Reply with exactly: probe-stop-block-first");
  // 6. A UserPromptSubmit block, and a Stop that exits 2.
  setResponses({
    UserPromptSubmit: { id: "ups-block", match: "probe-ups-block", stdout: { decision: "block", reason: "probe: prompt blocked" } },
    Stop: { id: "stop-exit2", once: true, exitCode: 2, stderr: "Before you finish, reply with exactly PROBE-STOP-EXIT2" },
  });
  exec("ups-block", "probe-ups-block: reply with exactly: probe-should-not-run");
  exec("stop-exit2", "Reply with exactly: probe-stop-exit2-first");
  setResponses({});
  // 7. Skills and roles the model is shown (the scriptable form of /skills and /agents).
  const pi = run(CODEX, ["debug", "prompt-input", "probe"], { cwd: repo, allowFail: true });
  writeFileSync(join(raw, "prompt-input.json"), pi.stdout ?? "");
  writeFileSync(join(raw, "sessions.json"), JSON.stringify(sessions, null, 2));
}

// --- Fixtures ------------------------------------------------------------------------------
/** The throwaway login's own values (every string leaf of auth.json), read only in memory. */
function loginSecrets() {
  try { return secretLeaves(JSON.parse(readFileSync(join(home, "auth.json"), "utf8"))); } catch { return []; }
}

/** Writes the redacted fixtures to `stage`, analyses them, and returns the coverage items. */
function writeFixtures(stage) {
  let secrets = [];
  try { secrets = loginSecrets(); } catch (e) { console.log(`finalize: FAILED: could not read the login's values (${e.code ?? e.message})`); }
  const r = makeRedactor({ secrets, paths: [[root, "<capture>"], [home, "<codex-home>"], [dirname(home), "<capture-root>"], [homedir(), "/Users/example"]] });
  const files = {};
  // Every file the capture writes goes through the redactor once more, whatever produced it.
  const w = (rel, raw) => { const text = r.text(raw); files[rel] = text; mkdirSync(dirname(join(stage, rel)), { recursive: true }); writeFileSync(join(stage, rel), text); };
  const rs = records();
  const names = new Map();
  const counts = {};
  for (const rec of rs) {
    const sname = rec.session ?? "unattributed";
    const n = String((counts[sname] = (counts[sname] ?? 0) + 1)).padStart(3, "0");
    names.set(rec.file, `records/${sname}/${n}-${rec.event}-${rec.tag.replace(/[^A-Za-z0-9_.=-]/g, "_")}.json`);
  }
  const transcriptOf = (rec) => (rec.transcript?.copied && existsSync(rec.transcript.copied) ? readFileSync(rec.transcript.copied, "utf8") : null);
  for (const rec of rs) {
    const { file, stdin, transcript, ...body } = rec; // the parsed payload is kept; the raw stdin repeats it
    w(names.get(file), r.json(JSON.stringify({ ...body, transcript: transcript ? { path: transcript.path, exists: transcript.exists } : null })));
    const t = transcriptOf(rec);
    if (t !== null && (rec.event === "Stop" || rec.event === "SessionEnd")) w(names.get(file).replace(/\.json$/, ".transcript.jsonl"), r.json(t));
  }
  const mcpDir = join(raw, "mcp");
  const mcpCalls = [];
  if (existsSync(mcpDir)) {
    for (const f of readdirSync(mcpDir).sort()) {
      const text = readFileSync(join(mcpDir, f), "utf8");
      w(`mcp/${f}`, r.json(text));
      if (f.includes("tools_call")) mcpCalls.push({ file: `mcp/${f}`, msg: JSON.parse(text) });
    }
  }
  for (const s of sessions) {
    for (const ext of ["stdout.txt", "stderr.txt"]) if (existsSync(join(raw, `${s.name}.${ext}`))) w(`exec/${s.name}.${ext}`, r.text(keepExecLines(readFileSync(join(raw, `${s.name}.${ext}`), "utf8"))));
    w(`exec/${s.name}.last.txt`, r.text(s.last ?? ""));
  }
  w("sessions.json", r.json(JSON.stringify(sessions.map(({ last, ...s }) => s))));
  const piText = existsSync(join(raw, "prompt-input.json")) ? readFileSync(join(raw, "prompt-input.json"), "utf8") : "";
  // Redacted before it is cut to length, so no path or token is split past recognition.
  const lines = piText.split("\n").filter((l) => /probe-skill|probe-role/.test(l)).map((l) => r.text(l.trim()).slice(0, 400));
  w("prompt-input.extract.json", JSON.stringify({ note: "lines of `codex debug prompt-input probe` naming the probe skill or role; the full input is not kept", lines }, null, 2));

  let ctxSetupError = "ctx setup did not run";
  try { ctxSetupError = JSON.parse(readFileSync(join(root, "ctx-setup.json"), "utf8")).error; } catch { /* stays as above */ }
  const items = analyze({ records: rs, sessions, mcpCalls, transcriptOf, promptInput: piText, fixture: (f) => names.get(f) ?? f, ctxSetupError });
  w("coverage.md", renderCoverage(items, { version, redact: r.text }));

  // Leak checks: the login's own values and the home path must appear in no fixture.
  const leaked = filesContaining(files, [...secrets, homedir()]);
  if (leaked.length) die(1, `a fixture still holds the login's values or the home path: ${leaked.join(", ")}; nothing was published`);
  return { items, redact: r.text };
}

// --- Main ------------------------------------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "smoke") smoke();
else if (cmd === "finalize") {
  // The one cleanup step: every write stays inside the throwaway home, the login's values never
  // leave memory (only their SHA-256 digests are printed, for logscan), and it ends by checking the
  // home and the given log files. Exit 1 on anything left behind.
  const logs = rest.filter((_, i) => rest[i - 1] === "--log");
  const authPath = join(home, "auth.json");
  const secrets = loginSecrets();
  // The digests first, before anything that can throw, so the runner's log scan always has them
  // (a cleanup that stopped part-way left the scan comparing against nothing).
  console.log(`digests: ${JSON.stringify(digestsOf(secrets))}`);
  const r = makeRedactor({ secrets });
  let failed = false;
  // Every write below goes through guardedOverwrite (redact.mjs): a file that cannot be written is
  // named, the cleanup carries on, and the run fails at the end (R26, manager's ruling).
  const failures = [];
  let changed = [];
  try {
    changed = secrets.length ? scrubSecrets(home, secrets, [authPath], { failures }) : [];
  } catch (e) {
    failures.push(`the login-value scrub (${e.code ?? e.message})`);
  }
  console.log(`finalize: overwrote the login's values in ${changed.length} file(s) inside the throwaway home`);
  // Logout is its own step: nothing before it can skip it, and its failure is reported.
  try {
    const lo = spawnSync(CODEX, ["logout"], { env, encoding: "utf8" });
    console.log(`finalize: codex logout exited ${lo.status}${(lo.stdout + lo.stderr).trim() ? `: ${r.text((lo.stdout + lo.stderr).trim())}` : ""}`);
    if (lo.status !== 0) failed = true;
  } catch (e) {
    failed = true;
    console.log(`finalize: FAILED: codex logout could not run (${e.code ?? e.message})`);
  }
  // A credential Codex keeps somewhere other than auth.json would not be in `secrets`, so every
  // file that can hold session data is overwritten whole: sessions/, every sqlite file, the
  // capture's copies of session transcripts, and everything live-part4.mjs's sessions wrote under
  // live-work/ (plugin tool logs, prompts and state under its throwaway HOME and XDG folders, R21;
  // only the copied plugin sources in live-work/market/ are kept). Only regular files whose real
  // path is inside the home; links are not followed. The fixtures were published before this runs.
  // A file that cannot be overwritten (a read-only git object) is made writable first; one that
  // still cannot be is named and skipped, the wipe goes on, and the run fails at the end.
  const wiped = [];
  const unwiped = failures;
  const wipe = (d) => {
    let names;
    try { names = readdirSync(d); } catch (e) { unwiped.push(`${d.slice(home.length + 1) || "."}/ (${e.code ?? e.message})`); return; }
    for (const n of names) {
      const p = join(d, n);
      const ls = lstatSync(p);
      if (ls.isDirectory()) wipe(p);
      else if (ls.isFile() && realpathSync(p).startsWith(`${home}/`)) {
        const rel = p.slice(home.length + 1);
        const live = rel.startsWith("live-work/") && !rel.startsWith("live-work/market/");
        if (rel.startsWith("sessions/") || /\.sqlite(-wal|-shm|-journal)?$/.test(n) || (rel.startsWith("capture-work/raw/records/") && n.endsWith(".transcript")) || live) {
          if (guardedOverwrite(p, rel, (b) => b.fill(0x58), unwiped)) wiped.push(rel);
        }
      }
    }
  };
  wipe(home);
  console.log(`finalize: overwrote ${wiped.length} session, sqlite and transcript file(s) whole inside the throwaway home`);
  if (unwiped.length) {
    failed = true;
    for (const u of unwiped) console.log(`finalize: FAILED: could not overwrite ${u}; it is still in the throwaway home`);
  }
  let st = null;
  try { st = lstatSync(authPath); } catch { /* gone */ }
  if (st) {
    failed = true;
    // Overwrite only a regular file that really is <home>/auth.json; anything else is refused.
    if (!st.isFile() || realpathSync(authPath) !== authPath) console.log(`finalize: REFUSED to overwrite ${authPath}: it is not a regular file inside the throwaway home`);
    else {
      const authFailures = [];
      guardedOverwrite(authPath, "auth.json", (b) => b.fill(0x58), authFailures);
      let ok = false;
      try { ok = !authFailures.length && readFileSync(authPath).every((x) => x === 0x58); } catch { ok = false; }
      console.log(ok ? `finalize: logout left ${authPath}; its contents are now all X` : `finalize: FAILED to overwrite ${authPath}`);
    }
  }
  const unreadable = [];
  const left = secrets.length ? scrubSecrets(home, secrets, [], { write: false, failures: unreadable }) : [];
  if (unreadable.length) { failed = true; for (const u of unreadable) console.log(`finalize: FAILED: could not check ${u} for a login value`); }
  const inLogs = logs.filter((f) => existsSync(f) && filesContaining({ [f]: readFileSync(f, "utf8") }, secrets).length);
  if (left.length || inLogs.length) { failed = true; console.log(`finalize: a login value is still in: ${[...left, ...inLogs].join(", ")}`); }
  else console.log(`finalize: no login value remains in the throwaway home${logs.length ? " or the log" : ""}`);
  process.exit(failed ? 1 : 0);
} else if (cmd === "run") {
  const i = rest.indexOf("--out");
  if (i < 0 || !rest[i + 1]) die(1, "usage: capture.mjs run --out <fixtures dir>");
  const out = resolve(rest[i + 1]);
  // Compared through real paths, so a link in the way cannot redirect the copy.
  const realParent = (p) => { try { return realpathSync(dirname(p)); } catch { return null; } };
  const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
  // And the real location must sit inside this worktree, so a linked ancestor cannot send it out.
  const top = spawnSync("git", ["-C", HERE, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const realTop = top.status === 0 ? realpathSync(top.stdout.trim()) : null;
  if (out !== FIXTURES || realParent(out) === null || realParent(out) !== realParent(FIXTURES) || isLink(out) || !realTop || !realParent(out).startsWith(`${realTop}/`)) die(2, `--out must be ${FIXTURES}, reached without links and inside the worktree${realTop ? ` (${realTop})` : ""}; refusing to write anywhere else`);
  const occupied = () => existsSync(out) && readdirSync(out).length > 0;
  if (occupied()) die(2, `${out} already has files; move them away first (nothing is overwritten)`);
  captureAll();
  const stage = join(root, "fixtures-staging");
  if (existsSync(stage)) die(1, `${stage} exists from an earlier run; this capture writes a fresh one`);
  const { items, redact } = writeFixtures(stage);
  if (occupied()) die(2, `${out} gained files during the run; the fixtures stay in ${stage}`);
  // Entry by entry into the (absent or empty) folder; an entry that already exists stops the copy.
  mkdirSync(out, { recursive: true });
  for (const e of readdirSync(stage)) cpSync(join(stage, e), join(out, e), { recursive: true, errorOnExist: true, force: false });
  const width = Math.max(...items.map((x) => x.id.length));
  // The table goes to the runner's log too, so it is redacted like the files.
  for (const x of items) console.log(redact(`${x.status.padEnd(8)} ${x.id.padEnd(width)}  ${x.result}`));
  const missing = items.filter((x) => x.status === "missing");
  console.log(`\n${items.length} items: ${items.length - missing.length} observed, ${missing.length} missing. Fixtures: ${out}`);
  process.exit(missing.length ? 3 : 0);
} else die(1, "usage: capture.mjs smoke | run --out <fixtures dir> | finalize [--log <file>]... | logscan <file>...");
