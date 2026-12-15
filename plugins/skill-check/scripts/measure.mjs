#!/usr/bin/env node
// scripts/measure.mjs — skill-check's weekly numbers, from the turn records (never a log) plus an
// independent count from Claude Code transcripts.
//
//   node scripts/measure.mjs --hours H [--pending-minutes 60] [--sample <verdict> <n>] [--now <iso>]
//
// Reads ${XDG_STATE_HOME:-~/.local/state}/skill-check/turns/<session>/<t>.{marker,verdict,block}.json
// and ~/.claude/projects/*/*.jsonl (files modified inside the window; entries timestamped inside
// it; sidechains dropped). A turn is in the window by its marker's `at`; its verdict and block
// records join to it by file key. Prints, in order:
//   transcripts   Band sessions, Band prompts by from-type, tool calls, Skill calls (the same
//                 tally as the plan's baseline.py, test/fixtures/baseline.py, so the two agree)
//   parse health  ok, or FAILED when a file or line is unreadable, a directory cannot be listed,
//                 a line is JSON but not an object, or tool_result parts exist and no tool_use
//                 part was parsed; zero Skill calls with a clean parse is a valid zero
//   records       ok, or FAILED when a turns/ directory cannot be listed, a record file cannot be
//                 read or stat'd, or a marker file modified inside the window does not parse;
//                 FAILED makes every harness's primary figure partial
//   INCOMPLETE COVERAGE / coverage: unknown (transcripts absent, or transcript parse failed),
//                 above the per-harness sections when it applies
//   per harness   markers (mode, status, skip reasons); marker coverage; verdicts by kind;
//                 verdict coverage (usable, missing, malformed, unchecked by reason, pending,
//                 unobserved-inject); the primary metric (share of usable checked Band turns,
//                 exempt-notools left out, that pass), labelled `(partial)` with a reason line when
//                 coverage is incomplete or unknown (transcripts absent, parse failed, or Codex,
//                 which has no independent count) or a checked turn lacks a usable verdict
//                 (missing, malformed, unchecked, or unobserved-inject; pending is left out); Skill calls from
//                 verdict `invoked`; declarations by source and order; recorded blocks (an upper
//                 bound on emitted) and block-unrecorded; orphans (a verdict or block with no marker)
// --sample <verdict> <n> then prints n random usable verdicts of that kind with the declared line,
// its source, `invoked`, and the request text read live from the marker's transcriptPath at the
// verdict's openerUuid (a Band envelope reduced to the message body), or `request unavailable`.
//
// How it fails: a window longer than retentionDays (config, default 30) is refused on stderr, exit
// 1, because pruning may already have removed part of it. Unreadable record files count as
// malformed and as a records failure. A path that vanished between listing and reading (ENOENT) or
// a plain file where a directory was expected (ENOTDIR) is skipped silently: there is no data
// there to miss. Every other listing, stat or read failure is counted, never dropped. Read only:
// it writes nothing.

import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../lib/config.mjs";
import { parseRecord, turnsRoot } from "../lib/records.mjs";
import { bandPrompt } from "../lib/band.mjs";

const VERDICT_KINDS = ["pass-skill", "pass-none", "pass-statement", "exempt-notools", "fail", "unchecked"];
const PASSES = new Set(["pass-skill", "pass-none", "pass-statement"]);
const INCOMING = "[INCOMING BAND MESSAGE]";
const PUSHED = "[BAND MESSAGE PUSHED";

export function parseArgs(argv) {
  const out = { hours: null, pendingMinutes: 60, sample: null, now: Date.now() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--hours") out.hours = Number(argv[++i]);
    else if (a === "--pending-minutes") out.pendingMinutes = Number(argv[++i]);
    else if (a === "--now") out.now = Date.parse(argv[++i]);
    else if (a === "--sample") out.sample = { verdict: argv[++i], n: Number(argv[++i]) };
    else return { error: `unknown argument ${a}` };
  }
  if (!(out.hours > 0)) return { error: "usage: measure.mjs --hours H [--pending-minutes 60] [--sample <verdict> <n>] [--now <iso>]" };
  if (!Number.isFinite(out.now) || !(out.pendingMinutes >= 0)) return { error: "usage: --now takes an ISO time, --pending-minutes a number" };
  if (out.sample && !(Number.isInteger(out.sample.n) && out.sample.n > 0 && typeof out.sample.verdict === "string")) return { error: "usage: --sample <verdict> <n>" };
  return out;
}

