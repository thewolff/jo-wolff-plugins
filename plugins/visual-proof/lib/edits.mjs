// edits.mjs — the session log of visible edits, the settle records, and the claim and candidate
// files both gates share.
//
// Layout: ${XDG_STATE_HOME:-~/.local/state}/visual-proof/sessions/<session key>/ (folder 0700)
//   edits.jsonl   (0600) one JSON line per record, appended, never rewritten:
//                 { type: "edit", id, at, ms, tool_use_id, agent_id, path }   id = <tool_use_id>#<index>
//                 { type: "settle", ids: [...], at, ms, how: "proof" | "band" | "unproved", proof }
//   claims/       one exclusive file per last edit (<sha256 of its id>.json): the single block an
//                 edit can cause, shared by Stop and the Band reply gate; observe-<sha>.json for
//                 observe mode's single record of the same
//   candidates/   <sha256 of a reply's tool_use_id>.json: { tool_use_id, ids } saved by the Band
//                 gate, settled by the PostToolUse of that same call
//   observed.jsonl  what observe mode would have done
// The session key is the session id when it is 1 to 128 of [A-Za-z0-9_-], else `h-` and the first
// 32 hex characters of its SHA-256. Records hold paths and ids, never file contents.
//
// Every write checks afterwards that the path still names the file it wrote (inode compare, the
// rule lib/harness.mjs uses for its rotated log): scripts/prune.mjs moves a whole idle session
// folder aside in one rename, so a writer that opened the old file, or whose folder vanished
// before its open, creates the folder again and writes the record again at the path, up to 3
// tries. Readers keep the first edit record per id and take the union of settled ids, so a record
// written twice counts once. Nothing here takes a lock: a settle names the ids it covers.
//
// readLog never throws: a missing log is { missing: true }, an unreadable one { error }, a line
// that does not parse is skipped. Writers throw; the hooks turn that into an errors.log line.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PLUGIN } from "./config.mjs";

export const WRITE_TRIES = 3;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const hex32 = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 32);

export function stateDir(env = process.env) {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), PLUGIN);
}

export function sessionsRoot(env = process.env) {
  return join(stateDir(env), "sessions");
}

/** The folder name for a session id, or null when there is no usable id. */
export function sessionKey(sessionId) {
  if (typeof sessionId !== "string" || !sessionId) return null;
  return SAFE_ID.test(sessionId) ? sessionId : `h-${hex32(sessionId)}`;
}

export function sessionDir(env, sessionId) {
  const key = sessionKey(sessionId);
  return key ? join(sessionsRoot(env), key) : null;
}

export const logPath = (env, sessionId) => join(sessionDir(env, sessionId), "edits.jsonl");
export const claimPath = (env, sessionId, editId, kind = "block") => join(sessionDir(env, sessionId), "claims", `${kind === "observe" ? "observe-" : ""}${hex32(editId)}.json`);
export const candidatePath = (env, sessionId, toolUseId) => join(sessionDir(env, sessionId), "candidates", `${hex32(toolUseId)}.json`);

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** Whether the open fd is still the file at `path`. */
function stillThere(fd, path) {
  const st = fstatSync(fd);
  let now = null;
  try {
    now = statSync(path);
  } catch {
    /* the path is gone: the folder was moved aside */
  }
  return st.nlink > 0 && now !== null && now.ino === st.ino && now.dev === st.dev;
}

/** Whether the open file holds bytes and the last one is not a newline (a write that was cut short). */
function endsTorn(fd) {
  const { size } = fstatSync(fd);
  if (!size) return false;
  const last = Buffer.alloc(1);
  return readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
}

/**
 * Write `text` to `path` (flag "a": append, on a new line when the last line was cut short;
 * "wx": exclusive create, "exists" when taken), then check the path still names that file; when
 * not, make the folders again and write again.
 * Returns "written" or "exists". `hooks.afterOpen(path)` runs between the open and the write
 * (tests only). Throws after WRITE_TRIES writes that all landed in a file moved aside.
 */
export function writeVerified(path, text, { flag = "a", hooks = {}, sessionFolder } = {}) {
  for (let attempt = 1; ; attempt++) {
    if (sessionFolder) ensureDir(sessionFolder);
    ensureDir(dirname(path));
    let fd;
    try {
      fd = openSync(path, flag === "a" ? "a+" : flag, 0o600);
    } catch (err) {
      if (err?.code === "EEXIST") return "exists";
      // The folder was moved aside between the mkdir and the open: make it again.
      if (err?.code === "ENOENT" && attempt < WRITE_TRIES) continue;
      throw err;
    }
    let kept;
    try {
      fchmodSync(fd, 0o600);
      hooks.afterOpen?.(path, attempt);
      writeSync(fd, flag === "a" && endsTorn(fd) ? `\n${text}` : text);
      kept = stillThere(fd, path);
    } finally {
      closeSync(fd);
    }
    if (kept) return "written";
    if (attempt >= WRITE_TRIES) throw new Error(`${path}: written ${WRITE_TRIES} times into a file moved aside; not recorded at the path`);
  }
}

const line = (rec) => `${JSON.stringify(rec)}\n`;

/** Append one record to the session log. */
export function appendRecord(env, sessionId, rec, { hooks } = {}) {
  const dir = sessionDir(env, sessionId);
  if (!dir) throw new Error("no session id: nothing recorded");
  return writeVerified(join(dir, "edits.jsonl"), line(rec), { flag: "a", hooks, sessionFolder: dir });
}

/**
 * Record each visible path of one tool call as an edit; returns the records. The id is the call's
 * tool_use_id and the path's index in it (a call with no tool_use_id gets a random one).
 */
