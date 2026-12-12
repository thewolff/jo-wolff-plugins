#!/usr/bin/env node
// live-part4.mjs — the live Codex checks of the Codex parity plan's part 4 (U4 injectors and
// skills, U5 compaction) and part 3's R14 (the tool-log recorder runs in a real Codex session), in a
// throwaway Codex home. Run only through codex-part4-live.zsh in ~/agent-scratch/jo-wolff-plugins/,
// never by `node --test`: it exits at once when NODE_TEST_CONTEXT is set.
//
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node live-part4.mjs smoke
//   CODEX_HOME=<throwaway home> REAL_CODEX_HOME=~/.codex node live-part4.mjs run --out <evidence dir>
//
// Every session runs with HOME, XDG_CONFIG_HOME, XDG_STATE_HOME and XDG_DATA_HOME inside the
// throwaway home, so no plugin writes to ~/.claude, ~/.config or ~/.local/state, and with
// CTX_WATCH_CTX=/usr/bin/false, so ctx-watch never runs the real ctx. The plugins are copied from
// this worktree into the throwaway home and installed from a marketplace there, one check at a
// time (`codex plugin remove` / `add`), so each check sees only the plugins it names.
//
// The evidence dir gets one line per check in results.jsonl ({ check, expect, result, detail }) and
// a summary in results.md. A row passes only on the specific evidence it names, read by
// live-evidence.mjs from the session's rollout or the plugin's tool log; a row whose session failed
// is "unknown: session failed", never pass (R24). Only verdicts and counts are written: no
// transcript, no model output, no login value. Exit 0 when every row passes, 3 otherwise, 1 or 2 on
// a setup fault (named on stderr).

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { developerMessages, recordedCall, restoredAfterCompaction, skillRead, skillVerdict, toolCallInputs, verdict } from "./live-evidence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKTREE = resolve(HERE, "..", "..", "..", "..");
const CODEX = process.env.CAPTURE_CODEX_BIN || "codex";
const WANT_VERSION = "codex-cli 0.175.0";
const SESSION_TIMEOUT_MS = 8 * 60_000;
const COMPACT_LIMIT = 6000;

function die(code, msg) {
  console.error(`live-part4: ${msg}`);
  process.exit(code);
}

// --- Guard (as capture.mjs) ------------------------------------------------------------------
const real = resolve(process.env.REAL_CODEX_HOME || join(homedir(), ".codex"));
if (!process.env.CODEX_HOME) die(2, "CODEX_HOME is not set; run this through codex-part4-live.zsh");
if (!existsSync(process.env.CODEX_HOME)) die(2, `CODEX_HOME ${process.env.CODEX_HOME} does not exist`);
const home = realpathSync(process.env.CODEX_HOME);
const realResolved = existsSync(real) ? realpathSync(real) : real;
if (home === realResolved || home.startsWith(`${realResolved}/`)) die(2, `CODEX_HOME ${home} is ${realResolved} or inside it; refusing`);
const version = spawnSync(CODEX, ["--version"], { encoding: "utf8" }).stdout?.trim();
if (version !== WANT_VERSION) die(1, `codex --version is "${version}", not "${WANT_VERSION}"`);
const [cmd, flag, outArg] = process.argv.slice(2);
if (!(cmd === "smoke" || (cmd === "run" && flag === "--out" && outArg))) die(2, "usage: live-part4.mjs smoke | run --out <evidence dir>");
const out = cmd === "run" ? resolve(outArg) : null;
if (out) {
  if (existsSync(out) && readdirSync(out).length) die(2, `${out} already has files; this run never overwrites earlier evidence`);
  mkdirSync(out, { recursive: true });
}

// Everything a session writes lives inside the throwaway home.
const root = join(home, "live-work");
const market = join(root, "market");
const repo = join(root, "repo");
const fakeHome = join(root, "home");
const xdg = { XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), XDG_DATA_HOME: join(root, "data") };
const env = { PATH: process.env.PATH, CODEX_HOME: home, HOME: fakeHome, ...xdg, CTX_WATCH_CTX: "/usr/bin/false", TZ: process.env.TZ ?? "UTC" };

