// test/codex.test.mjs — skill-check under Codex (PLAN.md 3.2b): the turn key, stripped output, the
// Codex tool log as the Stop hook's input, history completeness, the shell-read skill detector,
// block as exit 2, the CODEX_DETECTORS_CONFIRMED hold, and off as absolute for all four hook
// entries. Payloads: test/fixtures/codex/*.json, copied from plugin-kit's codex-0.175.0-run2
// captures (stop-exit2/004, 007, 010; main/009, 031). Tool-log lines beyond those are written with
// lib/harness.mjs recordToolCall, the recorder's own writer, from payloads shaped like 009.

import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handle as stopHandle } from "../hooks/stop.mjs";
import { CODEX_DETECTORS_CONFIRMED } from "../lib/walk.mjs";
import { codexAnswer, recordToolCall, toolLogDir } from "../lib/harness.mjs";
import { INJECT_TEXT, blockReason } from "../lib/text.mjs";
import { FIXTURES, ROOT, box, errorsLog, ofKind, records, runHook, stateRoot, walkFiles } from "./helpers.mjs";

const fx = (name) => JSON.parse(readFileSync(join(FIXTURES, "codex", `${name}.json`), "utf8")).payload;
const UPS = fx("004-UserPromptSubmit-claude-root");
const STOP1 = fx("007-Stop-claude-root");
const STOP2 = fx("010-Stop-claude-root");
const POST = fx("009-PostToolUse-m");
const SID = UPS.session_id;
const TID = UPS.turn_id;
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
const WORK = "review the diff in this repo for security problems";

const cbox = (opts = {}) => {
  const b = box(opts);
  b.env = { ...b.env, ...CODEX };
  return b;
};
const ups = (env, prompt = WORK) => runHook("user-prompt-submit", { ...UPS, prompt }, env);
const stop = (env, extra = {}) => runHook("stop", { ...STOP1, last_assistant_message: "Done.", ...extra }, env);
let n = 0;
/** One recorded call in skill-check's Codex tool log, for this turn. */
function call(env, tool_name, tool_input, tool_response, extra = {}) {
  recordToolCall("skill-check", { ...POST, session_id: SID, turn_id: TID, tool_name, tool_input, tool_response, tool_use_id: `exec-${++n}`, ...extra }, { env });
}
const bash = (env, command, response = "ok") => call(env, "Bash", { command }, response);
const verdictOf = (env) => ofKind(records(env, SID), "verdict");
const SKILL_MD = "---\nname: research\ndescription: Goes to primary sources.\n---\n\n# Research\n";

test("CODEX_DETECTORS_CONFIRMED is false until task 8's captures exist", () => {
  assert.equal(CODEX_DETECTORS_CONFIRMED, false);
});

