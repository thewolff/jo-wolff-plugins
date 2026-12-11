// harness.mjs — which harness ran this hook, and the Codex differences a plugin's hook reads
// through. COPIED into each plugin that needs it (plan D10), like hook-runner.mjs: plugin-kit holds
// the source, output-types and ctx-watch hold copies, and test/harness.test.mjs fails when a copy
// differs.
//
// Pinned to codex-cli 0.175.0 (fixtures: test/fixtures/codex-0.175.0-run2/) and Claude Code
// 2.1.345 (test/fixtures/claude-2.1.345-plugin-root/).
//
//   harnessOf(env)                 "codex" when PLUGIN_ROOT is set for the hook process (Codex sets it
//                                  on every event; Claude Code sets only CLAUDE_PLUGIN_ROOT, live
//                                  control in the Claude fixtures), "claude" when only
//                                  CLAUDE_PLUGIN_ROOT is, else "unknown". Never reads the payload.
//   shellCommand(payload)          the shell command of a Bash call, either harness, or null
//   filesTouched(payload)          every path an apply_patch (Codex) or Edit/Write/MultiEdit/
//                                  NotebookEdit (Claude) call names, in order, or null
//   lastAssistantMessage(payload, env, readTranscript)
//                                  Codex: payload.last_assistant_message; otherwise whatever the
//                                  plugin's own transcript reader returns, unchanged
//   codexOutput(event, output)     the output with every field Codex 0.175.0 does not support removed
//   recordToolCall / recordPrompt  the Codex tool log's writers (one append per call)
//   toolHistory / promptHistory    its readers; null when there is no readable log
//   cleanToolLogs                  moves log files idle for more than 7 days to the Trash
//
// The tool log, Codex only (plan U3): ${XDG_STATE_HOME:-~/.local/state}/<plugin>/codex-tools/,
// one current file per session, `<session_id>.jsonl`, plus rotated segments
// `<session_id>.<stamp>.jsonl`. A writer appends one line with one O_APPEND write and never
// rewrites a file. When the current file has reached the cap, the writer renames it to a segment
// name no other writer can choose (time, pid and random bytes), so a rename never replaces a file
// and a second writer that saw the same full file renames only the newer, smaller one. Rotated
// segments are pruned newest-first past the first one that brings their total to the cap, so at
// least one cap of rotated history is kept beside the current file; older history is lost, and
// that loss is the only loss. Readers read segments oldest first, then the current file, skip any
// line that does not parse, and keep the first line for each id, so a retried hook or two
// writers racing on one id yield one record.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

/** output-types' RECORD_MAX_CHARS (plugins/output-types/lib/receipts.mjs): input and response together. */
export const LOG_MAX_CHARS = 24_000;
/** A current file at or past this size is rotated before the next append. */
export const SEGMENT_MAX_BYTES = 1024 * 1024;
export const LOG_RETENTION_DAYS = 7;
const SESSION_ID = /^[A-Za-z0-9-]+$/;

