#!/usr/bin/env node
// scripts/prune.mjs — the visual-proof plugin's retention verb, declared in
// .claude-plugin/plugin.json `state[].prune` and run by `ledger canary run`.
//
//   node scripts/prune.mjs [--days 30] [--dry-run]
//
// Differs from plugin-kit's template on purpose: a session's edits.jsonl is never rotated or
// trimmed (an unsettled edit in it is owed proof, whatever the file's size). A whole session
// folder, ${XDG_STATE_HOME:-~/.local/state}/visual-proof/sessions/<key>/, is removed only when the
// newest file in it is older than --days. errors.log alone rotates, to errors.log.1 past 256 KiB,
// as the template rotates a log (symlinks skipped), and that .1 ages out after --days.
//
// A session can resume while it is being pruned, so removal has no check-then-delete gap:
//   1. the idle folder is renamed to sessions/.pruning/<key>.<random> in one step; from then on no
//      writer can reach it by path;
//   2. its age is checked again inside the renamed folder. Still idle: removed. Anything fresh:
//      put back, by renaming when no live folder exists, otherwise by appending its edits.jsonl
//      and observed.jsonl lines to the live ones and moving over the claims and candidates the
//      live folder lacks (a hard link, which never replaces a file). Readers drop repeated ids;
//   3. every writer (lib/edits.mjs writeVerified) compares, after its write, the open file's
//      inode with the one now at the path, and writes again at the path when they differ;
//   4. a folder a crash left in .pruning goes through step 2 at the start of the next run.
// One window remains: a Stop that reads between steps 1 and 2, in a session idle for 30 days, is
// quiet once; the edit is back and owed at the next Stop.
//
// Prints `rotated <path> to <path>.1` per rotation, `kept <key>: fresh again` per put-back, and
// `pruned: <n> file(s), <bytes> bytes freed; kept <k>` last (the canary records the bytes).
//
// How it fails: no state directory → `pruned: 0 file(s), 0 bytes freed; kept 0`, exit 0. A folder
// that cannot be moved, read or removed is named on stderr and left where it is; exit stays 0. A
// bad --days → usage on stderr, exit 1.
//
// prune(dir, { days, now, dryRun, hooks }) — hooks (beforeRename, afterRename, beforePutBack,
// duringMerge) let the tests force each interleaving; nothing else passes them.

import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fchmodSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_LOG_BYTES = 256 * 1024;
/** Top-level logs that rotate. A session's edits.jsonl is never one of them. */
export const ROTATED = /\.log$/;
const PRUNING = ".pruning";
const DAY_MS = 24 * 3_600_000;

export function stateDir(env = process.env) {
  const xdg = env.XDG_STATE_HOME?.trim() ? env.XDG_STATE_HOME : join(env.HOME || homedir(), ".local", "state");
  return join(xdg, "visual-proof");
}

/** { newest mtime of any regular file under dir (0 when none), files, bytes }. */
export function survey(dir) {
  const out = { newest: 0, files: 0, bytes: 0 };
  const walk = (d) => {
    let names;
    try {
      names = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      let st;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      out.files++;
      out.bytes += st.size;
      if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
    }
  };
  walk(dir);
  return out;
}

