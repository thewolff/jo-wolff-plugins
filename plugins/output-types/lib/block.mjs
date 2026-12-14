// block.mjs - what block mode needs beyond the checks themselves: a key for the current turn that
// does not change when the reply is rewritten, and a claim that lets a hook block (Stop) or deny
// (the Band reply gate) at most once per turn, across processes. Node builtins only. Shared by
// hooks/output-types-stop.mjs and hooks/output-types-band-reply-gate.mjs.
//
// THE TURN KEY (turnKey)
//   1. A non-empty string prompt_id in the payload → `prompt:<prompt_id>`.
//   2. Else the current turn's opener in the transcript (lib/transcript.mjs turnOpenerUuid,
//      sidechain entries dropped) → `turn:<session key>:<uuid>`.
//   3. Else null: the caller warns (Stop) or allows (PreToolUse) and never blocks. A hash of the
//      reply text is never a key: a rewritten reply would get a new one and could block again.
//   The session key is session_id when it is 1-128 characters of [A-Za-z0-9._-] (and not `.` or
//   `..`), else the first 32 hex characters of its sha256, or `no-session` when there is none.
//
// THE CLAIM (claimTurn)
//   One file per session, turn and kind, made by an exclusive create (`openSync(path, "wx")`):
//   ${XDG_STATE_HOME:-~/.local/state}/output-types/claims/<session key>/<kind>-<sha256(turn key), 32 hex>.json
//   `kind` is `stop` or `reply`, so a reply deny does not use up the Stop block, and the reverse.
//   The create succeeding → "claimed" (the caller blocks or denies); EEXIST → "spent" (another run
//   already did, so the caller warns or allows); any other error, before or after the create →
//   { error } (the caller fails open). A claim file left by a write that failed after the create
//   still counts as spent, so a fault only ever errs toward allowing. Two processes racing on one
//   key are separated by the create itself: exactly one open succeeds.
//
// Retention: claims/ sits under the plugin's declared state directory, so scripts/prune.mjs ages
// the files out after 30 days and removes the per-session directories once empty. blocks.log (one
// line per block or deny, recordBlock) rotates past 256 KiB there too.
//
// How it fails: nothing here throws. claimTurn returns { error } and recordBlock returns null.

import { createHash } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "./core.mjs";
import { turnOpenerUuid } from "./transcript.mjs";

export const CLAIM_KINDS = Object.freeze(["stop", "reply"]);
const SAFE_SESSION = /^[A-Za-z0-9._-]{1,128}$/;

const hex32 = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 32);

/** The session's directory name under claims/ (see THE TURN KEY). */
export function sessionKey(input) {
  const id = input?.session_id;
  if (typeof id !== "string" || !id) return "no-session";
  return SAFE_SESSION.test(id) && id !== "." && id !== ".." ? id : hex32(id);
}

/**
 * The current turn's key, or null (see THE TURN KEY). `session` is a session from
 * lib/transcript.mjs readSession, or a function that reads one, called only when there is no
 * prompt_id; null when no transcript is readable.
 */
export function turnKey(input, session) {
  const p = input?.prompt_id;
  if (typeof p === "string" && p) return `prompt:${p}`;
  const s = typeof session === "function" ? session() : session;
  const uuid = s ? turnOpenerUuid(s) : null;
  return uuid ? `turn:${sessionKey(input)}:${uuid}` : null;
}

/** Where the claim for this session, turn and kind lives. */
export function claimPath(env, session, turn, kind) {
  return join(stateDir(env), "claims", session, `${kind}-${hex32(turn)}.json`);
}

/**
 * Claim this turn for `kind`: "claimed", "spent", or { error } (see THE CLAIM). Never throws.
 * @param {object} env
 * @param {{ sessionKey: string, turnKey: string, kind: "stop" | "reply", now?: Date }} claim
 */
export function claimTurn(env, { sessionKey: session, turnKey: turn, kind, now = new Date() } = {}) {
  let fd;
  let result;
  try {
    if (!CLAIM_KINDS.includes(kind)) throw new TypeError(`claim kind must be one of ${CLAIM_KINDS.join(", ")}, not ${JSON.stringify(kind)}`);
    if (typeof session !== "string" || !session || typeof turn !== "string" || !turn) throw new TypeError("a claim needs a session key and a turn key");
    const path = claimPath(env, session, turn, kind);
    mkdirSync(dirname(path), { recursive: true });
    try {
      fd = openSync(path, "wx");
    } catch (err) {
      if (err?.code === "EEXIST") return "spent";
      throw err;
    }
    writeSync(fd, `${JSON.stringify({ turnKey: turn, kind, at: now.toISOString() })}\n`);
    result = "claimed";
  } catch (err) {
    result = { error: err?.message ?? String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch (err) {
        if (result === "claimed") result = { error: err?.message ?? String(err) };
      }
    }
  }
  return result;
}

export function blocksLogPath(env = process.env) {
  return join(stateDir(env), "blocks.log");
}

/** Append `<iso> <line>` to blocks.log; the path, or null when it could not be written. Never throws. */
export function recordBlock(env, line, now = new Date()) {
  try {
    mkdirSync(stateDir(env), { recursive: true });
    const path = blocksLogPath(env);
    appendFileSync(path, `${now.toISOString()} ${String(line).replace(/\s+/g, " ").trim()}\n`);
    return path;
  } catch {
    return null;
  }
}
