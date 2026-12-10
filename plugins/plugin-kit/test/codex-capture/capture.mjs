#!/usr/bin/env node
// capture.mjs — record what Codex 0.175.0 sends and accepts, for the Codex parity plan (unit U1).
// A one-off run by hand through the handed-over runner (codex-capture-run.zsh), never by
// `node --test`: it exits at once when NODE_TEST_CONTEXT is set.
//
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node capture.mjs smoke
//       installs the probe into the throwaway home, runs one short session, prints its thread id
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node capture.mjs run --out <fixtures dir>
//       runs the capture sessions and writes the redacted fixtures and coverage.md to <out>.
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
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CODEX = process.env.CAPTURE_CODEX_BIN || "codex";
const WANT_VERSION = "codex-cli 0.175.0";
const SESSION_TIMEOUT_MS = 8 * 60_000;
const COMPACT_LIMIT = 6000;

function die(code, msg) {
  console.error(`capture: ${msg}`);
  process.exit(code);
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

const root = join(dirname(home), "capture-work");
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
const rec = (tag, rootForm = "${CLAUDE_PLUGIN_ROOT}") => ({ type: "command", command: `node "${rootForm}/hooks/record.mjs" ${tag}`, timeout: 20 });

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
  const s = { name, thread, code: r.status, timedOut: r.error?.code === "ETIMEDOUT", hookLines: out.split("\n").filter((l) => /^hook: /.test(l.trim())).map((l) => l.trim()), last: existsSync(last) ? readFileSync(last, "utf8") : "" };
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
    "5. Reply with exactly: probe-main-done",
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
    Stop: { id: "stop-block", once: true, stdout: { decision: "block", reason: "Before you finish, reply with exactly PROBE-STOP-CONTINUED and nothing else.", ...hso("Stop", { additionalContext: "PROBE-STOP-CTX" }) } },
  });
  exec("outputs", [
    "Do these steps in order:",
    "1. Run the shell command: echo probe-deny-me",
    "2. Run the shell command: echo probe-unknown-field",
    "3. Run the shell command: echo probe-allowed",
    "4. Reply with every token beginning PROBE- that appears anywhere in your context or in any tool result or message so far, one per line, then the line probe-outputs-done.",
  ].join("\n"));
  // 5. A UserPromptSubmit block, and a Stop that exits 2.
  setResponses({
    UserPromptSubmit: { id: "ups-block", match: "probe-ups-block", stdout: { decision: "block", reason: "probe: prompt blocked" } },
    Stop: { id: "stop-exit2", once: true, exitCode: 2, stderr: "Before you finish, reply with exactly PROBE-STOP-EXIT2" },
  });
  exec("ups-block", "probe-ups-block: reply with exactly: probe-should-not-run");
  exec("stop-exit2", "Reply with exactly: probe-stop-exit2-first");
  setResponses({});
  // 6. Skills and roles the model is shown (the scriptable form of /skills and /agents).
  const pi = run(CODEX, ["debug", "prompt-input", "probe"], { cwd: repo, allowFail: true });
  writeFileSync(join(raw, "prompt-input.json"), pi.stdout ?? "");
  writeFileSync(join(raw, "sessions.json"), JSON.stringify(sessions, null, 2));
}