/** Append `text` at `path`, making the folders, 0600; a plain append (the writers' dedup handles repeats). */
function appendAt(path, text, folder) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const fd = openSync(path, "a", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Move the fresh state in `aside` back to the live folder `live` (step 2's put-back). */
function putBack(aside, live, hooks) {
  hooks.beforePutBack?.(aside, live);
  if (!existsSync(live)) {
    try {
      renameSync(aside, live);
      return;
    } catch (err) {
      if (!["ENOTEMPTY", "EEXIST"].includes(err?.code)) throw err;
    }
  }
  // A live folder exists: merge into it. Lines first, so an edit is never owed only in .pruning.
  for (const name of ["edits.jsonl", "observed.jsonl"]) {
    let text = "";
    try {
      text = readFileSync(join(aside, name), "utf8");
    } catch {
      continue;
    }
    if (text && !text.endsWith("\n")) text += "\n";
    if (text) appendAt(join(live, name), text, live);
    hooks.duringMerge?.(name);
  }
  for (const sub of ["claims", "candidates"]) {
    let names = [];
    try {
      names = readdirSync(join(aside, sub));
    } catch {
      continue;
    }
    mkdirSync(join(live, sub), { recursive: true, mode: 0o700 });
    for (const n of names) {
      try {
        linkSync(join(aside, sub, n), join(live, sub, n));
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
    }
  }
  rmSync(aside, { recursive: true, force: true });
}

/**
 * Step 2 for one folder already in .pruning: remove it when still idle, else put it back.
 * Returns { removed, bytes, kept } counts.
 */
function settleAside(sessions, asideName, cutoff, hooks, out) {
  const aside = join(sessions, PRUNING, asideName);
  const key = asideName.replace(/\.[^.]*$/, "");
  const s = survey(aside);
  if (s.newest >= cutoff) {
    putBack(aside, join(sessions, key), hooks);
    out.kept += s.files;
    out.putBack.push(key);
    return;
  }
  rmSync(aside, { recursive: true, force: true });
  out.removed += s.files;
  out.bytes += s.bytes;
}

/** The whole prune: `{ removed, bytes, kept, rotated, putBack }`. Never throws on one bad folder. */
export function prune(dir, { days = 30, now = Date.now(), dryRun = false, maxBytes = MAX_LOG_BYTES, hooks = {}, warn = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const cutoff = now - days * DAY_MS;
  const out = { removed: 0, bytes: 0, kept: 0, rotated: [], putBack: [] };
  const sessions = join(dir, "sessions");
  const pruning = join(sessions, PRUNING);

  // Step 4: folders a crash left aside.
  let leftovers = [];
  try {
    leftovers = readdirSync(pruning);
  } catch {
    /* none */
  }
  for (const name of leftovers) {
    if (dryRun) {
      const s = survey(join(pruning, name));
      if (s.newest >= cutoff) out.kept += s.files;
      else (out.removed += s.files), (out.bytes += s.bytes);
      continue;
    }
    try {
      settleAside(sessions, name, cutoff, hooks, out);
    } catch (err) {
      warn(`prune: could not settle ${join(pruning, name)}: ${err.message}`);
    }
  }

  let keys = [];
  try {
    keys = readdirSync(sessions, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== PRUNING).map((e) => e.name);
  } catch {
    /* no sessions yet */
  }
  for (const key of keys) {
    const live = join(sessions, key);
    const s = survey(live);
    if (s.newest >= cutoff) {
      out.kept += s.files;
      continue;
    }
    if (dryRun) {
      out.removed += s.files;
      out.bytes += s.bytes;
      continue;
    }
    const name = `${key}.${randomBytes(6).toString("hex")}`;
    try {
      hooks.beforeRename?.(key);
      mkdirSync(pruning, { recursive: true, mode: 0o700 });
      renameSync(live, join(pruning, name)); // Step 1.
    } catch (err) {
      if (err?.code !== "ENOENT") warn(`prune: could not move ${live} aside: ${err.message}`);
      continue;
    }
    hooks.afterRename?.(key, join(pruning, name));
    try {
      settleAside(sessions, name, cutoff, hooks, out); // Step 2.
    } catch (err) {
      warn(`prune: could not settle ${join(pruning, name)}: ${err.message}`);
    }
  }
  try {
    if (!dryRun && readdirSync(pruning).length === 0) rmSync(pruning, { recursive: true, force: true });
  } catch {
    /* no .pruning */
  }

  // The top level, the template's way (errors.log and its rotation; never a session folder):
  // regular files only, a `.log` past maxBytes renamed to `<name>.1`, any other file older than
  // --days removed, errors.log kept at any age. A `.1` the age walk removes (or would, on a dry run)
  // is not counted again as replaced by a rotation, so a dry run's totals equal the real run's.
  const planned = new Set();
  const logs = [];
  let top = [];
  try {
    top = readdirSync(dir, { withFileTypes: true });
  } catch {
    /* no state directory */
  }
  for (const e of top) {
    if (e.isDirectory()) continue;
    const p = join(dir, e.name);
    let st;
    try {
      st = lstatSync(p);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (e.name === "errors.log" || st.mtimeMs >= cutoff) {
      out.kept++;
      if (ROTATED.test(e.name) && st.size > maxBytes) logs.push({ path: p });
      continue;
    }
    try {
      if (!dryRun) rmSync(p, { force: true });
      out.removed++;
      planned.add(p);
      out.bytes += st.size;
    } catch (err) {
      out.kept++;
      warn(`prune: could not remove ${p}: ${err.message}`);
    }
  }
  for (const log of logs) {
    const old = `${log.path}.1`;
    let replaced = 0;
    try {
      const prev = lstatSync(old);
      if (prev.isFile() && !planned.has(old)) replaced = prev.size;
    } catch {
      /* no earlier rotation */
    }
    try {
      if (!dryRun) renameSync(log.path, old);
      out.rotated.push(log.path);
      if (replaced) {
        out.removed++;
        out.bytes += replaced;
      }
    } catch (err) {
      warn(`prune: could not rotate ${log.path}: ${err.message}`);
    }
  }
  return out;
}

const direct = (() => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (direct) {
  const argv = process.argv.slice(2);
  let days = 30;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--days" && argv[i + 1]) days = Number(argv[++i]);
    else if (argv[i] === "--dry-run") dryRun = true;
    else {
      process.stderr.write("usage: prune.mjs [--days N] [--dry-run]\n");
      process.exit(1);
    }
  }
  if (!Number.isInteger(days) || days < 0) {
    process.stderr.write("usage: prune.mjs [--days N] [--dry-run]\n");
    process.exit(1);
  }
  const r = prune(stateDir(), { days, dryRun });
  for (const p of r.rotated) process.stdout.write(`${dryRun ? "would rotate" : "rotated"} ${p} to ${p}.1\n`);
  for (const k of r.putBack) process.stdout.write(`kept ${k}: fresh again\n`);
  process.stdout.write(`pruned: ${r.removed} file(s), ${r.bytes} bytes freed${dryRun ? " (dry run)" : ""}; kept ${r.kept}\n`);
}
