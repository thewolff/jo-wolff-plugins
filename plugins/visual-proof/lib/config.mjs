// config.mjs — visual-proof's mode and kill switch, read on every hook call (no restart needed).
//
// File: ${XDG_CONFIG_HOME:-~/.config}/visual-proof/config.json
//   { "mode": "off" | "observe" | "block" }
//   off      every hook prints nothing and writes nothing
//   observe  edits are recorded and each gate records what it would have done; nothing is shown
//   block    the default: a turn that changed something visible and shows no capture is blocked
//            once (Stop) or its Band reply denied once (PreToolUse)
// Env, for one session: VISUAL_PROOF=off turns every hook off. Checked first, so the off switch
// reads no file and can log nothing.
//
// readConfig(env) → { mode, error? }. Never throws. A missing file is the default with no error;
// unreadable JSON or a bad value is the default plus an `error` string the hook writes to
// errors.log.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PLUGIN = "visual-proof";
export const MODES = Object.freeze(["off", "observe", "block"]);
export const DEFAULTS = Object.freeze({ mode: "block" });

export function configPath(env = process.env) {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), PLUGIN, "config.json");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function readConfig(env = process.env) {
  if (String(env.VISUAL_PROOF ?? "").toLowerCase() === "off") return { ...DEFAULTS, mode: "off" };
  const out = { ...DEFAULTS };
  let file = {};
  try {
    const parsed = JSON.parse(readFileSync(configPath(env), "utf8"));
    if (isObject(parsed)) file = parsed;
    else out.error = `config ${configPath(env)} is not a JSON object`;
  } catch (err) {
    if (err?.code !== "ENOENT") out.error = `config ${configPath(env)} unreadable: ${err?.message ?? err}`;
  }
  if ("mode" in file) {
    if (MODES.includes(file.mode)) out.mode = file.mode;
    else out.error = `config mode ${JSON.stringify(file.mode)} is not one of ${MODES.join(", ")}`;
  }
  return out;
}

/**
 * Whether the plugin is off, decided before a hook reads stdin: an entry point that gets true
 * exits 0 without running lib/hook-runner.mjs, so a payload under off prints and logs nothing.
 * Never throws; anything unexpected means not off.
 */
export function offBeforeStdin(env = process.env) {
  try {
    return readConfig(env).mode === "off";
  } catch {
    return false;
  }
}
