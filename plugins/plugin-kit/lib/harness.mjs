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
//   codexAnswer / codexRunOptions  print an answer as Codex applies it: a Stop block is exit 2
//
// The tool log, Codex only (plan U3): ${XDG_STATE_HOME:-~/.local/state}/<plugin>/codex-tools/,
// one current file per session, `<session_id>.jsonl`, plus rotated segments
// `<session_id>.<stamp>.jsonl`. A writer appends one line with one O_APPEND write and never
// rewrites a file. When the current file has reached the cap, the writer renames it to a segment
// name no other writer can choose (time, pid and random bytes), so a rename never replaces a file
// and a second writer that saw the same full file renames only the newer, smaller one. Segments
// are ordered by the `ts` of their first line, never by name or mtime: a writer that chose its
// name earlier can rename later (R16), and a late write into a rotated segment changes its mtime
// but not its first line (Jo's decision). A writer whose file was rotated or pruned between its
// open and its write also appends the line to the current file. Rotated
// segments are pruned newest-first past the first one that brings their total to the cap, so at
// least one cap of rotated history is kept beside the current file; older history is lost, and
// that loss is the only loss. Readers read the current file first and list the segments after
// it, so a rotation between the two moves lines into a segment the reader then finds (R17); they
// return segment lines oldest first, then the current file's, skip any line that does not parse,
// and keep the first line for each id, so a retried hook or two writers racing on one id yield
// one record.
//
// Disk bound (R20, manager's revised ruling): every serialized line, JSON plus newline in UTF-8,
// is at most LINE_MAX_BYTES (32 KiB): id and name fields over 256 characters become a prefix plus
// hash (240 characters) and the
// response, input or prompt is shortened until the line fits, marked truncated; a line is never
// written whole past the maximum. Each writer decides on its own whether the file is full, so N
// writers that all decide under the cap at once each append one line: a file passes
// SEGMENT_MAX_BYTES by at most (concurrent writers x LINE_MAX_BYTES), and rotation keeps at most
// one cap plus one such file of rotated history. An exact bound would need a cross-process lock,
// which this design rules out.
//
// The log records what Jo types (ctx-watch's prompts), so its folder is 0700 and its files 0600
// whatever the umask (manager's ruling).

import { chmodSync, closeSync, existsSync, fchmodSync, fstatSync, mkdirSync, readSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

/** output-types' RECORD_MAX_CHARS (plugins/output-types/lib/receipts.mjs): input and response together. */
export const LOG_MAX_CHARS = 24_000;
/** The most bytes one serialized log line (JSON plus newline, UTF-8) may take; see "Disk bound". */
export const LINE_MAX_BYTES = 32 * 1024;
/**
 * A current file at or past this size is rotated before the next append. Concurrent writers can
 * pass it by at most (writers x LINE_MAX_BYTES); see "Disk bound" above.
 */
export const SEGMENT_MAX_BYTES = 1024 * 1024;
export const LOG_RETENTION_DAYS = 7;
// A session id names a file, so it is bounded as well as restricted.
const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;
/** An id or name field (tool_use_id, turn_id, tool_name) longer than this is cut to a prefix plus hash, and the line marked truncated. */
const FIELD_MAX_CHARS = 256;
/** How many times a line whose file was pruned under it is written again (R16 follow-up). */
const WRITE_TRIES = 3;

const lineBytes = (line) => Buffer.byteLength(`${JSON.stringify(line)}\n`);
// An over-long id or name keeps its first 200 characters and the first 32 hex characters of the
// whole value's SHA-256, so two values sharing a prefix stay distinct and a retry of one still
// matches itself (R20 follow-up); 240 characters in all.
const cutField = (v) => (typeof v === "string" && v.length > FIELD_MAX_CHARS ? `${v.slice(0, 200)}~sha256:${createHash("sha256").update(v).digest("hex").slice(0, 32)}` : v);

/**
 * The line cut to at most LINE_MAX_BYTES serialized: id and name fields to FIELD_MAX_CHARS, then
 * each bulky field (`bulky`, in order) to the longest prefix with which the line fits, found by
 * binary search, or to "" when even that is too long. With every bulky field empty the rest is
 * bounded far below the maximum.
 */
function fitLine(line, bulky) {
  const out = { ...line };
  for (const k of ["tool_use_id", "turn_id", "tool_name"]) {
    if (k in out && cutField(out[k]) !== out[k]) {
      out[k] = cutField(out[k]);
      out.truncated = true;
    }
  }
  for (const k of bulky) {
    if (lineBytes(out) <= LINE_MAX_BYTES) break;
    out.truncated = true;
    const text = typeof out[k] === "string" ? out[k] : (JSON.stringify(out[k]) ?? "");
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (lineBytes({ ...out, [k]: text.slice(0, mid) }) <= LINE_MAX_BYTES) lo = mid;
      else hi = mid - 1;
    }
    out[k] = text.slice(0, lo);
  }
  return out;
}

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
  // Its hookSpecificOutput.decision is itself closed (additionalProperties: false); updatedInput
  // and updatedPermissions inside it are the tool's own shapes and pass through untouched (R19).
  PermissionRequest: { top: ["systemMessage", "hookSpecificOutput"], specific: ["hookEventName", "decision"] },
  Interrupt: { top: ["systemMessage"], specific: [] },
};
const PERMISSION_DECISION = ["behavior", "interrupt", "message", "updatedInput", "updatedPermissions"];
const DECISIONS = { PreToolUse: ["block"], PostToolUse: ["block"], UserPromptSubmit: ["block"], Stop: ["block"], SubagentStop: ["block"] };