export function harnessOf(env = process.env) {
  if (!env || typeof env !== "object") return "unknown";
  if (typeof env.PLUGIN_ROOT === "string" && env.PLUGIN_ROOT !== "") return "codex";
  if (typeof env.CLAUDE_PLUGIN_ROOT === "string" && env.CLAUDE_PLUGIN_ROOT !== "") return "claude";
  return "unknown";
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function shellCommand(payload) {
  if (!isObject(payload) || payload.tool_name !== "Bash" || !isObject(payload.tool_input)) return null;
  return typeof payload.tool_input.command === "string" ? payload.tool_input.command : null;
}

const PATCH_PATH = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;

export function filesTouched(payload) {
  if (!isObject(payload) || !isObject(payload.tool_input)) return null;
  const input = payload.tool_input;
  switch (payload.tool_name) {
    case "apply_patch": {
      if (typeof input.command !== "string") return null;
      const paths = [];
      for (const line of input.command.split("\n")) {
        const m = PATCH_PATH.exec(line.trimEnd());
        if (m && !paths.includes(m[1])) paths.push(m[1]);
      }
      return paths;
    }
    case "Edit":
    case "Write":
    case "MultiEdit":
      return typeof input.file_path === "string" ? [input.file_path] : null;
    case "NotebookEdit":
      return typeof input.notebook_path === "string" ? [input.notebook_path] : null;
    default:
      return null;
  }
}

export function lastAssistantMessage(payload, env, readTranscript) {
  if (harnessOf(env) === "codex") return isObject(payload) && typeof payload.last_assistant_message === "string" ? payload.last_assistant_message : null;
  return readTranscript(payload);
}

// What Codex 0.175.0 accepts per event, from openai/codex rust-v0.175.0
// codex-rs/hooks/schema/generated/*.command.output.schema.json (every schema
// additionalProperties: false), less what its hooks docs mark parsed-but-unsupported (plan F8):
// `continue`, `stopReason`, `suppressOutput`, `decision: "approve"`, `permissionDecision: "ask"`.
// An event with no output schema (SessionEnd, PreModelRequest, PostModelRequest) takes no output.
const OUTPUT = {
  PreToolUse: { top: ["systemMessage", "decision", "reason", "hookSpecificOutput"], specific: ["hookEventName", "additionalContext", "permissionDecision", "permissionDecisionReason", "updatedInput"] },
  PostToolUse: { top: ["systemMessage", "decision", "reason", "hookSpecificOutput"], specific: ["hookEventName", "additionalContext", "updatedMCPToolOutput"] },
  UserPromptSubmit: { top: ["systemMessage", "decision", "reason", "hookSpecificOutput"], specific: ["hookEventName", "additionalContext"] },
  SessionStart: { top: ["systemMessage", "hookSpecificOutput"], specific: ["hookEventName", "additionalContext"] },
  SubagentStart: { top: ["systemMessage", "hookSpecificOutput"], specific: ["hookEventName", "additionalContext"] },
  Stop: { top: ["systemMessage", "decision", "reason"], specific: [] },
  SubagentStop: { top: ["systemMessage", "decision", "reason"], specific: [] },
  PreCompact: { top: ["systemMessage"], specific: [] },
  PostCompact: { top: ["systemMessage"], specific: [] },
  PermissionRequest: { top: ["systemMessage", "hookSpecificOutput"], specific: ["hookEventName", "decision"] },
  Interrupt: { top: ["systemMessage"], specific: [] },
};
const DECISIONS = { PreToolUse: ["block"], PostToolUse: ["block"], UserPromptSubmit: ["block"], Stop: ["block"], SubagentStop: ["block"] };

/** The output with the fields Codex does not support removed; null when nothing is left. */
export function codexOutput(event, output) {
  const allowed = OUTPUT[event];
  if (!allowed || !isObject(output)) return null;
  const out = {};
  for (const key of allowed.top) if (key in output) out[key] = output[key];
  if ("decision" in out && !(DECISIONS[event] ?? []).includes(out.decision)) delete out.decision;
  if ("hookSpecificOutput" in out) {
    const hso = isObject(out.hookSpecificOutput) ? out.hookSpecificOutput : {};
    const kept = Object.fromEntries(Object.entries(hso).filter(([k]) => allowed.specific.includes(k)));
    if (kept.permissionDecision !== undefined && !["allow", "deny"].includes(kept.permissionDecision)) {
      delete kept.permissionDecision;
      delete kept.permissionDecisionReason;
    }
    if (Object.keys(kept).some((k) => k !== "hookEventName")) out.hookSpecificOutput = kept;
    else delete out.hookSpecificOutput;
  }
  return Object.keys(out).length ? out : null;
}

// ---- the tool log ----

export function toolLogDir(plugin, env = process.env) {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  return join(state, plugin, "codex-tools");
}

/** Tool response as text: a string, an MCP result's text parts, a Claude Bash result's stdout and stderr, or its JSON. */
export function responseText(r) {
  if (r === undefined || r === null) return "";
  if (typeof r === "string") return r;
  if (isObject(r) && Array.isArray(r.content)) return r.content.filter((c) => isObject(c) && typeof c.text === "string").map((c) => c.text).join("\n");
  if (isObject(r) && (typeof r.stdout === "string" || typeof r.stderr === "string")) return [r.stdout, r.stderr].filter((s) => typeof s === "string" && s !== "").join("\n");
  return JSON.stringify(r);
}

/**
 * A rotated segment's name: `<session>.<wall ms, 15 digits>-<monotonic ns, 20 digits>-<pid>-<6
 * random bytes>.jsonl`. Sorted as text it is time order: the wall clock across reboots, the
 * system-wide monotonic clock between two renames in the same millisecond. pid and random bytes
 * make it a name no other writer can pick.
 */
const SEGMENT = /^(.+)\.(\d{15}-\d{20}-\d+-[0-9a-f]{12})\.jsonl$/;
const segmentName = (sessionId) =>
  `${sessionId}.${String(Date.now()).padStart(15, "0")}-${String(process.hrtime.bigint()).padStart(20, "0")}-${process.pid}-${randomBytes(6).toString("hex")}.jsonl`;

/** The session's rotated segments, oldest first. */
function segments(dir, sessionId) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  return names
    .map((n) => [n, SEGMENT.exec(n)])
    .filter(([, m]) => m && m[1] === sessionId)
    .sort(([, a], [, b]) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0))
    .map(([n]) => join(dir, n));
}