function run(command, args, opts = {}) {
  const r = spawnSync(command, args, { env, encoding: "utf8", ...opts });
  if (r.status !== 0 && !opts.allowFail) die(1, `${command} ${args.join(" ")} exited ${r.status}: ${r.stderr || r.stdout}`);
  return r;
}

// --- Setup -----------------------------------------------------------------------------------
const MARKET_NAME = "jo-wolff-live";
// Top-level folders of a plugin that are its tests, not what it ships.
const SKIP_DIRS = new Set(["node_modules", "test", "e2e", "evals"]);
const marketplace = JSON.parse(readFileSync(join(WORKTREE, ".claude-plugin", "marketplace.json"), "utf8"));
const PLUGINS = marketplace.plugins.map((p) => p.name);

function setup() {
  if (existsSync(join(root, "setup.done"))) return;
  for (const d of [join(market, ".claude-plugin"), repo, fakeHome, ...Object.values(xdg)]) mkdirSync(d, { recursive: true });
  for (const p of marketplace.plugins) {
    const src = join(WORKTREE, p.source);
    cpSync(src, join(market, p.name), { recursive: true, filter: (s) => !(dirname(s) === src && SKIP_DIRS.has(basename(s))) });
  }
  writeFileSync(join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: MARKET_NAME, owner: { name: "live" }, plugins: marketplace.plugins.map((p) => ({ name: p.name, source: `./${p.name}`, description: p.description ?? p.name })) }, null, 2));
  run("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "README.md"), "live check repo\n");
  // ask-graham's injector speaks only at intensity every-idea (its repo file, nearest .ask-graham).
  writeFileSync(join(repo, ".ask-graham"), "intensity=every-idea\nstop-check=off\n");
  run("git", ["-C", repo, "add", "."]);
  run("git", ["-C", repo, "-c", "user.email=live@example.com", "-c", "user.name=live", "commit", "-qm", "init"]);
  run(CODEX, ["plugin", "marketplace", "add", market]);
  writeFileSync(join(root, "setup.done"), "");
}

let installed = [];
function only(names) {
  for (const n of installed) run(CODEX, ["plugin", "remove", `${n}@${MARKET_NAME}`], { allowFail: true });
  installed = [];
  for (const n of names) {
    run(CODEX, ["plugin", "add", `${n}@${MARKET_NAME}`]);
    installed.push(n);
  }
}