test("UserPromptSubmit on Codex: marker keyed turn:<turn_id>, harness codex, stripped output, prompt recorded", () => {
  const { env } = cbox();
  const r = ups(env);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: INJECT_TEXT } });
  const [m] = ofKind(records(env, SID), "marker");
  assert.deepEqual([m.key, m.promptId, m.harness, m.status], [`turn:${TID}`, TID, "codex", "checked"]);
  const log = readFileSync(join(toolLogDir("skill-check", env), `${SID}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => [l.kind, l.turn_id]), [["prompt", TID]]);
});

test("UserPromptSubmit on Codex in inject mode: marker, no prompt recorded", () => {
  const { env } = cbox({ config: { mode: "inject" } });
  ups(env);
  assert.equal(ofKind(records(env, SID), "marker").length, 1);
  assert.equal(existsSync(toolLogDir("skill-check", env)), false);
});

test("two Codex Stops with the same turn_id (stop_hook_active false, then true) leave one verdict", () => {
  const { env } = cbox();
  ups(env);
  bash(env, "ls");
  assert.equal(stop(env).status, 0);
  assert.equal(runHook("stop", { ...STOP2, last_assistant_message: "Done." }, env).status, 0);
  const vs = verdictOf(env);
  assert.equal(vs.length, 1);
  assert.deepEqual([vs[0].harness, vs[0].verdict, vs[0].work], ["codex", "fail", 1]);
});

// SC-R2 (inspection round 2): skill-check's Codex tool log keeps a call's response only as text
// (lib/harness.mjs recordToolCall), with no success or error field, so a Band reply's delivery
// cannot be established. A `Skills:` line that only a Band reply carries makes the turn
// `unchecked` / `reply-delivery-unknown`, never a pass, whatever the response text says.
// test/fixtures/codex/rejected-band-reply.json is hand-written in the 009 PostToolUse shape (no
// capture of a rejected Codex Band reply exists yet).
const REJECTED = JSON.parse(readFileSync(join(FIXTURES, "codex", "rejected-band-reply.json"), "utf8")).payload;
const rejected = (env) => recordToolCall("skill-check", { ...REJECTED, session_id: SID, turn_id: TID }, { env });

test("SC-R2: a rejected Band reply carrying `Skills: research`, then work: unchecked / reply-delivery-unknown, not pass-statement", () => {
  const { env } = cbox({ config: { mode: "block" } });
  ups(env);
  rejected(env);
  bash(env, "ls");
  const r = stop(env);
  const [v] = verdictOf(env);
  assert.deepEqual([v.verdict, v.uncheckedReason], ["unchecked", "reply-delivery-unknown"]);
  assert.deepEqual([r.status, r.stdout], [0, ""]);
  assert.deepEqual(ofKind(records(env, SID), "block"), []);
});

test("SC-R2: a Band reply whose response text looks posted is still unchecked: delivery is not guessed from text", () => {
  const { env } = cbox();
  ups(env);
  call(env, "mcp__jam__jam_reply_to_message", { message_id: "m", text: "On it.\nSkills: research" }, "Reply posted");
  bash(env, "ls");
  stop(env);
  const [v] = verdictOf(env);
  assert.deepEqual([v.verdict, v.uncheckedReason], ["unchecked", "reply-delivery-unknown"]);
});

test("SC-R2: the same turn with `Skills: none` in last_assistant_message passes on that line (end), not on the reply", () => {
  const { env } = cbox();
  ups(env);
  rejected(env);
  bash(env, "ls");
  stop(env, { last_assistant_message: "Done.\nSkills: none" });
  const [v] = verdictOf(env);
  assert.deepEqual([v.verdict, v.declared.source, v.statementOrder], ["pass-none", "assistant-text", "end"]);
});

test("SC-R2: a shell-read skill load passes even when a Band reply also carries the line", () => {
  const { env } = cbox();
  ups(env);
  rejected(env);
  bash(env, "cat /x/research/SKILL.md", SKILL_MD);
  bash(env, "ls");
  stop(env);
  assert.equal(verdictOf(env)[0].verdict, "pass-skill");
});

test("a statement only in last_assistant_message: statementOrder end", () => {
  const { env } = cbox();
  ups(env);
  bash(env, "ls");
  stop(env, { last_assistant_message: "Done the review.\nSkills: none" });
  const [v] = verdictOf(env);
  assert.deepEqual([v.verdict, v.declared.none, v.declared.source, v.declared.pos, v.statementOrder, v.order], ["pass-none", true, "assistant-text", { end: true }, "end", "-"]);
});

test("a missing tool log gives unchecked / log-missing", () => {
  const { env } = cbox();
  ups(env);
  rmSync(toolLogDir("skill-check", env), { recursive: true, force: true });
  stop(env);
  assert.deepEqual([verdictOf(env)[0].verdict, verdictOf(env)[0].uncheckedReason], ["unchecked", "log-missing"]);
});
test("completeness: an .incomplete marker timed after the prompt → log-incomplete, no block; timed before → not tainted; unparseable → log-incomplete", () => {
  for (const [line, want] of [[() => `${new Date(Date.now() + 60_000).toISOString()} write failed`, "log-incomplete"], [() => "2000-01-01T00:00:00.000Z write failed", "fail"], [() => "garbage", "log-incomplete"]]) {
    const { env } = cbox({ config: { mode: "block" } });
    ups(env);
    bash(env, "ls");
    appendFileSync(join(toolLogDir("skill-check", env), `${SID}.incomplete`), `${line()}\n`);
    const r = stop(env);
    assert.equal(r.status, 0);
    const [v] = verdictOf(env);
    assert.equal(v.verdict === "unchecked" ? v.uncheckedReason : v.verdict, want);
    assert.deepEqual(ofKind(records(env, SID), "block"), []);
  }
});

test("completeness: no prompt line for this turn (start evicted or never written) → turn-start-missing", () => {
  const { env } = cbox();
  ups(env);
  const dir = toolLogDir("skill-check", env);
  // The pruned-oldest-segment case: the current file no longer holds this turn's prompt line.
  writeFileSync(join(dir, `${SID}.jsonl`), "");
  bash(env, "ls");
  stop(env);
  assert.equal(verdictOf(env)[0].uncheckedReason, "turn-start-missing");
});

test("completeness: a fail-shaped turn with a truncated call → record-truncated; an unknown mcp__jam__ call → reply-shape-unknown", () => {
  {
    const { env } = cbox();
    ups(env);
    bash(env, "ls");
    call(env, "Bash", { command: "cat big" }, "x".repeat(30_000));
    stop(env);
    assert.equal(verdictOf(env)[0].uncheckedReason, "record-truncated");
  }
  {
    const { env } = cbox();
    ups(env);
    bash(env, "ls");
    call(env, "mcp__jam__jam_send", { text: "hi" }, "sent");
    stop(env);
    assert.equal(verdictOf(env)[0].uncheckedReason, "reply-shape-unknown");
  }
  {
    const { env } = cbox();
    ups(env);
    call(env, "mcp__jam__jam_send", { text: "hi" }, "sent");
    stop(env, { last_assistant_message: "Skills: none" });
    assert.equal(verdictOf(env)[0].verdict, "pass-none", "not fail-shaped: the check does not apply");
  }
});

test("skill load (SC-011): plain one-file reads whose result shows name: are invocations; everything else is work", () => {
  const cases = [
    [["cat /x/research/SKILL.md", SKILL_MD], [{ name: "research", via: "shell-read" }], 0],
    [["sed -n '1,200p' '/x/research/SKILL.md'", SKILL_MD], [{ name: "research", via: "shell-read" }], 0],
    [["ls /x/research/SKILL.md", "/x/research/SKILL.md"], [], 1],
    [["test -f /x/research/SKILL.md", ""], [], 1],
    [["cat /x/research/SKILL.md", "cat: /x/research/SKILL.md: No such file or directory"], [], 1],
    [["cat /x/research/SKILL.md | head", SKILL_MD], [], 1],
    [["echo /x/research/SKILL.md", "/x/research/SKILL.md"], [], 1],
    [["sed -n '50,60p' /x/research/SKILL.md", "some body text\nmore"], [], 1],
  ];
  for (const [[command, response], invoked, work] of cases) {
    const { env } = cbox();
    ups(env);
    bash(env, command, response);
    stop(env);
    const [v] = verdictOf(env);
    assert.deepEqual([v.invoked, v.work], [invoked, work], command);
  }
  const { env } = cbox();
  ups(env);
  call(env, "Bash", { command: "cat /x/research/SKILL.md" }, SKILL_MD + "y".repeat(30_000));
  stop(env, { last_assistant_message: "Skills: research" });
  const [v] = verdictOf(env);
  assert.deepEqual([v.invoked, v.work], [[], 1], "a truncated read");
});

test("with CODEX_DETECTORS_CONFIRMED false, a Codex fail in block mode writes a verdict, no block record, and exits 0", () => {
  const { env } = cbox({ config: { mode: "block" } });
  ups(env);
  bash(env, "ls");
  const r = stop(env);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  assert.equal(verdictOf(env)[0].verdict, "fail");
  assert.deepEqual(ofKind(records(env, SID), "block"), []);
});

test("block on Codex, once confirmed: the block record is written and the answer prints as exit 2 with the reason on stderr, empty stdout", async () => {
  const { env } = cbox({ config: { mode: "block" } });
  ups(env);
  bash(env, "ls");
  const out = await stopHandle({ ...STOP1, last_assistant_message: "Done." }, { env, codexDetectorsConfirmed: true });
  assert.equal(out.decision, "block");
  assert.deepEqual(codexAnswer("Stop", out), { stdout: "", stderr: blockReason(1), code: 2 });
  assert.equal(ofKind(records(env, SID), "block").length, 1);
});

test("off (SC-009): all four entries, under the file switch and the env switch, print and write nothing and move nothing to the Trash; inject mode records nothing in the tool log either", () => {
  for (const [config, extra] of [[{ mode: "off" }, {}], [undefined, { SKILL_CHECK: "off" }], [undefined, { SKILL_CHECK_MODE: "off" }], [{ mode: "inject" }, {}]]) {
    const { env: e0 } = cbox({ config });
    const env = { ...e0, ...extra };
    const what = JSON.stringify({ config, extra });
    const trash = join(env.HOME, ".Trash");
    mkdirSync(trash, { recursive: true });
    // An old tool-log file and a failing-write setup, so cleanup or an .incomplete marker would show.
    const dir = toolLogDir("skill-check", env);
    mkdirSync(dir, { recursive: true });
    const old = join(dir, "old-session.jsonl");
    writeFileSync(old, "{}\n");
    utimesSync(old, new Date(Date.now() - 30 * 86_400_000), new Date(Date.now() - 30 * 86_400_000));
    const before = walkFiles(stateRoot(env)).sort();
    const post = runHook("codex-tool-log", { ...POST, session_id: SID }, env);
    const start = runHook("codex-tool-log", { session_id: SID, hook_event_name: "SessionStart", source: "startup" }, env);
    for (const r of [post, start]) assert.deepEqual([r.status, r.stdout], [0, ""], what);
    assert.deepEqual(walkFiles(stateRoot(env)).sort(), before, `${what}: recorder wrote or moved something`);
    assert.deepEqual(walkFiles(trash), [], `${what}: moved to the Trash`);
    assert.deepEqual(errorsLog(env), [], what);
    if (config?.mode === "inject") continue;
    const u = ups(env);
    const s = stop(env);
    for (const r of [u, s]) assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], what);
    assert.deepEqual(walkFiles(stateRoot(env)).sort(), before, `${what}: a hook wrote something`);
  }
});

test("recorder in observe mode: records PostToolUse; SessionStart cleans old logs to the Trash; never prints", () => {
  const { env } = cbox();
  const trash = join(env.HOME, ".Trash");
  mkdirSync(trash, { recursive: true });
  const r = runHook("codex-tool-log", { ...POST, session_id: SID }, env);
  assert.deepEqual([r.status, r.stdout], [0, ""]);
  assert.equal(readFileSync(join(toolLogDir("skill-check", env), `${SID}.jsonl`), "utf8").trim().split("\n").length, 1);
  const old = join(toolLogDir("skill-check", env), "old-session.jsonl");
  writeFileSync(old, "{}\n");
  utimesSync(old, new Date(Date.now() - 30 * 86_400_000), new Date(Date.now() - 30 * 86_400_000));
  assert.deepEqual(runHook("codex-tool-log", { session_id: SID, hook_event_name: "SessionStart" }, env).stdout, "");
  assert.equal(existsSync(old), false);
  assert.equal(walkFiles(trash).length, 1);
});

test("recorder under Claude's env (no PLUGIN_ROOT) writes nothing", () => {
  const { env } = box();
  const r = runHook("codex-tool-log", { ...POST, session_id: SID }, { ...env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.deepEqual([r.status, r.stdout], [0, ""]);
  assert.deepEqual(walkFiles(stateRoot(env)), []);
});

test("recorder fault inputs exit 0 and print nothing", () => {
  const { env } = cbox();
  for (const raw of ["", "{not json", "[]"]) {
    const r = runHook("codex-tool-log", raw, env);
    assert.deepEqual([r.status, r.stdout], [0, ""], raw);
  }
});

test("manifests: .codex-plugin matches the Claude manifest's name, version and description and points at hooks.codex.json", () => {
  const claude = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  const codex = JSON.parse(readFileSync(join(ROOT, ".codex-plugin", "plugin.json"), "utf8"));
  assert.deepEqual(codex, { name: claude.name, version: claude.version, description: claude.description, hooks: "./hooks/hooks.codex.json" });
});

test("hooks.codex.json is hooks.json plus exactly the declared Codex-only entries; neither Claude file names the recorder", () => {
  const claude = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")).hooks;
  const codex = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.codex.json"), "utf8")).hooks;
  const declared = JSON.parse(readFileSync(join(ROOT, "hooks", "codex-only-entries.json"), "utf8"));
  assert.deepEqual(declared, [
    { event: "PostToolUse", matcher: "*", command: 'node "${PLUGIN_ROOT}/hooks/codex-tool-log.mjs"' },
    { event: "SessionStart", matcher: "*", command: 'node "${PLUGIN_ROOT}/hooks/codex-tool-log.mjs"' },
  ]);
  for (const [event, groups] of Object.entries(claude)) assert.deepEqual(codex[event].slice(0, groups.length), groups, event);
  for (const d of declared) assert.ok(codex[d.event].some((g) => g.matcher === d.matcher && g.hooks.some((h) => h.command === d.command)), d.event);
  for (const f of [".claude-plugin/plugin.json", "hooks/hooks.json"]) assert.equal(readFileSync(join(ROOT, f), "utf8").includes("codex-tool-log"), false, f);
});
