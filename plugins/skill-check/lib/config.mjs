// config.mjs — skill-check's mode and kill switch, read on every hook call (no restart needed).
//
// File: ${XDG_CONFIG_HOME:-~/.config}/skill-check/config.json
//   { "mode": "off" | "inject" | "observe" | "block", "minToolCalls": 1, "retentionDays": 30 }
//   off      every hook prints nothing and writes nothing
//   inject   the prompt hook injects and writes the marker; Stop and the Codex recorder do nothing
//   observe  inject, and Stop records one verdict per turn (the default)
//   block    observe, and Stop blocks a `fail` turn once
// Env, for one session: SKILL_CHECK=off turns every hook off; SKILL_CHECK_MODE=<mode> overrides
// the file. Env is checked first, so an off switch reads no file and can log nothing.
//
// readConfig(env) → { mode, minToolCalls, retentionDays, error? }. Never throws. A missing file is
// the defaults with no error; unreadable JSON or a bad value is the default for that value plus an
// `error` string the hook writes to errors.log.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MODES = Object.freeze(["off", "inject", "observe", "block"]);
export const MIN_RETENTION_DAYS = 14;
export const DEFAULTS = Object.freeze({ mode: "observe", minToolCalls: 1, retentionDays: 30 });

export function configPath(env = process.env) {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "skill-check", "config.json");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function readConfig(env = process.env) {
  if (env.SKILL_CHECK === "off" || env.SKILL_CHECK_MODE === "off") return { ...DEFAULTS, mode: "off" };
  const out = { ...DEFAULTS };
  const errors = [];
  let file = {};
  try {
    const parsed = JSON.parse(readFileSync(configPath(env), "utf8"));
    if (isObject(parsed)) file = parsed;
    else errors.push(`config ${configPath(env)} is not a JSON object`);
  } catch (err) {
    if (err?.code !== "ENOENT") errors.push(`config ${configPath(env)} unreadable: ${err?.message ?? err}`);
  }
  if ("mode" in file) {
    if (MODES.includes(file.mode)) out.mode = file.mode;
    else errors.push(`config mode ${JSON.stringify(file.mode)} is not one of ${MODES.join(", ")}`);
  }
  if ("minToolCalls" in file) {
    if (Number.isInteger(file.minToolCalls) && file.minToolCalls >= 0) out.minToolCalls = file.minToolCalls;
    else errors.push(`config minToolCalls ${JSON.stringify(file.minToolCalls)} is not a whole number`);
  }
  if ("retentionDays" in file) {
    if (Number.isInteger(file.retentionDays) && file.retentionDays >= MIN_RETENTION_DAYS) out.retentionDays = file.retentionDays;
    else errors.push(`config retentionDays ${JSON.stringify(file.retentionDays)} is below ${MIN_RETENTION_DAYS} or not a whole number`);
  }
  if (typeof env.SKILL_CHECK_MODE === "string" && env.SKILL_CHECK_MODE !== "") {
    if (MODES.includes(env.SKILL_CHECK_MODE)) out.mode = env.SKILL_CHECK_MODE;
    else errors.push(`SKILL_CHECK_MODE ${JSON.stringify(env.SKILL_CHECK_MODE)} is not one of ${MODES.join(", ")}`);
  }
  if (errors.length) out.error = errors.join("; ");
  return out;
}

/**
 * Whether the plugin is off, decided before any hook reads stdin (inspection round 2, SC-R3):
 * an entry point that gets true exits 0 without running lib/hook-runner.mjs, so malformed stdin
 * under off prints nothing and logs nothing. Never throws; anything unexpected means not off.
 */
export function offBeforeStdin(env = process.env) {
  try {
    return readConfig(env).mode === "off";
  } catch {
    return false;
  }
}