// --- Analysis --------------------------------------------------------------------------------
function analyze(out) {
  const rs = records();
  const by = (pred) => rs.filter(pred);
  const sess = (n) => sessions.find((s) => s.name === n) ?? {};
  const has = (n, f) => by((r) => r.session === n && f(r));
  const tool = (r) => r.payload?.tool_name;
  const cmd = (r) => JSON.stringify(r.payload?.tool_input ?? "");
  const items = [];
  const item = (id, what, ok, evidence, absentNote) => items.push({ id, what, status: ok ? "captured" : (absentNote ? "absent" : "missing"), evidence: ok ? evidence : (absentNote ?? evidence) });

  // Lifecycle.
  for (const [src, n] of [["startup", "main"], ["resume", "resume-subagent"], ["compact", "compact|compact-2"]]) {
    const hit = by((r) => r.event === "SessionStart" && r.payload?.source === src && new RegExp(`^(${n})$`).test(r.session));
    item(`lifecycle.SessionStart.${src}`, `SessionStart source ${src}`, hit.length > 0, hit.map((r) => r.file));
  }
  for (const e of ["UserPromptSubmit", "Stop", "SubagentStart", "SubagentStop", "SessionEnd", "PreCompact", "PostCompact"]) {
    const hit = by((r) => r.event === e);
    item(`lifecycle.${e}`, `${e} payload`, hit.length > 0, hit.slice(0, 3).map((r) => r.file), e === "SessionEnd" && !hit.length ? "SessionEnd did not fire in any codex exec session (it is root-only and fires on session end)" : undefined);
  }
  // Tools.
  const pre = (f) => by((r) => r.event === "PreToolUse" && f(r));
  const post = (f) => by((r) => r.event === "PostToolUse" && f(r));
  const shell = (r) => tool(r) === "Bash" && cmd(r).includes("probe-shell-ok");
  const patch = (r) => tool(r) === "apply_patch" && cmd(r).includes("probe-a.txt") && cmd(r).includes("probe-b.txt");
  const spawn = (r) => /spawn_agent|Agent/.test(tool(r) ?? "");
  const mcp = (r) => /probe_echo/.test(tool(r) ?? "");
  for (const [k, f] of [["shell", shell], ["apply_patch-two-files", patch], ["spawn_agent", spawn], ["mcp", mcp]]) {
    item(`tools.PreToolUse.${k}`, `PreToolUse for ${k}`, pre(f).length > 0, pre(f).slice(0, 2).map((r) => r.file));
    item(`tools.PostToolUse.${k}`, `PostToolUse for ${k}`, post(f).length > 0, post(f).slice(0, 2).map((r) => r.file));
  }
  const failing = post((r) => tool(r) === "Bash" && cmd(r).includes("nonexistent-probe-path"));
  item("tools.PostToolUse.failing-shell", "PostToolUse for a shell call that exits nonzero (G2/G3)", failing.length > 0, failing.map((r) => r.file), failing.length ? undefined : (pre((r) => cmd(r).includes("nonexistent-probe-path")).length ? "PreToolUse fired for the failing call but PostToolUse did not" : undefined));
  // Matchers (docs-only claims).
  const tagsFor = (f) => [...new Set(pre(f).map((r) => r.tag))].sort();
  item("claims.Bash-matches-shell", "matcher Bash matches the shell tool", tagsFor(shell).includes("m=Bash"), tagsFor(shell));
  item("claims.apply_patch-matches-Edit-Write", "matchers Edit and Write match apply_patch", tagsFor(patch).includes("m=Edit") && tagsFor(patch).includes("m=Write"), tagsFor(patch));
  item("claims.spawn_agent-matches-Agent", "matcher Agent matches spawn_agent", tagsFor(spawn).includes("m=Agent"), tagsFor(spawn));
  // Plugin env and root forms.
  const ss = by((r) => r.event === "SessionStart");
  const forms = [...new Set(ss.map((r) => r.tag))].sort();
  item("env.CLAUDE_PLUGIN_ROOT-expands", "${CLAUDE_PLUGIN_ROOT} in a command string expands", forms.includes("claude-root"), forms);
  item("env.PLUGIN_ROOT-expands", "${PLUGIN_ROOT} in a command string expands", forms.includes("plugin-root"), forms);
  item("env.vars", "PLUGIN_ROOT and CLAUDE_PLUGIN_ROOT in the hook's environment", ss.some((r) => r.env?.PLUGIN_ROOT && r.env?.CLAUDE_PLUGIN_ROOT), ss[0] ? [ss[0].file] : []);
  item("claims.codex-plugin-hooks-override", ".codex-plugin hooks path replaces hooks/hooks.json (no decoy record)", ss.length > 0 && !rs.some((r) => r.tag === "decoy-default"), rs.filter((r) => r.tag === "decoy-default").map((r) => r.file));
  // Transcript.
  const mainStop = has("main", (r) => r.event === "Stop" && r.transcript?.copied);
  const tr = mainStop.at(-1);
  const trText = tr ? readFileSync(tr.transcript.copied, "utf8") : "";
  item("transcript.exists", "the file at transcript_path exists", rs.some((r) => r.transcript?.exists), rs.filter((r) => r.transcript).slice(0, 1).map((r) => r.transcript.path));
  item("transcript.tool-records", "transcript at Stop after shell + MCP + assistant message holds all three", /probe-shell-ok/.test(trText) && /probe_echo/.test(trText) && /probe-main-done/.test(trText), tr ? [`${tr.file} (transcript copy)`] : []);
  // MCP request context.
  const mcpDir = join(raw, "mcp");
  const calls = existsSync(mcpDir) ? readdirSync(mcpDir).filter((f) => f.includes("tools_call")).map((f) => ({ f, j: JSON.parse(readFileSync(join(mcpDir, f), "utf8")) })) : [];
  const meta = calls[0]?.j.params?._meta;
  item("mcp.request-context", "_meta Codex sends with an MCP tools/call", Boolean(meta), calls.map((c) => c.f));
  const mainIds = new Set(has("main", (r) => r.payload?.session_id).flatMap((r) => [r.payload.session_id, r.payload.turn_id].filter(Boolean)));
  const metaText = JSON.stringify(meta ?? {});
  item("mcp.binds-to-hook-session", "an MCP call's _meta carries the hook payloads' session_id and turn_id", [...mainIds].some((id) => metaText.includes(id)), [...mainIds].filter((id) => metaText.includes(id)));
  // UserPromptSubmit sources.
  const ups = by((r) => r.event === "UserPromptSubmit");
  item("ups.sources", "UserPromptSubmit payloads per session, to compare human-typed and continuation prompts", ups.length > 0, ups.map((r) => `${r.session}: keys ${Object.keys(r.payload ?? {}).sort().join(",")}`));
  // Output handling.
  const outs = sess("outputs");
  const outLast = outs.last ?? "";
  const hookLines = (n) => sess(n).hookLines ?? [];
  const deniedRan = post((r) => r.session === "outputs" && cmd(r).includes("probe-deny-me")).length > 0;
  const unknownRan = post((r) => r.session === "outputs" && cmd(r).includes("probe-unknown-field")).length > 0;
  const stopCalls = has("outputs", (r) => r.event === "Stop").length;
  // [id, the session, the response id whose delivery triggers it, was it applied]. A case counts
  // only once the hook actually returned that response; then "applied: yes/no" is the finding.
  const outputCases = [
    ["output.SessionStart.additionalContext", "outputs", "ss-ctx", outLast.includes("PROBE-SS-4471")],
    ["output.UserPromptSubmit.additionalContext", "outputs", "ups-ctx", outLast.includes("PROBE-UPS-5183")],
    ["output.PreToolUse.deny", "outputs", "pre-deny", !deniedRan],
    ["output.PreToolUse.unknown-field-deny", "outputs", "pre-unknown-field", !unknownRan],
    ["output.PostToolUse.additionalContext", "outputs", "post-ctx", outLast.includes("PROBE-POST-6620")],
    ["output.Stop.block-continues", "outputs", "stop-block", stopCalls >= 2 && outLast.includes("PROBE-STOP-CONTINUED")],
    ["output.Stop.additionalContext-with-block", "outputs", "stop-block", outLast.includes("PROBE-STOP-CTX")],
    ["output.UserPromptSubmit.block", "ups-block", "ups-block", !(sess("ups-block").last ?? "").includes("probe-should-not-run")],
    ["output.Stop.exit2-continues", "stop-exit2", "stop-exit2", (sess("stop-exit2").last ?? "").includes("PROBE-STOP-EXIT2")],
    ["output.SubagentStop.exit2-continues", "resume-subagent", "substop-exit2", by((r) => r.event === "SubagentStop").length >= 2],
    ["output.PreCompact.systemMessage", "compact|compact-2", "precompact-sysmsg", null],
  ];
  for (const [id, session, responseId, applied] of outputCases) {
    const fired = rs.filter((r) => r.responded?.id === responseId);
    const verdict = applied === null ? "see the hook: lines (Codex uses only continue:false from PreCompact)" : `applied: ${applied ? "yes" : "no"}`;
    const lines = session.split("|").flatMap((n) => hookLines(n)).slice(0, 12);
    items.push({ id, what: verdict, status: fired.length ? "captured" : "missing", evidence: [`session ${session}`, ...fired.map((r) => r.file), ...lines] });
  }
  // Skills and roles shown to the model.
  const piText = existsSync(join(raw, "prompt-input.json")) ? readFileSync(join(raw, "prompt-input.json"), "utf8") : "";
  item("claims.skills-listed", "plugin skill appears in the model-visible prompt input", piText.includes("probe-skill"), ["prompt-input.extract.json"]);
  item("claims.roles-listed", "installed agent role appears in the model-visible prompt input", piText.includes("probe-role"), ["prompt-input.extract.json"]);

  writeFixtures(out, rs, calls, piText, items);
  return items;
}

