// hooks/codex.test.mjs — paired-coding is held back from Codex (plan U6b; the gap is reported to the
// manager). Codex sends an MCP tool to PreToolUse as `mcp__<server>__<tool>` with no `mcp_server`
// provenance (fixture records/main/030), so the hook cannot tell this plugin's pair_* tools from a
// same-named tool of another server, and its calls carry `_meta.callId`/`sessionId`, never
// `claudecode/toolUseId` (fixture mcp/005). These tests pin that, on Codex, pairing cannot engage:
// the hook writes no binding for a Codex-named pair tool, and the server refuses the call as
// unbound before any verb runs. Nothing about the gate is weakened. Synthetic values only.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { callTool } from "../server/pair-server.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "paired-coding-hook.mjs");
const SID = "01a26348-0000-7000-8000-000000000001";
const CALL = "exec-11111111-2222-4333-8444-555555555555";

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "pc-codex-"));
  return { root, env: { ...process.env, HOME: root, PAIRED_CODING_STATE_DIR: join(root, "state"), PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" } };
}

test("a Codex-shaped pair_start (no claudecode/toolUseId, Codex's callId and sessionId) is refused as unbound before any verb runs", async () => {
  const { root, env } = sandbox();
  const r = await callTool({ name: "pair_start", arguments: {}, _meta: { callId: CALL, sessionId: SID, threadId: SID, "x-codex-turn-metadata": { session_id: SID, turn_id: "t" } } }, { env });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /not bound to a session/);
  assert.equal(existsSync(join(root, "state", "sessions")), false, "no session state was created");
});

test("the hook, given Codex's PreToolUse for a pair tool (mcp__<server>__pair_start, no mcp_server), writes no binding", () => {
  const { root, env } = sandbox();
  for (const server of ["pair", "paired-coding", "plugin_paired-coding_pair"]) {
    const input = { session_id: SID, turn_id: "t", cwd: root, hook_event_name: "PreToolUse", model: "m", permission_mode: "default", tool_name: `mcp__${server}__pair_start`, tool_input: {}, tool_use_id: CALL, transcript_path: join(root, "none.jsonl") };
    const h = spawnSync(process.execPath, [HOOK, "pre-tool-use"], { input: JSON.stringify(input), env, encoding: "utf8", timeout: 20_000 });
    assert.equal(h.status, 0, h.stderr);
  }
  const bindings = join(root, "state", "bindings");
  assert.deepEqual(existsSync(bindings) ? readdirSync(bindings) : [], []);
});