export function recordEdits(env, payload, paths, { now = Date.now(), hooks } = {}) {
  const tool = typeof payload?.tool_use_id === "string" && payload.tool_use_id ? payload.tool_use_id : `noid-${randomBytes(8).toString("hex")}`;
  const agent = typeof payload?.agent_id === "string" ? payload.agent_id : null;
  const recs = paths.map((path, i) => ({ type: "edit", id: `${tool}#${i}`, at: new Date(now).toISOString(), ms: now, tool_use_id: tool, agent_id: agent, path }));
  if (!recs.length) return recs;
  const dir = sessionDir(env, payload?.session_id);
  if (!dir) throw new Error("no session id: edit not recorded");
  writeVerified(join(dir, "edits.jsonl"), recs.map(line).join(""), { flag: "a", hooks, sessionFolder: dir });
  return recs;
}

/** Append a settle record naming exactly `ids`. */
export function settle(env, sessionId, ids, { how, proof = null, now = Date.now(), hooks } = {}) {
  if (!ids.length) return null;
  const rec = { type: "settle", ids: [...ids], at: new Date(now).toISOString(), ms: now, how, proof };
  appendRecord(env, sessionId, rec, { hooks });
  return rec;
}

/**
 * The session log: { edits, unsettled, settled, missing?, error?, skipped }. `edits` keeps the
 * first record per id, in file order; `unsettled` is those whose id no settle names.
 */
export function readLog(env, sessionId) {
  const out = { edits: [], unsettled: [], settled: new Set(), skipped: 0 };
  const dir = sessionDir(env, sessionId);
  if (!dir) return { ...out, missing: true };
  let text;
  try {
    text = readFileSync(join(dir, "edits.jsonl"), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { ...out, missing: true };
    return { ...out, error: `${join(dir, "edits.jsonl")} unreadable: ${err?.message ?? err}` };
  }
  const seen = new Set();
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(raw);
    } catch {
      out.skipped++;
      continue;
    }
    if (rec?.type === "edit" && typeof rec.id === "string" && typeof rec.path === "string" && Number.isFinite(rec.ms)) {
      if (seen.has(rec.id)) continue;
      seen.add(rec.id);
      out.edits.push(rec);
    } else if (rec?.type === "settle" && Array.isArray(rec.ids)) {
      for (const id of rec.ids) if (typeof id === "string") out.settled.add(id);
    } else out.skipped++;
  }
  out.unsettled = out.edits.filter((e) => !out.settled.has(e.id));
  return out;
}

/** The unsettled edit with the latest time (the last one in the log on a tie), or null. */
export function lastEdit(unsettled) {
  let best = null;
  for (const e of unsettled) if (!best || e.ms >= best.ms) best = e;
  return best;
}

/**
 * Claim the single block for `editId`: "claimed", "spent", or { error }. kind "observe" is
 * observe mode's separate one-record claim. Never throws.
 */
export function claimEdit(env, sessionId, editId, { gate, kind = "block", now = Date.now(), hooks } = {}) {
  try {
    const dir = sessionDir(env, sessionId);
    if (!dir) throw new Error("no session id");
    const r = writeVerified(claimPath(env, sessionId, editId, kind), line({ editId, gate, kind, at: new Date(now).toISOString() }), { flag: "wx", hooks, sessionFolder: dir });
    return r === "exists" ? "spent" : "claimed";
  } catch (err) {
    return { error: err?.message ?? String(err) };
  }
}

/** Save what an accepted Band reply covered, for the PostToolUse of the same call to settle. */
export function saveCandidate(env, sessionId, toolUseId, ids, { now = Date.now(), hooks } = {}) {
  const dir = sessionDir(env, sessionId);
  if (!dir) throw new Error("no session id");
  const path = candidatePath(env, sessionId, toolUseId);
  return writeVerified(path, line({ tool_use_id: toolUseId, ids, at: new Date(now).toISOString() }), { flag: "w", hooks, sessionFolder: dir });
}

/** The ids a candidate covered, or null when there is none (or it does not parse). */
export function readCandidate(env, sessionId, toolUseId) {
  try {
    const rec = JSON.parse(readFileSync(candidatePath(env, sessionId, toolUseId), "utf8"));
    return Array.isArray(rec?.ids) ? rec.ids.filter((id) => typeof id === "string") : null;
  } catch {
    return null;
  }
}

/** Remove a candidate once it has been settled; never throws. */
export function dropCandidate(env, sessionId, toolUseId) {
  try {
    unlinkSync(candidatePath(env, sessionId, toolUseId));
  } catch {
    /* already gone */
  }
}

/** Append what observe mode would have done. */
export function recordObserved(env, sessionId, entry, { hooks } = {}) {
  const dir = sessionDir(env, sessionId);
  if (!dir) throw new Error("no session id");
  return writeVerified(join(dir, "observed.jsonl"), line(entry), { flag: "a", hooks, sessionFolder: dir });
}

/**
 * Observe mode's record, once per last edit (its own claim kind, so block mode later still
 * blocks that edit). Returns null, or the error text for the hook to log. Never throws.
 */
export function observeOnce(env, sessionId, gate, entry) {
  try {
    const c = claimEdit(env, sessionId, entry.lastEditId, { gate, kind: "observe" });
    if (c === "spent") return null;
    if (c !== "claimed") return `observe record not written: ${c.error}`;
    recordObserved(env, sessionId, { at: new Date().toISOString(), ...entry });
    return null;
  } catch (err) {
    return `observe record not written: ${err?.message ?? err}`;
  }
}
