// test/codex.test.mjs — brb under Codex (plan U5, manager's ruling on the part 4 gap): the
// Codex-only tool-log recorder, tool-less stops counted from that log (Codex's transcript has no
// tool_use rows), and every Stop answer that continues the turn printed as exit 2 with the reason
// on stderr, the shape Codex 0.175.0 applies (plugin-kit fixtures stop-block/007, stop-exit2/007).
// Spawned hooks, a sandbox home, the captured Codex turn. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { countToolUses } from "../lib/stop-core.mjs";
import { keepWorkingReason } from "../lib/text.mjs";
import { box, promptInput, runHook, stopInput } from "./helpers.mjs";

const RUN2 = join(import.meta.dirname, "..", "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records");
const mainRec = (n) => JSON.parse(readFileSync(join(RUN2, "main", readdirSync(join(RUN2, "main")).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))), "utf8"));
const CODEX_TRANSCRIPT = join(RUN2, "main", "041-Stop-claude-root.transcript.jsonl");
const CALLS = ["009", "015", "026", "031", "037"]; // the captured turn's five tool calls
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
const codex = (b, name, payload) => runHook(b, name, payload, { env: CODEX });
const record = (b, n, over = {}) => codex(b, "codex-tool-log", { ...mainRec(n).payload, session_id: "s1", ...over });
const awayRecord = (b) => JSON.parse(b.read(join(b.stateDir("s1"), "away.json")));

test("why: brb's transcript counter finds no calls in the captured Codex turn that made five", () => {
  assert.deepEqual(countToolUses(CODEX_TRANSCRIPT, 0), { count: 0, lines: 43 });
});

test("recorder: the five captured PostToolUse calls land in brb's Codex tool log; nothing is printed", () => {
  const b = box();
  try {
    for (const n of CALLS) assert.deepEqual([record(b, n).status, record(b, n).stdout], [0, ""]);
    const log = readFileSync(join(b.env.XDG_STATE_HOME, "brb", "codex-tools", "s1.jsonl"), "utf8").trim().split("\n");
    assert.equal(new Set(log.map((l) => JSON.parse(l).tool_use_id)).size, 5);
  } finally {
    b.release();
  }
});

test("away on Codex: the captured 5-call turn between two stops is counted as working, tool-less stops are counted from the log, and keep-working is exit 2", () => {
  const b = box();
  try {
    copyFileSync(CODEX_TRANSCRIPT, b.transcript);
    codex(b, "user-prompt-submit", promptInput(b, "brb"));
    const s1 = codex(b, "stop", stopInput(b, { last_assistant_message: "## Needs you\n- a" }));
    assert.equal(s1.status, 2, s1.stdout);
    // The captured turn's five calls, then a stop: not tool-less.
    for (const n of CALLS) record(b, n);
    const s2 = codex(b, "stop", stopInput(b, { last_assistant_message: "## Needs you\n- b" }));
    assert.equal(awayRecord(b).toolLessStops, 0, "the five calls were not counted");
    assert.deepEqual([s2.status, s2.stdout], [2, ""]);
    assert.match(s2.stderr, /moved to the digest|Keep working/);
    // No call since: tool-less one, then two → released, as a JSON systemMessage and exit 0.
    codex(b, "stop", stopInput(b, { last_assistant_message: "## Needs you\n- c" }));
    assert.equal(awayRecord(b).toolLessStops, 1);
    const s4 = codex(b, "stop", stopInput(b, { last_assistant_message: "## Needs you\n- d" }));
    assert.equal(awayRecord(b).toolLessStops, 2);
    assert.equal(s4.status, 0);
    assert.match(s4.json.systemMessage, /stops with no tool calls between them; letting the agent stop/);
    // One more call resets the count.
    record(b, "009", { tool_use_id: "exec-another" });
    const s5 = codex(b, "stop", stopInput(b, { last_assistant_message: "## Needs you\n- e" }));
    assert.equal(awayRecord(b).toolLessStops, 0);
    assert.equal(s5.status, 2);
  } finally {
    b.release();
  }
});

test("away on Codex, keep working: Claude Code's Stop additionalContext answer is exit 2 with the same text on stderr", () => {
  const b = box();
  try {
    codex(b, "user-prompt-submit", promptInput(b, "brb"));
    for (const n of CALLS) record(b, n);
    const s1 = codex(b, "stop", stopInput(b, { last_assistant_message: "Done the first item." }));
    assert.deepEqual([s1.status, s1.stdout, s1.stderr], [2, "", keepWorkingReason(0)]);
  } finally {
    b.release();
  }
});

test("on Codex the UserPromptSubmit answer carries no field Codex rejects (suppressOriginalPrompt)", () => {
  const b = box();
  try {
    // `brb` itself is answered with a block (the away notice); Codex applies a UserPromptSubmit block.
    const r = codex(b, "user-prompt-submit", promptInput(b, "brb"));
    assert.equal(r.status, 0);
    assert.equal(r.json.decision, "block");
    assert.ok(!r.stdout.includes("suppressOriginalPrompt"), r.stdout);
    const c = box();
    try {
      assert.equal(runHook(c, "user-prompt-submit", promptInput(c, "brb")).json.hookSpecificOutput.suppressOriginalPrompt, true);
    } finally {
      c.release();
    }
  } finally {
    b.release();
  }
});

test("under Claude Code nothing changes: no recorder line, keep-working is Stop additionalContext on stdout", () => {
  const b = box();
  try {
    runHook(b, "user-prompt-submit", promptInput(b, "brb"));
    runHook(b, "codex-tool-log", { ...mainRec("009").payload, session_id: "s1" });
    assert.equal(existsSync(join(b.env.XDG_STATE_HOME, "brb", "codex-tools")), false);
    b.writeTranscript([{ type: "user", message: { role: "user", content: "go" } }, { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] } }]);
    const s1 = runHook(b, "stop", stopInput(b, { last_assistant_message: "Done the first item." }));
    assert.equal(s1.status, 0);
    assert.equal(s1.json.hookSpecificOutput.additionalContext, keepWorkingReason(0));
  } finally {
    b.release();
  }
});