/** Each line of a file, read in chunks (a transcript can pass Node's string limit). */
function* fileLines(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let rest = "";
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const parts = (rest + buf.subarray(0, n).toString("utf8")).split("\n");
      rest = parts.pop();
      yield* parts;
    }
    if (rest) yield rest;
  } finally {
    closeSync(fd);
  }
}

/** A listing or stat failure that means "nothing is there", not "something is there and unreadable". */
const absent = (e) => e?.code === "ENOENT" || e?.code === "ENOTDIR";

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p && typeof p === "object" && p.type === "text").map((p) => (typeof p.text === "string" ? p.text : "")).join("") : "");

/** The transcript tally (baseline.py's rules) and parse health. */
export function scanTranscripts(projects, since, until) {
  const t = { files: 0, sessions: 0, prompts: 0, incoming: 0, from: { human: 0, agent: 0, other: 0 }, tools: 0, skills: 0, health: { unreadable: 0, nonJson: 0, noType: 0, toolResults: 0, toolUses: 0, unlistable: 0, nonObject: 0 } };
  let dirs;
  try {
    dirs = readdirSync(projects);
  } catch (e) {
    // No projects root is "transcripts absent"; any other failure hides every transcript.
    if (!absent(e)) t.health.unlistable++;
    return t;
  }
  for (const d of dirs) {
    let names;
    try {
      names = readdirSync(join(projects, d));
    } catch (e) {
      if (!absent(e)) t.health.unlistable++;
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const f = join(projects, d, n);
      let mtime;
      try {
        mtime = statSync(f).mtimeMs;
      } catch (e) {
        if (!absent(e)) t.health.unreadable++;
        continue;
      }
      if (mtime < since) continue;
      t.files++;
      const row = { prompts: 0, tools: 0, skills: 0 };
      try {
        for (const line of fileLines(f)) {
          if (!line.trim()) continue;
          let e;
          try {
            e = JSON.parse(line);
          } catch {
            t.health.nonJson++;
            continue;
          }
          if (!e || typeof e !== "object" || Array.isArray(e)) {
            t.health.nonObject++;
            continue;
          }
          if (typeof e.type !== "string") t.health.noType++;
          if (e.isSidechain) continue;
          const ts = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
          if (!Number.isFinite(ts) || ts < since || ts > until) continue;
          const c = e.message?.content;
          if (e.type === "user") {
            const s = textOf(c);
            if (s.startsWith(INCOMING) || s.startsWith(PUSHED)) {
              row.prompts++;
              if (s.startsWith(INCOMING)) t.incoming++;
              const b = bandPrompt(`${s.startsWith(INCOMING) ? INCOMING : "[BAND MESSAGE PUSHED INTO ACTIVE TURN]"}\n${s.slice(s.indexOf("\n") + 1)}`);
              const ft = b?.fromType;
              t.from[ft === "human" || ft === "agent" ? ft : "other"]++;
            }
            if (Array.isArray(c)) t.health.toolResults += c.filter((p) => p && p.type === "tool_result").length;
          }
          if (e.type === "assistant" && Array.isArray(c)) {
            for (const p of c) {
              if (p && typeof p === "object" && p.type === "tool_use") {
                row.tools++;
                t.health.toolUses++;
                if (p.name === "Skill") row.skills++;
              }
            }
          }
        }
      } catch {
        t.health.unreadable++;
        continue;
      }
      if (row.prompts) {
        t.sessions++;
        t.prompts += row.prompts;
        t.tools += row.tools;
        t.skills += row.skills;
      }
    }
  }
  return t;
}

const parseFailed = (h) => h.unreadable > 0 || h.unlistable > 0 || h.nonJson > 0 || h.nonObject > 0 || (h.toolResults > 0 && h.toolUses === 0);

/**
 * Every turn's records under turns/: [{ dir, t, marker, verdict, block, <kind>Mtime, <kind>Unreadable }].
 * `health` (optional) receives the listing and reading failures: { unlistable, unreadable }.
 */
