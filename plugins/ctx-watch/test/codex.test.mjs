// test/codex.test.mjs — consult-history under Codex (plan U5, v7 R9; manager's constraint: the rule
// is unchanged and only a history search quiets it). On Codex the Stop hook builds the entries
// finding() reads from ctx-watch's Codex tool log: each recorded call an assistant tool_use, each
// recorded prompt a human user entry, both stamped with their record time. Every case below runs
// finding() on the equivalent Claude Code transcript and requires the spawned Codex hook to give
// the same verdict. Calls and prompts are recorded by the real recorder hook. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { finding, markResumed } from "../lib/consult-history.mjs";
import { stateDir } from "../lib/state.mjs";

const ROOT = join(import.meta.dirname, "..");
const RUN2 = join(ROOT, "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records");
const mainRec = (n) => JSON.parse(readFileSync(join(RUN2, "main", readdirSync(join(RUN2, "main")).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))), "utf8"));
const SID = "11111111-2222-4333-8444-555555555555";
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
const PROMPT = "Rework the cache eviction window for staging";
const PHRASE = "As discussed, the eviction window is now ten minutes.";

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "ctx-watch-codex-"));
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), ...CODEX };
  for (const d of [env.HOME, env.XDG_STATE_HOME, env.XDG_CONFIG_HOME]) mkdirSync(d, { recursive: true });
  return env;
}
const spawnHook = (file, payload, env) => spawnSync(process.execPath, [join(ROOT, "hooks", file)], { input: JSON.stringify(payload), env, encoding: "utf8", timeout: 20_000 });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A scripted turn: steps of ["prompt", text, turn] or ["call", name, input, turn]; recorded on Codex, mirrored as Claude entries. */
function play(env, steps) {
  const claude = [];
  for (const [kind, a, b, c] of steps) {
    sleep(2); // distinct record times, as real events have
    const at = new Date().toISOString();
    if (kind === "prompt") {
      assert.equal(spawnHook("codex-tool-log.mjs", { ...mainRec("004").payload, session_id: SID, turn_id: b, prompt: a }, env).status, 0);
      claude.push({ type: "user", origin: { kind: "human" }, timestamp: at, message: { role: "user", content: a } });
    } else {
      assert.equal(spawnHook("codex-tool-log.mjs", { ...mainRec("009").payload, session_id: SID, turn_id: c, tool_name: a, tool_input: b, tool_use_id: `exec-${claude.length}` }, env).status, 0);
      claude.push({ type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", id: `t${claude.length}`, name: a, input: b }] } });
    }
  }
  return claude;
}
const stop = (env, text) => spawnHook("stop.mjs", { ...mainRec("041").payload, session_id: SID, transcript_path: "", last_assistant_message: text, stop_hook_active: false }, env);
/** The spawned Codex verdict as finding()'s shape: null for quiet, else the warn line's message. */
const verdictOf = (r) => {
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout).systemMessage.replace(/^ctx-watch: /, "") : null;
};
const same = (env, claude, text, resumedAt = null) => {
  const expected = finding({ entries: claude, resumedAt, text });
  const got = verdictOf(stop(env, text));
  assert.equal(got, expected?.message ?? null);
  return expected;
};

test("as discussed + mcp__ctx__status in the turn (captured 037) → warn, as on Claude Code", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"], ["call", "mcp__ctx__status", mainRec("037").payload.tool_input, "t1"]]);
  assert.equal(same(env, claude, PHRASE).trigger, "phrase");
});

test("as discussed + mcp__ctx__search in the turn → quiet", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"], ["call", "mcp__ctx__search", { query: "eviction window" }, "t1"]]);
  assert.equal(same(env, claude, PHRASE), null);
});

test("as discussed + a shell `ctx search --refresh off '<topic>'` in the turn → quiet", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"], ["call", "Bash", { command: "ctx search --refresh off 'eviction window'" }, "t1"]]);
  assert.equal(same(env, claude, PHRASE), null);
});