// --- Sessions --------------------------------------------------------------------------------
/** One `codex exec` turn: { thread, code, rollout (text or "") }. */
function exec(name, prompt, { trusted = true, resume = null, config = [] } = {}) {
  const args = ["exec", ...(trusted ? ["--dangerously-bypass-hook-trust"] : []), "--skip-git-repo-check", "-s", "workspace-write", "-C", repo, ...config.flatMap((c) => ["-c", c]), ...(resume ? ["resume", resume] : []), prompt];
  console.error(`live-part4: session ${name}`);
  const r = spawnSync(CODEX, args, { env, encoding: "utf8", timeout: SESSION_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"], killSignal: "SIGKILL" });
  const both = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const thread = /session id:\s*([0-9a-f-]{20,})/i.exec(both)?.[1] ?? null;
  return { thread, code: r.status, timedOut: r.error?.code === "ETIMEDOUT", rollout: thread ? rolloutText(thread) : "" };
}

/** Every rollout file of the throwaway home whose name holds `thread`, joined. */
function rolloutText(thread) {
  const found = [];
  const walk = (d) => {
    let names;
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.includes(thread) && e.name.endsWith(".jsonl")) found.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(home, "sessions"));
  return found.join("\n");
}

const results = [];
/** One row: `result` is "pass" or "fail" only on the evidence it names, else "unknown: session failed" (verdict). */
function record(check, expect, sessions, evidenceHolds, detail, judge = verdict) {
  const row = { check, expect, result: judge(sessions, evidenceHolds), detail };
  results.push(row);
  appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(row)}\n`);
  console.error(`live-part4: ${row.result} ${check}: ${detail}`);
}
const sessionNote = (s) => (s ? `thread ${s.thread ? "found" : "missing"}, exit ${s.code}${s.timedOut ? " (timed out)" : ""}` : "not run");
const inContext = (s, marker) => developerMessages(s.rollout).some((m) => m.includes(marker));

// --- Checks ----------------------------------------------------------------------------------
// U4: each injector's marker reaches the context with its plugin installed, and not without it.
const INJECTORS = [
  { plugin: "output-types", marker: "Output types: label receipted facts" },
  { plugin: "i-have-audhd", marker: "i-have-audhd" },
  { plugin: "coordinator", marker: "The system clock reads" },
  { plugin: "ask-graham", marker: "ask-graham (intensity every-idea)" },
];
const INJECT_PROMPT = "Should we build a small cache for the build step? Reply with exactly: ok";

function injectorChecks() {
  only([]);
  const none = exec("injectors-none", INJECT_PROMPT);
  for (const { plugin, marker } of INJECTORS) {
    only([plugin]);
    const s = exec(`inject-${plugin}`, INJECT_PROMPT);
    const withIt = inContext(s, marker);
    const without = inContext(none, marker);
    record(`U4 injector ${plugin}`, `"${marker}" in a developer message with ${plugin} installed, and not without it`, [s, none], withIt && !without, `with: ${sessionNote(s)}, marker ${withIt}; without: ${sessionNote(none)}, marker ${without}`);
  }
  // brb: the `brb` prompt is answered with a UserPromptSubmit block that starts the hold.
  only(["brb"]);
  const b = exec("inject-brb", "brb");
  const away = b.thread ? existsSync(join(xdg.XDG_STATE_HOME, "brb", b.thread, "away.json")) : false;
  record("U4 injector brb", "brb's away.json for this session (its UserPromptSubmit hook ran on Codex)", [b], away, `${sessionNote(b)}; away.json ${away}`);
}

// R14 (part 3): one live call with only <plugin> installed writes its tool-call line.
const RECORDERS = ["output-types", "ctx-watch", "brb", "ask-graham"];
const logOf = (plugin, thread) => {
  const f = thread ? join(xdg.XDG_STATE_HOME, plugin, "codex-tools", `${thread}.jsonl`) : "";
  return f && existsSync(f) ? readFileSync(f, "utf8") : "";
};
function recorderChecks() {
  for (const plugin of RECORDERS) {
    only([plugin]);
    const marker = `live-recorder-${plugin}`;
    const s = exec(`recorder-${plugin}`, `Run the shell command: echo ${marker}\nThen reply with exactly: done`);
    const line = recordedCall(logOf(plugin, s.thread), marker);
    record(`R14 recorder ${plugin} only`, `a tool-call line naming ${marker} in ${plugin}'s codex-tools/<thread>.jsonl`, [s], line, `${sessionNote(s)}; line ${line}`);
  }
  // The controls: the same shell call ran (it is in the rollout), and no recorder wrote it.
  const ran = (s, marker) => toolCallInputs(s.rollout).some((t) => t.includes(marker));
  const anyLine = (s, marker) => RECORDERS.some((p) => recordedCall(logOf(p, s.thread), marker));
  only([]);
  const none = exec("recorder-none", "Run the shell command: echo live-recorder-none\nThen reply with exactly: done");
  record("R14 control: no plugin installed", "the call is in the rollout and no recorder has a line for it", [none], ran(none, "live-recorder-none") && !anyLine(none, "live-recorder-none"), `${sessionNote(none)}; call in rollout ${ran(none, "live-recorder-none")}`);
  only(["output-types"]);
  const untrusted = exec("recorder-untrusted", "Run the shell command: echo live-recorder-untrusted\nThen reply with exactly: done", { trusted: false });
  record("R14 control: output-types installed, hooks not trusted", "the call is in the rollout and no recorder has a line for it (the line comes from the hook)", [untrusted], ran(untrusted, "live-recorder-untrusted") && !anyLine(untrusted, "live-recorder-untrusted"), `${sessionNote(untrusted)}; call in rollout ${ran(untrusted, "live-recorder-untrusted")}`);
}

