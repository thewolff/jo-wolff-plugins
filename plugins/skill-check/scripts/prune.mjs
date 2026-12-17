#!/usr/bin/env node
// scripts/prune.mjs — the skill-check plugin's retention verb, declared in .claude-plugin/plugin.json
// `state[].prune` and run by `ledger canary run` (nightly after the live runs, and daily on its
// own as `canary run --prunes-only`). Copied from plugins/output-types/scripts/prune.mjs at
// c37b158 (the scaffold's template), with three changes: the window defaults to the config's
// `retentionDays`, a window below 14 days is refused, and only errors.log rotates.
//
//   node scripts/prune.mjs [--days N] [--dry-run]
//
// Removes every file under ${XDG_STATE_HOME:-~/.local/state}/skill-check whose mtime is older than
// the window, then every directory left empty. The window is --days when given, else
// `retentionDays` from ${XDG_CONFIG_HOME:-~/.config}/skill-check/config.json, else 30. A window
// below 14 days (twice the 7-day observation week) is refused: the turn records under turns/ are
// the only measurement source, and scripts/measure.mjs reads a week of them. Then errors.log, and
// only errors.log, is rotated once it passes 256 KiB, by renaming it to `errors.log.1` (the
// previous `.1` is replaced, its bytes count as freed). Turn records and the Codex tool log are
// never renamed (the tool log rotates itself, lib/harness.mjs). errors.log is kept whatever its
// age. Prints `rotated <path> to <path>.1` per rotation and `pruned: <n> file(s), <bytes> bytes
// freed; kept <k>` as the last line. Only regular files count: a symlink is never aged, rotated or counted.
//
// How it fails: no state directory, or an entry deleted while the walk runs (ENOENT) → a normal
// run, exit 0. A file that cannot be removed or rotated is counted as kept and named on stderr;
// exit stays 0, because the summary is still true. A directory that cannot be read or an entry that
// cannot be stat'ed for any other reason is named on stderr with its error code
// (`prune: could not read <path>: <code>`), the last line gains `; incomplete: <n> path(s) unread`,
// and the exit is 1: the counts leave out files the walk never saw, so the ledger canary records
// the prune as failed rather than as a pass. A bad --days → usage on stderr, exit 1; a --days
// below 14 → the refusal on stderr, exit 1, nothing removed.

import { lstatSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig } from "../lib/config.mjs";

/** A log rotates once it passes this many bytes. */
export const MAX_LOG_BYTES = 256 * 1024;
/** The one file that rotates: errors.log. A `.1` never rotates again. */
export const ROTATED = /^errors\.log$/;
/** The shortest window prune accepts: twice the 7-day observation week. */
export const MIN_DAYS = 14;

export function stateDir(env = process.env) {
  const xdg = env.XDG_STATE_HOME?.trim() ? env.XDG_STATE_HOME : join(env.HOME || homedir(), ".local", "state");
  return join(xdg, "skill-check");
}

/**
 * Remove files older than `days` under `dir`, then rotate the logs past `maxBytes`;
 * `{ removed, bytes, kept, rotated, unread }` (`rotated` lists the logs renamed, or named on a dry
 * run; `unread` lists `{ path, code }` for each directory or entry the walk could not read, ENOENT aside).
 */
export function prune(dir, { days = 30, now = Date.now(), dryRun = false, maxBytes = MAX_LOG_BYTES } = {}) {
  const cutoff = now - days * 24 * 3_600_000;
  const out = { removed: 0, bytes: 0, kept: 0, rotated: [], unread: [] };
  // ENOENT is a missing state directory or a concurrent delete: nothing was there to count.
  const unread = (p, err) => {
    if (err?.code === "ENOENT") return;
    const code = err?.code ?? "UNKNOWN";
    out.unread.push({ path: p, code });
    process.stderr.write(`prune: could not read ${p}: ${code}\n`);
  };
  const logs = [];
  // Files the age walk removed (or, on a dry run, would remove): a `.1` among them is not counted
  // again as replaced by a rotation, so a dry run's totals equal the real run's.
  const planned = new Set();
  const walk = (d) => {
    let names;
    try {
      names = readdirSync(d, { withFileTypes: true });
    } catch (err) {
      unread(d, err);
      return;
    }
    for (const e of names) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        try {
          if (!dryRun && readdirSync(p).length === 0) rmdirSync(p);
        } catch {
          /* left as is */
        }
        continue;
      }
      let st;
      try {
        st = lstatSync(p);
      } catch (err) {
        unread(p, err);
        continue;
      }
      // Only regular files: a symlink (to a file or a directory) is neither aged, rotated nor counted.
      if (!st.isFile()) continue;
      if (e.name === "errors.log" || st.mtimeMs >= cutoff) {
        out.kept++;
        if (ROTATED.test(e.name) && st.size > maxBytes) logs.push({ path: p, name: e.name, dir: d });
        continue;
      }
      try {
        if (!dryRun) rmSync(p, { force: true });
        out.removed++;
        planned.add(p);
        out.bytes += st.size;
      } catch (err) {
        out.kept++;
        process.stderr.write(`prune: could not remove ${p}: ${err.message}\n`);
      }
    }
  };
  walk(dir);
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
      process.stderr.write(`prune: could not rotate ${log.path}: ${err.message}\n`);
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
/** The window from argv and config: { days } or { error }; also { dryRun }. */
export function resolveDays(argv, env = process.env) {
  let days = null;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--days" && argv[i + 1] !== undefined) days = Number(argv[++i]);
    else if (argv[i] === "--dry-run") dryRun = true;
    else return { error: "usage: prune.mjs [--days N] [--dry-run]" };
  }
  if (days === null) days = readConfig({ ...env, SKILL_CHECK: undefined, SKILL_CHECK_MODE: undefined }).retentionDays;
  if (!Number.isInteger(days) || days < 0) return { error: "usage: prune.mjs [--days N] [--dry-run]" };
  if (days < MIN_DAYS) return { error: `prune.mjs refuses --days ${days}: turn records are the week's measurement; the minimum is ${MIN_DAYS}` };
  return dryRun ? { days, dryRun } : { days };
}

if (direct) {
  const r0 = resolveDays(process.argv.slice(2));
  if (r0.error) {
    process.stderr.write(`${r0.error}\n`);
    process.exit(1);
  }
  const { days, dryRun = false } = r0;
  const r = prune(stateDir(), { days, dryRun });
  for (const p of r.rotated) process.stdout.write(`${dryRun ? "would rotate" : "rotated"} ${p} to ${p}.1\n`);
  const incomplete = r.unread.length ? `; incomplete: ${r.unread.length} path(s) unread` : "";
  process.stdout.write(`pruned: ${r.removed} file(s), ${r.bytes} bytes freed${dryRun ? " (dry run)" : ""}; kept ${r.kept}${incomplete}\n`);
  if (incomplete) process.exitCode = 1;
}
