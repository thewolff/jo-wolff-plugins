// records.mjs — the turn records, skill-check's only measurement store. Three files per turn,
// each created at most once, across processes, with no lock: `openSync(path, "wx")`, output-types'
// claimTurn pattern (plugins/output-types/lib/block.mjs claimTurn, claimPath at c37b158).
//
//   ${XDG_STATE_HOME:-~/.local/state}/skill-check/turns/<session key>/<t>.<kind>.json
//   <t> = sha256(turn key) truncated to 32 hex; turn key `prompt:<prompt_id>` (Claude Code) or
//   `turn:<turn_id>` (Codex), so the two key spaces cannot collide.
//   kind  marker   written by UserPromptSubmit: the prompt was classified, under `mode`
//         verdict  written by the first Stop that reaches the verdict step: the canonical verdict
//         block    written by Stop in block mode before a block is printed: a block event
//
// createRecord(env, session, key, kind, body) → "created" | "exists" | { error }. Never throws.
// The body is written as one JSON line with `v: 1` first, through the fd that created the file.
// readRecord(env, session, key, kind) → the parsed object, null when missing, { malformed: true }
// when empty or not a JSON object (an exclusive create that never finished writing).
//
// How it fails: an unwritable directory or a full disk is { error }; the caller logs it and fails
// open (no block). A crash between the create and the write leaves an empty file, which
// readRecord and scripts/measure.mjs report as malformed, never as a record.

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "./hook-runner.mjs";

export const PLUGIN = "skill-check";
export const KINDS = Object.freeze(["marker", "verdict", "block"]);
const SAFE_SESSION = /^[A-Za-z0-9._-]{1,128}$/;

const hex32 = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
export const turnHash = hex32;

/** The session's directory name: the id when it is path-safe, else its hash; `no-session` when missing. */
export function sessionKey(id) {
  if (typeof id !== "string" || !id) return "no-session";
  return SAFE_SESSION.test(id) && id !== "." && id !== ".." ? id : hex32(id);
}

/** The turn key for `harness`: `prompt:<prompt_id>` on Claude Code, `turn:<turn_id>` on Codex; null when the payload lacks it. */
export function turnKeyOf(input, harness) {
  const isStr = (v) => typeof v === "string" && v !== "";
  if (!input || typeof input !== "object") return null;
  if (harness === "codex") return isStr(input.turn_id) ? `turn:${input.turn_id}` : null;
  return isStr(input.prompt_id) ? `prompt:${input.prompt_id}` : null;
}

export function turnsRoot(env = process.env) {
  return join(stateDir(PLUGIN, env), "turns");
}

export function recordPath(env, session, key, kind) {
  if (!KINDS.includes(kind)) throw new TypeError(`record kind must be one of ${KINDS.join(", ")}`);
  return join(turnsRoot(env), sessionKey(session), `${hex32(key)}.${kind}.json`);
}

export function createRecord(env, session, key, kind, body) {
  let fd;
  let result;
  try {
    if (typeof key !== "string" || !key) throw new TypeError("a record needs a turn key");
    const path = recordPath(env, session, key, kind);
    mkdirSync(dirname(path), { recursive: true });
    try {
      fd = openSync(path, "wx");
    } catch (err) {
      if (err?.code === "EEXIST") return "exists";
      throw err;
    }
    writeSync(fd, `${JSON.stringify({ v: 1, ...body })}\n`);
    result = "created";
  } catch (err) {
    result = { error: err?.message ?? String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch (err) {
        if (result === "created") result = { error: err?.message ?? String(err) };
      }
    }
  }
  return result;
}

/** Parse a record file's text: the object, or { malformed: true }. */
export function parseRecord(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : { malformed: true };
  } catch {
    return { malformed: true };
  }
}

export function readRecord(env, session, key, kind) {
  let text;
  try {
    text = readFileSync(recordPath(env, session, key, kind), "utf8");
  } catch {
    return null;
  }
  return parseRecord(text);
}