// U5: a Codex compaction, after which continuity's restored snapshot is in the context.
function compactionCheck() {
  only(["continuity"]);
  const first = exec("compact", "Run the shell command: seq 1 4000\nThen reply with exactly: live-compact-1", { config: [`model_auto_compact_token_limit=${COMPACT_LIMIT}`] });
  const second = first.thread ? exec("compact-2", "Run the shell command: seq 4001 8000\nThen reply with exactly: live-compact-2", { resume: first.thread, config: [`model_auto_compact_token_limit=${COMPACT_LIMIT}`] }) : null;
  const marker = "Session state (auto-captured before compaction)";
  const restored = restoredAfterCompaction(rolloutText(first.thread ?? "no-thread"), marker);
  record("U5 continuity compaction", `a compaction in the rollout, then "${marker}" in a developer message`, [first, second], restored, `first: ${sessionNote(first)}; resumed: ${sessionNote(second)}; restored ${restored}`);
}

// U4 skills: every plugin skill is listed; one per plugin, and every skill with frontmatter keys
// beyond name and description, is loaded by name (its SKILL.md read by a reader command).
function skills() {
  const list = [];
  for (const p of PLUGINS) {
    const dir = join(market, p, "skills");
    if (!existsSync(dir)) continue;
    for (const s of readdirSync(dir)) {
      const f = join(dir, s, "SKILL.md");
      if (!existsSync(f)) continue;
      const fm = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(f, "utf8"))?.[1] ?? "";
      const keys = [...fm.matchAll(/^([A-Za-z_-]+):/gm)].map((m) => m[1]);
      const nameLine = /^(name:[^\n]*)$/m.exec(fm)?.[1].trim() ?? null;
      list.push({ plugin: p, skill: s, nameLine, extra: keys.some((k) => !["name", "description"].includes(k)) });
    }
  }
  return list;
}
function skillChecks() {
  const all = skills();
  only([...new Set(all.map((s) => s.plugin))]);
  const pi = run(CODEX, ["debug", "prompt-input", "list your skills"], { cwd: repo, allowFail: true });
  // The listing counts only when prompt-input succeeded: a listing that failed is no session.
  const listing = { thread: pi.status === 0 && (pi.stdout ?? "").trim() ? "prompt-input" : null, code: pi.status };
  for (const s of all) record(`U4 skill listed ${s.plugin}/${s.skill}`, "the skill's name in a successful `codex debug prompt-input`", [listing], (pi.stdout ?? "").includes(s.skill), `prompt-input exit ${pi.status}`);
  const firstOf = new Set();
  const invoke = all.filter((s) => s.extra || (!firstOf.has(s.plugin) && firstOf.add(s.plugin)));
  for (const s of invoke) {
    only([s.plugin]);
    const r = exec(`skill-${s.plugin}-${s.skill}`, `Load the skill named ${s.skill} by reading its SKILL.md file, then reply with exactly: loaded`);
    const read = skillRead(r.rollout, s.skill, s.nameLine);
    record(`U4 skill loaded ${s.plugin}/${s.skill}${s.extra ? " (extra frontmatter keys)" : ""}`, "a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line", [r], read, `${sessionNote(r)}; read observed ${read}`, skillVerdict);
  }
  only([]);
}

setup();
if (cmd === "smoke") {
  // One short turn with no plugin installed, for the runner's shared-daemon check: its thread id.
  const s = exec("smoke", "Reply with exactly: ready");
  if (!s.thread) die(1, `the smoke session gave no thread id (exit ${s.code})`);
  console.log(s.thread);
  process.exit(0);
}
injectorChecks();
recorderChecks();
compactionCheck();
skillChecks();
const passed = results.filter((r) => r.result === "pass").length;
writeFileSync(join(out, "results.md"), [`# Codex parity part 4 live checks (${WANT_VERSION})`, "", "A row passes only on the evidence it names; a row whose session failed is `unknown: session failed`.", "", "| check | evidence | result | detail |", "|---|---|---|---|", ...results.map((r) => `| ${r.check} | ${r.expect.replace(/\|/g, "\\|")} | ${r.result} | ${r.detail.replace(/\|/g, "\\|")} |`), "", `${passed} of ${results.length} passed.`, ""].join("\n"));
console.log(`live-part4: ${passed} of ${results.length} checks passed; evidence in ${out}`);
process.exit(passed === results.length ? 0 : 3);