export function readTurns(root, health = { unlistable: 0, unreadable: 0 }) {
  const turns = new Map();
  let sessions;
  try {
    sessions = readdirSync(root);
  } catch (e) {
    // No turns/ yet is no records; any other failure hides every record.
    if (!absent(e)) health.unlistable++;
    return [];
  }
  for (const s of sessions) {
    let names;
    try {
      names = readdirSync(join(root, s));
    } catch (e) {
      if (!absent(e)) health.unlistable++;
      continue;
    }
    for (const n of names) {
      const m = /^([0-9a-f]{32})\.(marker|verdict|block)\.json$/.exec(n);
      if (!m) continue;
      const id = `${s}/${m[1]}`;
      if (!turns.has(id)) turns.set(id, { id, dir: s, t: m[1] });
      let text = "";
      let mtime = 0;
      let unreadable = false;
      try {
        text = readFileSync(join(root, s, n), "utf8");
        mtime = statSync(join(root, s, n)).mtimeMs;
      } catch (e) {
        // Unreadable: the record is malformed, and the failure is a records failure unless the
        // file vanished after the listing (pruned in between).
        if (!absent(e)) {
          unreadable = true;
          health.unreadable++;
        }
      }
      turns.get(id)[m[2]] = parseRecord(text);
      turns.get(id)[`${m[2]}Mtime`] = mtime;
      turns.get(id)[`${m[2]}Unreadable`] = unreadable;
    }
  }
  return [...turns.values()];
}

const REQUIRED = ["session", "promptId", "verdict"];
const tally = (arr, f) => arr.reduce((o, x) => ((o[f(x)] = (o[f(x)] ?? 0) + 1), o), {});
const list = (o, keys = Object.keys(o)) => keys.map((k) => `${k} ${o[k] ?? 0}`).join(", ");
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "n/a");

/** The verdict-coverage class of one checked marker's turn. */
function classOf(turn, now, pendingMs) {
  const m = turn.marker;
  const v = turn.verdict;
  if (!v) {
    if (m.mode === "inject") return "unobserved-inject";
    if (now - Date.parse(m.at) < pendingMs) return "pending";
    return "missing";
  }
  if (v.malformed || REQUIRED.some((k) => !(k in v)) || v.promptId !== m.promptId || v.session !== m.session) return "malformed";
  if (v.verdict === "unchecked") return "unchecked";
  return "usable";
}