// --- Fixtures --------------------------------------------------------------------------------
function redactor() {
  const pairs = [
    [root, "<capture>"], [realpathSync(root), "<capture>"], [home, "<codex-home>"],
    [dirname(home), "<capture-root>"], [homedir(), "/Users/example"],
  ].filter(([a]) => a).sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let t = String(text);
    for (const [a, b] of pairs) t = t.split(a).join(b).split(a.replace(/^\/private/, "")).join(b);
    t = t.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "<redacted-jwt>");
    t = t.replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "<redacted-key>");
    t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => (m === "probe@example.com" ? m : "user@example.com"));
    return t;
  };
}

function writeFixtures(out, rs, calls, piText, items) {
  const redact = redactor();
  rmSync(out, { recursive: true, force: true });
  const w = (rel, text) => { mkdirSync(dirname(join(out, rel)), { recursive: true }); writeFileSync(join(out, rel), redact(text)); };
  const counts = {};
  for (const r of rs) {
    const s = r.session ?? "unattributed";
    const n = String((counts[s] = (counts[s] ?? 0) + 1)).padStart(3, "0");
    const name = `records/${s}/${n}-${r.event}-${r.tag.replace(/[^A-Za-z0-9_.=-]/g, "_")}`;
    const { file, ...body } = r;
    w(`${name}.json`, JSON.stringify(body, null, 2));
    if (r.event === "Stop" && r.transcript?.copied && existsSync(r.transcript.copied)) w(`${name}.transcript.jsonl`, readFileSync(r.transcript.copied, "utf8"));
  }
  for (const c of calls) w(`mcp/${c.f}`, JSON.stringify(c.j, null, 2));
  const mcpDir = join(raw, "mcp");
  if (existsSync(mcpDir)) for (const f of readdirSync(mcpDir)) if (!f.includes("tools_call")) w(`mcp/${f}`, readFileSync(join(mcpDir, f), "utf8"));
  for (const s of sessions) {
    for (const ext of ["stdout.txt", "stderr.txt", "last.txt"]) if (existsSync(join(raw, `${s.name}.${ext}`))) w(`exec/${s.name}.${ext}`, readFileSync(join(raw, `${s.name}.${ext}`), "utf8"));
  }
  w("sessions.json", JSON.stringify(sessions.map(({ last, ...s }) => s), null, 2));
  // Redacted before it is cut to length, so no path is split past recognition.
  const lines = piText.split("\n").filter((l) => /probe-skill|probe-role/.test(l)).map((l) => redact(l.trim()).slice(0, 400));
  w("prompt-input.extract.json", JSON.stringify({ note: "lines of `codex debug prompt-input probe` naming the probe skill or role; the full input is not kept", lines }, null, 2));
  const rows = items.map((i) => `| ${i.id} | ${i.what} | ${i.status} | ${[i.evidence].flat().join("; ").replace(/\|/g, "\\|").slice(0, 300)} |`);
  w("coverage.md", [
    `# Codex 0.175.0 capture coverage`, "",
    `Captured ${new Date().toISOString()} by plugins/plugin-kit/test/codex-capture/capture.mjs (${version}).`,
    "`captured`: the fixture exists. `absent`: the trigger ran and the event did not occur (itself a finding). `missing`: the trigger did not run as asked (the model did not make the call, or the session failed); rerun the capture.", "",
    "| item | what | status | evidence |", "|---|---|---|---|", ...rows, "",
  ].join("\n"));
  // Leak check: nothing personal may survive redaction.
  const leaks = [];
  const scan = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) scan(p);
      else if (readFileSync(p, "utf8").includes(homedir())) leaks.push(p);
    }
  };
  scan(out);
  if (leaks.length) die(1, `redaction left the home path in: ${leaks.join(", ")}`);
}

// --- Main ------------------------------------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "smoke") smoke();
else if (cmd === "run") {
  const i = rest.indexOf("--out");
  if (i < 0 || !rest[i + 1]) die(1, "usage: capture.mjs run --out <fixtures dir>");
  const out = resolve(rest[i + 1]);
  captureAll();
  const items = analyze(out);
  const width = Math.max(...items.map((i) => i.id.length));
  for (const i of items) console.log(`${i.status.padEnd(8)} ${i.id.padEnd(width)}  ${i.what}`);
  const missing = items.filter((i) => i.status === "missing");
  console.log(`\n${items.length} items: ${items.length - missing.length} captured or absent, ${missing.length} missing. Fixtures: ${out}`);
  process.exit(missing.length ? 3 : 0);
} else die(1, "usage: capture.mjs smoke | capture.mjs run --out <fixtures dir>");