/**
 * The one file a shell command reads, when the whole command is unambiguously a plain read of one
 * file: `cat|head|tail`, then only option words (`-n`, `-50`, `-n 20`), then one path; or
 * `sed -n <lines>p <path>`. Pagers and numberers (less, more, bat, nl) never count (Jo's decision).
 * Whether the read succeeded is the caller's to check against the call's own result. The path may be wrapped in single or double quotes. Anything
 * else (a comment, a chain or pipe, a substitution, a redirect, an echo, a second file) is null:
 * text that only might be a read is not one (AGENTS.md item 6, manager's ruling on R22/R24).
 */
export function plainFileRead(command) {
  if (typeof command !== "string") return null;
  const c = command.trim();
  if (/[;&|`$<>#\\\n(){}*?]/.test(c.replace(/'[^']*'|"[^"$`\\]*"/g, "''"))) return null;
  const path = String.raw`('[^']+'|"[^"$\`\\]+"|[^\s'"]+)`;
  const m = new RegExp(String.raw`^(?:(?:cat|head|tail)(?:\s+-[A-Za-z0-9]+(?:\s+\d+)?)*|sed\s+-n\s+'?\d+(?:,\d+)?p'?)\s+${path}$`).exec(c);
  return m ? m[1].replace(/^(['"])(.*)\1$/, "$2") : null;
}

/**
 * What a hook prints and how it exits on Codex, for its answer `out` to `event` (plan U5):
 * `{ stdout, stderr, code }`. A Stop or SubagentStop block, `decision: "block"` or (Stop having
 * no hookSpecificOutput on Codex) a continuation in `hookSpecificOutput.additionalContext`, is
 * exit 2 with the reason on stderr: Codex marks the JSON block Failed and does not continue the
 * turn, but continues it on exit 2 (fixtures stop-block/007 and stop-exit2/007). Any other answer
 * is codexOutput's JSON on stdout, exit 0, or nothing when nothing is left.
 */
export function codexAnswer(event, out) {
  if (isObject(out) && (event === "Stop" || event === "SubagentStop")) {
    const cont = isObject(out.hookSpecificOutput) ? out.hookSpecificOutput.additionalContext : undefined;
    const reason = out.decision === "block" ? out.reason : cont;
    if (typeof reason === "string" && reason) return { stdout: "", stderr: reason, code: 2 };
  }
  const kept = codexOutput(event, out);
  return { stdout: kept ? JSON.stringify(kept) : "", stderr: "", code: 0 };
}

/**
 * runHook options (lib/hook-runner.mjs `write` and `exit`) that print a hook's answer the way
 * codexAnswer says, when the harness is Codex; `{}` otherwise, so Claude Code keeps the runner's
 * own stdout and exit 0. A fault's failed-open systemMessage goes through the same path.
 */
export function codexRunOptions(event, env = process.env) {
  if (harnessOf(env) !== "codex") return {};
  let code = 0;
  return {
    write: (text, done) => {
      let out = null;
      try { out = JSON.parse(text); } catch { /* not JSON: printed as is */ }
      const a = out === null ? { stdout: text, stderr: "", code: 0 } : codexAnswer(event, out);
      code = a.code;
      const stream = a.code === 2 ? process.stderr : process.stdout;
      const body = a.code === 2 ? a.stderr : a.stdout;
      if (!body) return done();
      stream.write(body, done);
    },
    exit: (c) => process.exit(c === 0 ? code : c),
  };
}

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
    if (event === "PermissionRequest" && "decision" in kept) {
      const d = isObject(kept.decision) ? kept.decision : {};
      const decision = Object.fromEntries(Object.entries(d).filter(([k]) => PERMISSION_DECISION.includes(k)));
      if (["allow", "deny"].includes(decision.behavior)) kept.decision = decision;
      else delete kept.decision;
    }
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

/**
 * The session's rotated segments, oldest first by the `ts` of their first line (the name breaks a
 * tie); one removed meanwhile is left out. A segment only grows at its end, so its first line never
 * changes once rotated, and a late write into it cannot make it look newer (R16, Jo's decision).
 * A segment with no readable first line sorts first, so it is pruned before any dated one.
 *
 * Known limit (Jo's decision, 2026-12-11): `ts` has millisecond resolution. When two segments'
 * first lines share a millisecond, the name breaks the tie, and the name is rotation order, not
 * write order; pruning can then drop one recent call. Worst case: a wrong ctx-watch warning or
 * missing output-types evidence. The skipped KNOWN LIMIT test in harness.test.mjs reproduces it.
 */
function segments(dir, sessionId) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const found = [];
  for (const n of names) {
    const m = SEGMENT.exec(n);
    if (!m || m[1] !== sessionId) continue;
    found.push({ f: join(dir, n), n, t: firstTs(join(dir, n)) });
  }
  return found.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.n < b.n ? -1 : a.n > b.n ? 1 : 0)).map((x) => x.f);
}

/** The `ts` of a log file's first line, or "" when it has none (missing, empty, or unparsable). */
function firstTs(f) {
  let fd;
  try {
    fd = openSync(f, "r");
    const buf = Buffer.alloc(LINE_MAX_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const first = buf.subarray(0, n).toString("utf8").split("\n")[0];
    const ts = JSON.parse(first)?.ts;
    return typeof ts === "string" ? ts : "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function appendLine(plugin, sessionId, line, { env, maxBytes, beforeRotate, beforeAppend, beforeWrite }) {
  const dir = toolLogDir(plugin, env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const current = join(dir, `${sessionId}.jsonl`);
  let size = 0;
  try { size = statSync(current).size; } catch { /* no current file yet */ }
  if (size >= maxBytes) {
    // A name no other writer can pick, so this rename never replaces a file. A writer that saw the
    // same full file and renames second moves only the newer current file, losing nothing.
    const target = join(dir, segmentName(sessionId));
    beforeRotate?.();
    try {
      renameSync(current, target);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    prune(dir, sessionId, maxBytes);
  }
  beforeAppend?.();
  // One O_APPEND write; the file is 0600 whatever the umask, and a rename keeps that mode. A
  // writer that opened the current file and was then overtaken by rotations can find its file
  // pruned (link count 0) after writing: the line went nowhere, so it is written again to the
  // current file, up to WRITE_TRIES times; a copy that did survive is dropped by the readers'
  // dedup on id. Past the tries it throws, which the hook runner logs as one errors.log line.
  const text = `${JSON.stringify(line)}\n`;
  for (let attempt = 1; ; attempt++) {
    const fd = openSync(current, "a", 0o600);
    let kept;
    try {
      fchmodSync(fd, 0o600);
      if (attempt === 1) beforeWrite?.();
      writeSync(fd, text);
      // Kept only when the file written is still the current one. A file rotated since the open
      // (another inode now holds the name) may be pruned later, so the line is also appended to
      // the current file; readers keep one copy per id.
      const st = fstatSync(fd);
      let now = null;
      try { now = statSync(current); } catch { /* no current file: the next try creates it */ }
      kept = st.nlink > 0 && now !== null && now.ino === st.ino && now.dev === st.dev;
    } finally {
      closeSync(fd);
    }
    if (kept) return;
    if (attempt >= WRITE_TRIES) throw new Error(`tool log line written ${WRITE_TRIES} times into a file already rotated or pruned; not recorded in the current file`);
  }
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
 * appendLine, and when it throws, an `<session_id>.incomplete` marker beside the log (one line: the
 * time and the error), so a reader can tell a recording that failed from a turn that made no such
 * call (R25); then the error is thrown on, for the hook runner to log. A marker that cannot be
 * written either leaves only the runner's errors.log line.
 */
function appendOrMark(plugin, sessionId, line, opts) {
  try {
    appendLine(plugin, sessionId, line, opts);
  } catch (err) {
    try {
      const dir = toolLogDir(plugin, opts.env);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const fd = openSync(join(dir, `${sessionId}.incomplete`), "a", 0o600);
      try { writeSync(fd, `${new Date().toISOString()} ${String(err?.message ?? err).replace(/\s+/g, " ")}\n`); } finally { closeSync(fd); }
    } catch { /* the runner's errors.log line is all that is left */ }
    throw err;
  }
}

/** Whether a write to the session's Codex tool log failed at some point (its `.incomplete` marker exists). */
export function toolLogIncomplete(plugin, sessionId, env = process.env) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return false;
  return existsSync(join(toolLogDir(plugin, env), `${sessionId}.incomplete`));
}

/**
 * Append one PostToolUse call to the plugin's Codex tool log. Writes nothing for a session id
 * that is not 1 to 128 of [A-Za-z0-9-] or a payload that is not a tool call. Throws on a write fault (the
 * hook runner logs it and exits 0).
 */
export function recordToolCall(plugin, payload, { env = process.env, now = Date.now(), maxBytes = SEGMENT_MAX_BYTES, beforeRotate, beforeAppend, beforeWrite } = {}) {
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
  const line = fitLine({
    ts: new Date(now).toISOString(),
    session_id: payload.session_id,
    turn_id: typeof payload.turn_id === "string" ? payload.turn_id : null,
    tool_use_id: payload.tool_use_id,
    tool_name: payload.tool_name,
    tool_input: input,
    tool_response: response,
    ...(truncated ? { truncated: true } : {}),
  }, ["tool_response", "tool_input"]);
  appendOrMark(plugin, payload.session_id, line, { env, maxBytes, beforeRotate, beforeAppend, beforeWrite });
  return true;
}

/** Append one user prompt (UserPromptSubmit) to the plugin's Codex tool log. */
export function recordPrompt(plugin, payload, { env = process.env, now = Date.now(), maxBytes = SEGMENT_MAX_BYTES } = {}) {
  if (!isObject(payload) || typeof payload.session_id !== "string" || !SESSION_ID.test(payload.session_id)) return false;
  if (typeof payload.prompt !== "string" || typeof payload.turn_id !== "string") return false;
  const prompt = payload.prompt.length > LOG_MAX_CHARS ? payload.prompt.slice(0, LOG_MAX_CHARS) : payload.prompt;
  const line = fitLine({
    kind: "prompt",
    ts: new Date(now).toISOString(),
    session_id: payload.session_id,
    turn_id: payload.turn_id,
    prompt,
    ...(prompt.length < payload.prompt.length ? { truncated: true } : {}),
  }, ["prompt"]);
  appendOrMark(plugin, payload.session_id, line, { env, maxBytes });
  return true;
}

/** The session's log lines, oldest segment first; null when no file is readable. */
function readLines(plugin, sessionId, env, afterFirstRead) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return null;
  const dir = toolLogDir(plugin, env);
  // The current file first, the segments listed after it (R17): see the header.
  const read = (f) => {
    try { return readFileSync(f, "utf8"); } catch { return null; }
  };
  const current = read(join(dir, `${sessionId}.jsonl`));
  afterFirstRead?.();
  const texts = [...segments(dir, sessionId).map(read), current].filter((t) => t !== null);
  if (texts.length === 0) return null;
  const lines = [];
  for (const raw of texts.join("\n").split("\n")) {
    if (!raw) continue;
    try {
      const v = JSON.parse(raw);
      if (isObject(v)) lines.push(v);
    } catch { /* a line that does not parse is skipped */ }
  }
  return lines;
}

const MCP = /^mcp__(.+?)__(.+)$/;

/**
 * The session's recorded tool calls, oldest first, one per tool_use_id, normalised. `turnId`
 * keeps only that turn's calls. null when the log is missing or unreadable.
 */
export function toolHistory(plugin, sessionId, { env = process.env, turnId, afterFirstRead } = {}) {
  const lines = readLines(plugin, sessionId, env, afterFirstRead);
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
      ts: typeof l.ts === "string" ? l.ts : null,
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
 * names moved.
 *
 * Known limit (manager's ruling, recorded not fixed): on Linux, where the Trash is
 * ${XDG_DATA_HOME:-~/.local/share}/Trash and ~/.Trash does not exist, nothing is ever moved, so
 * expired logs stay on disk. That errs toward keeping data; Jo's machine is macOS. Throws only on a fault other than a file vanishing under it.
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
