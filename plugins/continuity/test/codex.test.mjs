// test/codex.test.mjs — continuity under Codex (plan U5): the Stop ask is exit 2 with the reason on
// stderr, the only continuation Codex applies (plugin-kit fixtures stop-block/007, stop-exit2/007);
// PreCompact answers with the shape Codex applies there, a JSON systemMessage or nothing (fixture
// compact/011, hook status Completed), never Claude Code's plain-text summary instructions; and
// a compact-source SessionStart (fixture compact-2/024, source "compact") restores the snapshot.
// Spawned hooks in the sandbox of ./helpers.mjs. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SUMMARY_INSTRUCTIONS } from "../hooks/pre-compact.mjs";
import { box, input, spawnHook } from "./helpers.mjs";

const RECORDS = join(import.meta.dirname, "..", "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records");
const rec = (rel) => JSON.parse(readFileSync(join(RECORDS, rel), "utf8"));
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
const reply = (tokens) => ({ type: "assistant", isSidechain: false, message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 2, cache_creation_input_tokens: 998, cache_read_input_tokens: tokens - 1000, output_tokens: 5 } } });
const turn = (tokens) => [{ type: "user", message: { role: "user", content: "carry on" } }, reply(tokens)];

test("Codex Stop: the handoff ask is exit 2 with the reason on stderr; a stop already continued is not asked again", () => {
  const b = box();
  try {
    b.writeTranscript([...turn(125_000), ...turn(180_000)]);
    const r = spawnHook(b, "stop.mjs", input("Stop", b, { stop_hook_active: false }), { env: CODEX });
    assert.deepEqual([r.status, r.stdout], [2, ""]);
    assert.match(r.stderr, /180,000 tokens.*\/continuity:handoff/);
    const again = spawnHook(b, "stop.mjs", input("Stop", b, { session_id: "s2", stop_hook_active: true }), { env: CODEX });
    assert.deepEqual([again.status, again.stdout, again.stderr], [0, "", ""]);
  } finally {
    b.release();
  }
});

test("Codex PreCompact (captured payload): the answer is JSON or nothing, never the plain-text summary instructions; Claude Code still gets them", () => {
  const b = box();
  try {
    const payload = { ...rec("compact/011-PreCompact-claude-root.json").payload, cwd: b.work, transcript_path: b.transcript, session_id: "s-test" };
    b.writeTranscript(turn(10_000));
    const codex = spawnHook(b, "pre-compact.mjs", payload, { env: CODEX });
    assert.equal(codex.status, 0);
    assert.ok(!codex.stdout.includes("Instructions from the continuity plugin"), codex.stdout);
    assert.ok(codex.stdout === "" || typeof codex.json?.systemMessage === "string", codex.stdout);
    const claude = spawnHook(b, "pre-compact.mjs", { ...payload, session_id: "s-claude" }, { env: { CLAUDE_PLUGIN_ROOT: "<plugin-root>" } });
    assert.equal(claude.stdout, SUMMARY_INSTRUCTIONS);
  } finally {
    b.release();
  }
});

test("Codex compaction: a PreCompact snapshot is restored at the captured compact-source SessionStart", () => {
  const b = box();
  try {
    b.writeTranscript(turn(10_000));
    const pre = { ...rec("compact/011-PreCompact-claude-root.json").payload, cwd: b.work, transcript_path: b.transcript, session_id: "s-codex" };
    assert.equal(spawnHook(b, "pre-compact.mjs", pre, { env: CODEX }).status, 0);
    const start = rec("compact-2/024-SessionStart-absolute.json").payload;
    assert.equal(start.source, "compact");
    const r = spawnHook(b, "session-start.mjs", { ...start, cwd: b.work, transcript_path: b.transcript, session_id: "s-codex" }, { env: CODEX });
    assert.equal(r.status, 0);
    assert.match(r.json.hookSpecificOutput.additionalContext, /Session state \(auto-captured before compaction\)/);
  } finally {
    b.release();
  }
});