export function report(opts, env = process.env) {
  const lines = [];
  const now = opts.now;
  const since = now - opts.hours * 3_600_000;
  const projects = join(env.HOME || homedir(), ".claude", "projects");
  const tx = scanTranscripts(projects, since, now);
  const h = tx.health;
  // A failed scan that found no file is a parse failure, not an absence.
  const transcriptsAbsent = tx.files === 0 && !parseFailed(h);
  lines.push(`skill-check measure: window ${new Date(since).toISOString()} to ${new Date(now).toISOString()} (${opts.hours} h)`);
  lines.push(`transcripts: band sessions ${tx.sessions}; band prompts ${tx.prompts} (from-type human ${tx.from.human}, agent ${tx.from.agent}, other ${tx.from.other}); tool calls ${tx.tools}; Skill calls ${tx.skills}`);
  lines.push(parseFailed(h) ? `parse health: FAILED (unreadable files ${h.unreadable}, non-JSON lines ${h.nonJson}, entries without type ${h.noType}, tool_result parts ${h.toolResults}, tool_use parts ${h.toolUses}, unlistable directories ${h.unlistable}, non-object lines ${h.nonObject})` : "parse health: ok");

  const rh = { unlistable: 0, unreadable: 0 };
  const all = readTurns(turnsRoot(env), rh);
  // A marker that was read but does not parse has no `at`, so its turn falls out of every count;
  // one modified inside the window is a turn the figure cannot see.
  const badMarkers = all.filter((t) => t.marker?.malformed && !t.markerUnreadable && t.markerMtime >= since).length;
  const recordGaps = rh.unlistable + rh.unreadable + badMarkers;
  lines.push(recordGaps ? `records: FAILED (unlistable directories ${rh.unlistable}, unreadable record files ${rh.unreadable}, malformed markers in window ${badMarkers})` : "records: ok");
  const inWindow = (at) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= since && Date.parse(at) <= now;
  const turns = all.filter((t) => t.marker && !t.marker.malformed && inWindow(t.marker.at));
  const orphans = all.filter((t) => (!t.marker || t.marker.malformed) && (t.verdict || t.block) && ((t.verdictMtime ?? t.blockMtime ?? 0) >= since || inWindow(t.verdict?.at)));
  // Defensive dedup by the fields inside: one turn per (session, promptId).
  const seen = new Set();
  const unique = turns.filter((t) => {
    const k = `${t.marker.session}\u0000${t.marker.promptId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // Claude marker coverage against transcript Band prompts.
  const claudeBand = unique.filter((t) => (t.marker.harness ?? "claude") === "claude" && t.marker.band === true && t.marker.reason !== "pushed");
  // The independent check is unavailable when there are no transcripts, and failed when they did
  // not parse (the Band prompt count cannot be trusted); either way the primary figure is partial.
  const coverageUnknown = transcriptsAbsent ? "transcripts absent" : parseFailed(h) ? "transcript parse failed" : null;
  let incomplete = null;
  if (coverageUnknown) lines.push(`coverage: unknown (${coverageUnknown})`);
  else if (claudeBand.length < 0.95 * tx.incoming) incomplete = `markers short by ${tx.incoming - claudeBand.length} (${claudeBand.length} Band markers for ${tx.incoming} transcript Band prompts)`;
  else if (claudeBand.length > tx.incoming) incomplete = `transcripts short by ${claudeBand.length - tx.incoming} (${claudeBand.length} Band markers for ${tx.incoming} transcript Band prompts)`;
  if (incomplete) lines.push(`INCOMPLETE COVERAGE: ${incomplete}`);

  const pendingMs = opts.pendingMinutes * 60_000;
  const usableTurns = [];
  for (const harness of ["claude", "codex"]) {
    const ts = unique.filter((t) => (t.marker.harness ?? "claude") === harness);
    if (harness === "codex" && ts.length === 0) continue;
    lines.push(`== harness ${harness} ==`);
    const markers = ts.map((t) => t.marker);
    const skips = markers.filter((m) => m.status === "skip");
    lines.push(`markers: ${markers.length} (mode ${list(tally(markers, (m) => m.mode), ["observe", "inject", "block"])}; checked ${markers.length - skips.length}, skip ${skips.length}${skips.length ? `; skip reasons: ${list(tally(skips, (m) => m.reason))}` : ""})`);
    const unknownWhy = harness === "codex" ? "no independent Codex prompt count" : coverageUnknown;
    if (harness === "codex") lines.push(`coverage: unknown (${unknownWhy})`);
    else if (!transcriptsAbsent) {
      const ats = markers.map((m) => m.at).sort();
      lines.push(`marker coverage: records ${ats[0] ?? "-"} to ${ats.at(-1) ?? "-"}; transcript Band prompts ${tx.incoming}, Band markers ${claudeBand.length} (${pct(claudeBand.length, tx.incoming)})`);
    }
    const checked = ts.filter((t) => t.marker.status === "checked");
    const classes = { usable: 0, missing: 0, malformed: 0, unchecked: 0, pending: 0, "unobserved-inject": 0 };
    const uncheckedReasons = {};
    const usable = [];
    for (const t of checked) {
      const c = classOf(t, now, pendingMs);
      classes[c]++;
      if (c === "unchecked") uncheckedReasons[t.verdict.uncheckedReason ?? "unknown"] = (uncheckedReasons[t.verdict.uncheckedReason ?? "unknown"] ?? 0) + 1;
      if (c === "usable") usable.push(t);
    }
    usableTurns.push(...usable);
    const verdicts = checked.filter((t) => t.verdict && !t.verdict.malformed).map((t) => t.verdict);
    lines.push(`verdicts: ${verdicts.length} (${list(tally(verdicts, (v) => v.verdict), VERDICT_KINDS)})`);
    const un = classes.unchecked ? ` (${list(uncheckedReasons)})` : "";
    lines.push(`verdict coverage: usable ${classes.usable}, missing ${classes.missing}, malformed ${classes.malformed}, unchecked ${classes.unchecked}${un}, pending ${classes.pending}, unobserved-inject ${classes["unobserved-inject"]}`);
    const gaps = classes.missing + classes.malformed + classes.unchecked;
    const observed = gaps + classes.usable;
    const bandUsable = usable.filter((t) => t.marker.band === true && t.verdict.verdict !== "exempt-notools");
    const passed = bandUsable.filter((t) => PASSES.has(t.verdict.verdict)).length;
    // Pending turns are left out on purpose: they are inside --pending-minutes, their Stop may not
    // have run yet, and counting them would mark every report taken during use partial.
    const injectGaps = classes["unobserved-inject"];
    const partial = gaps > 0 || injectGaps > 0 || (harness === "claude" && incomplete !== null) || unknownWhy !== null || recordGaps > 0;
    lines.push(`primary${partial ? " (partial)" : ""}: ${passed} of ${bandUsable.length} usable checked Band turns pass (${pct(passed, bandUsable.length)})`);
    if (unknownWhy) lines.push(`partial: coverage unknown (${unknownWhy}), so turns with no marker cannot be counted`);
    if (gaps > 0) lines.push(`partial: ${gaps} of ${observed} observed checked turns lack a usable verdict (missing ${classes.missing}, malformed ${classes.malformed}, unchecked ${classes.unchecked})`);
    if (recordGaps > 0) lines.push(`partial: the turn records could not all be read (records FAILED above), so turns may be missing from every count`);
    if (injectGaps > 0) lines.push(`partial: ${injectGaps} checked turns ran in inject mode, which records no verdict, so they lack verdict coverage (unobserved-inject ${injectGaps})`);
    const invoked = usable.flatMap((t) => (Array.isArray(t.verdict.invoked) ? t.verdict.invoked : []));
    lines.push(`Skill calls: ${invoked.length} (from verdict invoked)`);
    if (harness === "claude") lines.push(`Skill calls in transcripts (Band sessions, baseline tally): ${tx.skills}`);
    lines.push(`Skill calls per 100 usable checked turns: ${usable.length ? ((100 * invoked.length) / usable.length).toFixed(1) : "n/a"}`);
    const decl = usable.filter((t) => t.verdict.declared && typeof t.verdict.declared === "object").map((t) => t.verdict);
    lines.push(`declarations: ${decl.length} (source ${list(tally(decl, (v) => v.declared.source), ["assistant-text", "band-reply", "last-message"])}); statementOrder ${list(tally(decl, (v) => v.statementOrder), ["before", "after", "end"])}; skillOrder ${list(tally(usable.filter((t) => t.verdict.firstSkill || (t.verdict.invoked ?? []).length).map((t) => t.verdict), (v) => v.skillOrder), ["before", "after"])}`);
    const blocks = ts.filter((t) => t.block);
    const recorded = blocks.filter((t) => !t.block.malformed && typeof t.block.session === "string" && "promptId" in t.block).length;
    lines.push(`blocks: recorded ${recorded} (an upper bound on emitted), block-unrecorded ${blocks.length - recorded}`);
  }
  lines.push(`orphans: ${orphans.length}`);

  if (opts.sample) {
    const pool = usableTurns.filter((t) => t.verdict.verdict === opts.sample.verdict);
    const chosen = [...pool].sort(() => Math.random() - 0.5).slice(0, opts.sample.n);
    lines.push(`sample ${opts.sample.verdict}: ${chosen.length} of ${pool.length}`);
    for (const t of chosen) {
      const v = t.verdict;
      lines.push(`- turn ${t.id} (${v.harness ?? "claude"})`);
      lines.push(`  declared: ${v.declared ? `${v.declared.text} (${v.declared.source})` : "-"}`);
      lines.push(`  invoked: ${JSON.stringify(v.invoked ?? [])}`);
      const req = requestText(t.marker.transcriptPath, v.openerUuid);
      lines.push(req === null ? "  request unavailable" : `  request: ${req}`);
    }
  }
  return lines;
}

/** The request text of the entry `uuid` in `path`, the Band envelope reduced to its body; null when unavailable. */
export function requestText(path, uuid) {
  if (typeof path !== "string" || !path || typeof uuid !== "string" || !existsSync(path)) return null;
  try {
    for (const line of fileLines(path)) {
      if (!line.includes(uuid)) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (e?.uuid !== uuid) continue;
      const s = textOf(e.message?.content ?? e.content);
      const b = bandPrompt(s);
      return (b?.words ?? s).replace(/\s+/g, " ").trim().slice(0, 300);
    }
  } catch {
    return null;
  }
  return null;
}

const direct = (() => {
  try {
    return process.argv[1] && statSync(process.argv[1]).ino === statSync(new URL(import.meta.url).pathname).ino;
  } catch {
    return false;
  }
})();
if (direct) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    process.stderr.write(`${opts.error}\n`);
    process.exit(1);
  }
  const { retentionDays } = readConfig({ ...process.env, SKILL_CHECK: undefined, SKILL_CHECK_MODE: undefined });
  if (opts.hours > retentionDays * 24) {
    process.stderr.write(`measure.mjs refuses a ${opts.hours} h window: it is longer than retentionDays (${retentionDays} days), so pruning may already have removed part of it\n`);
    process.exit(1);
  }
  process.stdout.write(`${report(opts).join("\n")}\n`);
}