test("as discussed + a search only in the previous turn → warn, with the topic from the recorded prompt", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", "Earlier question about logs", "t0"], ["call", "mcp__ctx__search", { query: "logs" }, "t0"], ["prompt", PROMPT, "t1"], ["call", "Bash", { command: "pwd" }, "t1"]]);
  const f = same(env, claude, PHRASE);
  assert.equal(f.topic, "Rework the cache eviction window for");
  assert.match(f.command, /^ctx search --refresh off 'Rework the cache eviction window for'$/);
});

test("no phrase after a pwd call → quiet", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"], ["call", "Bash", { command: "pwd" }, "t1"]]);
  assert.equal(same(env, claude, "Done: the window is ten minutes."), null);
});

test("resume: a marker and no search after it → warn; a search after it → quiet", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"]]);
  const at = Date.now();
  markResumed(stateDir(env), SID, at);
  claude.push(...play(env, [["call", "Bash", { command: "pwd" }, "t1"]]));
  assert.equal(same(env, claude, "Done.", at).trigger, "resume");
  const env2 = sandbox();
  const c2 = play(env2, [["prompt", PROMPT, "t1"]]);
  const at2 = Date.now();
  markResumed(stateDir(env2), SID, at2);
  c2.push(...play(env2, [["call", "mcp__ctx__search", { query: "cache" }, "t1"]]));
  assert.equal(same(env2, c2, "Done.", at2), null);
});

test("a log with prompts and no calls, with the phrase → warn", () => {
  const env = sandbox();
  const claude = play(env, [["prompt", PROMPT, "t1"]]);
  assert.equal(same(env, claude, PHRASE).trigger, "phrase");
});

test("no log file → no verdict; an errors.log line only when a resume marker was pending", () => {
  const env = sandbox();
  const errors = join(env.XDG_STATE_HOME, "ctx-watch", "errors.log");
  assert.equal(verdictOf(stop(env, PHRASE)), null);
  assert.equal(existsSync(errors), false);
  markResumed(stateDir(env), SID, Date.now());
  assert.equal(verdictOf(stop(env, PHRASE)), null);
  assert.match(readFileSync(errors, "utf8"), /no transcript to scan|no Codex tool log/);
});

test("block mode on Codex: the block is exit 2 with the reason on stderr; a continued stop warns instead", async () => {
  const { writeFileSync } = await import("node:fs");
  const env = sandbox();
  mkdirSync(join(env.HOME, ".claude"), { recursive: true });
  writeFileSync(join(env.HOME, ".claude", "ctx-watch.json"), JSON.stringify({ checks: { "consult-history": "block" } }));
  play(env, [["prompt", PROMPT, "t1"]]);
  const r = stop(env, PHRASE);
  assert.deepEqual([r.status, r.stdout], [2, ""]);
  assert.match(r.stderr, /^ctx-watch \(consult-history\): said "as discussed" without consulting history/);
  const again = spawnHook("stop.mjs", { ...mainRec("041").payload, session_id: SID, transcript_path: "", last_assistant_message: PHRASE, stop_hook_active: true }, env);
  assert.equal(again.status, 0);
  assert.match(JSON.parse(again.stdout).systemMessage, /^ctx-watch: said "as discussed"/);
});

test("R25: a recorder write that failed leaves the turn's history incomplete, so block mode does not block on it; the errors.log line says so", async () => {
  const { writeFileSync, chmodSync } = await import("node:fs");
  const env = sandbox();
  mkdirSync(join(env.HOME, ".claude"), { recursive: true });
  writeFileSync(join(env.HOME, ".claude", "ctx-watch.json"), JSON.stringify({ checks: { "consult-history": "block" } }));
  play(env, [["prompt", PROMPT, "t1"]]);
  const log = join(env.XDG_STATE_HOME, "ctx-watch", "codex-tools", `${SID}.jsonl`);
  chmodSync(log, 0o400);
  try {
    // The search this turn made could not be recorded.
    assert.equal(spawnHook("codex-tool-log.mjs", { ...mainRec("009").payload, session_id: SID, turn_id: "t1", tool_name: "mcp__ctx__search", tool_input: { query: "cache" }, tool_use_id: "exec-search" }, env).status, 0);
  } finally {
    chmodSync(log, 0o600);
  }
  const r = stop(env, PHRASE);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  assert.match(readFileSync(join(env.XDG_STATE_HOME, "ctx-watch", "errors.log"), "utf8"), /incomplete/);
});
