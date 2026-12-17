// test/helpers.mjs — a sandbox per test (temp HOME, XDG dirs, TMPDIR and a project folder) and a
// spawner that runs a hook script the way Claude Code does: JSON on stdin, JSON read back.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MEDIA = join(PLUGIN_ROOT, "test", "fixtures", "media");
export const SESSION = "sess-1";

export function box() {
  const root = mkdtempSync(join(tmpdir(), "vp-test-"));
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), TMPDIR: join(root, "tmp") };
  for (const d of Object.values(env).slice(1)) mkdirSync(d, { recursive: true });
  const work = join(root, "work");
  mkdirSync(work);
  return { root, env, work, done: () => rmSync(root, { recursive: true, force: true }) };
}

/** The env a hook gets from Claude Code (CLAUDE_PLUGIN_ROOT, never PLUGIN_ROOT). */
export const claudeEnv = (env) => ({ ...env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
/** The env a hook gets from Codex (both roots set). */
export const codexEnv = (env) => ({ ...env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, PLUGIN_ROOT });

/** Run hooks/<file> once with `payload` (an object, or raw text) on stdin. */
export function runHook(file, payload, env) {
  const r = spawnSync(process.execPath, [join(PLUGIN_ROOT, "hooks", file)], { input: typeof payload === "string" ? payload : JSON.stringify(payload), env, encoding: "utf8", timeout: 10_000 });
  let json = null;
  try {
    json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } catch {
    json = undefined;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

/** Start hooks/<file> without waiting; resolves to the same shape as runHook. */
export function startHook(file, payload, env) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [join(PLUGIN_ROOT, "hooks", file)], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => {
      let json = null;
      try {
        json = stdout.trim() ? JSON.parse(stdout) : null;
      } catch {
        json = undefined;
      }
      resolveRun({ status, stdout, stderr, json });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

let n = 0;
export const editPayload = (work, file, extra = {}) => ({ session_id: SESSION, cwd: work, hook_event_name: "PostToolUse", tool_name: "Edit", tool_use_id: `toolu_${++n}`, tool_input: { file_path: join(work, file), old_string: "a", new_string: "b" }, tool_response: {}, ...extra });
export const stopPayload = (work, message, extra = {}) => ({ session_id: SESSION, cwd: work, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: message, background_tasks: [], ...extra });
export const replyPayload = (work, text, tool_use_id = `toolu_reply_${++n}`, extra = {}) => ({ session_id: SESSION, cwd: work, hook_event_name: "PreToolUse", tool_name: "mcp__jam__jam_reply_to_message", tool_use_id, tool_input: { message_id: "00000000-0000-4000-8000-000000000043", text }, ...extra });
export const replyResultPayload = (work, tool_use_id, tool_response) => ({ session_id: SESSION, cwd: work, hook_event_name: "PostToolUse", tool_name: "mcp__jam__jam_reply_to_message", tool_use_id, tool_input: { message_id: "00000000-0000-4000-8000-000000000043", text: "x" }, tool_response });

/** A real PNG at `path` with its mtime `offsetMs` from now. */
export function capture(path, offsetMs = 0) {
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(join(MEDIA, "shot.png"), path);
  const t = (Date.now() + offsetMs) / 1000;
  utimesSync(path, t, t);
  return path;
}

export function writeConfig(env, obj) {
  const p = join(env.XDG_CONFIG_HOME, "visual-proof", "config.json");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
}