function appendLine(plugin, sessionId, line, { env, maxBytes, beforeRotate }) {
  const dir = toolLogDir(plugin, env);
  mkdirSync(dir, { recursive: true });
  const current = join(dir, `${sessionId}.jsonl`);
  let size = 0;
  try { size = statSync(current).size; } catch { /* no current file yet */ }
  if (size >= maxBytes) {
    beforeRotate?.();
    // A name no other writer can pick, so this rename never replaces a file. A writer that saw the
    // same full file and renames second moves only the newer current file, losing nothing.
    try {
      renameSync(current, join(dir, segmentName(sessionId)));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    prune(dir, sessionId, maxBytes);
  }
  appendFileSync(current, `${JSON.stringify(line)}\n`, { flag: "a" });
}

/** Keep rotated segments newest-first up to and including the one that brings their total to `maxBytes`; remove the older ones. */
function prune(dir, sessionId, maxBytes) {
  let kept = 0;
  for (const f of segments(dir, sessionId).reverse()) {
    if (kept >= maxBytes) unlinkQuiet(f);
    else {
      try { kept += statSync(f).size; } catch { /* removed by another writer's prune */ }
    }
  }
}

/**
 * Append one PostToolUse call to the plugin's Codex tool log. Writes nothing for a session id
 * that is not [A-Za-z0-9-]+ or a payload that is not a tool call. Throws on a write fault (the
 * hook runner logs it and exits 0).
 */
export function recordToolCall(plugin, payload, { env = process.env, now = Date.now(), maxBytes = SEGMENT_MAX_BYTES, beforeRotate } = {}) {
  if (!isObject(payload) || typeof payload.session_id !== "string" || !SESSION_ID.test(payload.session_id)) return false;
  if (typeof payload.tool_name !== "string" || typeof payload.tool_use_id !== "string") return false;
  let input = payload.tool_input ?? null;
  let response = responseText(payload.tool_response);
  const inputText = JSON.stringify(input) ?? "null";
  let truncated = false;
  if (inputText.length + response.length > LOG_MAX_CHARS) {
    truncated = true;
    if (inputText.length > LOG_MAX_CHARS) {
      input = inputText.slice(0, LOG_MAX_CHARS);
      response = "";
    } else response = response.slice(0, LOG_MAX_CHARS - inputText.length);
  }
  const line = {
    ts: new Date(now).toISOString(),
    session_id: payload.session_id,
    turn_id: typeof payload.turn_id === "string" ? payload.turn_id : null,
    tool_use_id: payload.tool_use_id,
    tool_name: payload.tool_name,
    tool_input: input,
    tool_response: response,
    ...(truncated ? { truncated: true } : {}),
  };
  appendLine(plugin, payload.session_id, line, { env, maxBytes, beforeRotate });
  return true;
}

/** Append one user prompt (UserPromptSubmit) to the plugin's Codex tool log. */
export function recordPrompt(plugin, payload, { env = process.env, now = Date.now(), maxBytes = SEGMENT_MAX_BYTES } = {}) {
  if (!isObject(payload) || typeof payload.session_id !== "string" || !SESSION_ID.test(payload.session_id)) return false;
  if (typeof payload.prompt !== "string" || typeof payload.turn_id !== "string") return false;
  const prompt = payload.prompt.length > LOG_MAX_CHARS ? payload.prompt.slice(0, LOG_MAX_CHARS) : payload.prompt;
  const line = {
    kind: "prompt",
    ts: new Date(now).toISOString(),
    session_id: payload.session_id,
    turn_id: payload.turn_id,
    prompt,
    ...(prompt.length < payload.prompt.length ? { truncated: true } : {}),
  };
  appendLine(plugin, payload.session_id, line, { env, maxBytes });
  return true;
}

/** The session's log lines, oldest segment first; null when no file is readable. */
function readLines(plugin, sessionId, env) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return null;
  const dir = toolLogDir(plugin, env);
  const files = [...segments(dir, sessionId), join(dir, `${sessionId}.jsonl`)];
  const lines = [];
  let readable = false;
  for (const f of files) {
    let text;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    readable = true;
    for (const raw of text.split("\n")) {
      if (!raw) continue;
      try {
        const v = JSON.parse(raw);
        if (isObject(v)) lines.push(v);
      } catch { /* a line that does not parse is skipped */ }
    }
  }
  return readable ? lines : null;
}

const MCP = /^mcp__(.+?)__(.+)$/;

/**
 * The session's recorded tool calls, oldest first, one per tool_use_id, normalised. `turnId`
 * keeps only that turn's calls. null when the log is missing or unreadable.
 */
export function toolHistory(plugin, sessionId, { env = process.env, turnId } = {}) {
  const lines = readLines(plugin, sessionId, env);
  if (!lines) return null;
  const seen = new Set();
  const out = [];
  for (const l of lines) {
    if (l.kind === "prompt" || typeof l.tool_use_id !== "string" || typeof l.tool_name !== "string") continue;
    if (seen.has(l.tool_use_id)) continue;
    seen.add(l.tool_use_id);
    if (turnId !== undefined && l.turn_id !== turnId) continue;
    const mcp = MCP.exec(l.tool_name);
    out.push({
      tool_name: l.tool_name,
      tool_input: l.tool_input ?? null,
      response_text: typeof l.tool_response === "string" ? l.tool_response : "",
      tool_use_id: l.tool_use_id,
      turn_id: l.turn_id ?? null,
      is_mcp: Boolean(mcp),
      mcp_server: mcp ? mcp[1] : null,
      truncated: l.truncated === true,
    });
  }
  return out;
}

/** The session's recorded user prompts, oldest first, one per turn_id. null when no log is readable. */
export function promptHistory(plugin, sessionId, { env = process.env } = {}) {
  const lines = readLines(plugin, sessionId, env);
  if (!lines) return null;
  const seen = new Set();
  const out = [];
  for (const l of lines) {
    if (l.kind !== "prompt" || typeof l.turn_id !== "string" || typeof l.prompt !== "string" || seen.has(l.turn_id)) continue;
    seen.add(l.turn_id);
    out.push({ turn_id: l.turn_id, prompt: l.prompt, ts: l.ts ?? null });
  }
  return out;
}

/**
 * Move to the Trash every file in the plugin's tool-log folder last written more than `days`
 * days ago. The Trash is ~/.Trash (macOS); where it does not exist nothing is moved. Returns the
 * names moved. Throws only on a fault other than a file vanishing under it.
 */
export function cleanToolLogs(plugin, { env = process.env, now = Date.now(), days = LOG_RETENTION_DAYS } = {}) {
  const dir = toolLogDir(plugin, env);
  const trash = join(env.HOME || homedir(), ".Trash");
  if (!existsSync(dir) || !existsSync(trash)) return [];
  const moved = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    const f = join(dir, name);
    let st;
    try { st = statSync(f); } catch { continue; }
    if (!st.isFile() || now - st.mtimeMs <= days * 86_400_000) continue;
    try {
      renameSync(f, join(trash, `${plugin}-codex-tools-${name}-${now}-${randomBytes(3).toString("hex")}`));
      moved.push(name);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return moved;
}

/** Remove a file, ignoring one already gone. */
function unlinkQuiet(f) {
  try { unlinkSync(f); } catch (e) { if (e.code !== "ENOENT") throw e; }
}
