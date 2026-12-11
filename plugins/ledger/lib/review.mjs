// review.mjs — the cross-lab review: run other labs' models over the branch's diff, record one
// cc_reviews row per lab for the HEAD commit, and decide the review gate from those rows.
//
// Rows are keyed by the repository's top-level folder (`cwd`) and the full HEAD sha, so a review
// run from a subfolder and a push from the root see the same rows. Each finding carries a
// severity, `blocking`, `should` or `nit` (untagged → should), kept in `findings_json`. Verdicts:
//   pass            the lab replied PASS
//   pass-with-nits  every finding is a nit
//   findings        at least one blocking or should finding (the markdown is in `findings`)
//   unavailable     the lab could not be run: no binary, non-zero exit, timeout, empty reply (`reason`)
//   addressed       `review addressed "<why>"`: the human-approved override of an earlier commit's findings (lab `ledger`)
//   waived          `review waive "<why>"`, typed by the human as a prompt: they let this commit through (lab `ledger`, `reason`)
//
// The state of HEAD (headState), strictest first:
//   waived       any waived row for HEAD                                → allow
//   findings     some lab's latest row is findings, after the last addressed row → deny (gate)
//   addressed    an addressed row for HEAD and no later findings        → allow
//   none         no row for HEAD at all                                 → deny (gate) / notice (advise)
//   unavailable  every lab's latest row is unavailable                  → allow with a notice
//   pass         every other lab passed, some maybe with nits           → allow (notice naming nits and unavailable labs)
//
// `review.mode` (user file only): off → nothing runs; advise → never denies, notices instead;
// gate (default) → denies `none` and `findings`. The state binds to the HEAD sha: a new commit
// needs its own review or waive.
//
// The review loop: every sha on the branch (base..HEAD) that has a lab row is one round, in the
// order they were first reviewed. `review` names the round it runs as; past `review.maxRounds`
// it stops and says to ask the human (waive, or continue with `--force-round`).
//
// The judge (lib/ledger-judge.mjs over the shared lib/judge.mjs) checks every "this finding is resolved" claim: an outstanding
// blocking or should finding (see `outstanding`) that a lab's new reply drops or lists only as a
// nit, and every outstanding finding on an earlier commit when the agent runs `review addressed
// "<why>"`. Each is asked once, with the finding and the change since the round that first raised
// it (`since` on the item, 0.4.6): the files it names at HEAD and their diff first, then the tests
// that refer to them, the receipt for a finding about it, and the other changed files; when its
// named identifiers are gone from the tree, the passage says so first (see judgeItems). `no` keeps it open (`judge: "no"` in
// findings_json; the row stays or becomes `findings`, the gate stays closed); `yes` resolves it;
// `unverified` (no judge, or it failed) resolves it fail-open and the gate's notice says so.
//
// Since 0.4.10 each finding carries `receipt`, the sha256 of the pattern-check receipt it was raised
// under (texts kept in cc_meta as `receipt:<sha>`); when the receipt changed since, the judge gets
// the receipt diff and the current receipt, which is authoritative (see judgeItems). A claudex-loop
// Codex inspection that APPROVED exactly this base..HEAD change stands in for the codex lab
// (lib/review/claudex.mjs).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { transaction } from "./db.mjs";
import { logError } from "./failopen.mjs";
import { nowIso } from "./time.mjs";
import { newId } from "./ids.mjs";
import { keptOutputLines, parseItems, receiptSection, renderKeptOutput, severityCounts, which } from "./review/common.mjs";
import { ask as askJudge, focusPattern, judgeCommand, passageFor, quotations, RECEIPT_CHANGED_QUESTION } from "./ledger-judge.mjs";
import { findApproval } from "./review/claudex.mjs";
import * as codex from "./review/codex.mjs";
import * as kimi from "./review/kimi.mjs";
import * as claude from "./review/claude.mjs";
import * as glm from "./review/glm.mjs";

export const ADAPTERS = Object.freeze({ codex, kimi, claude, glm });
export const REVIEW_TIMEOUT_MS = 240_000;
// Bounds of review.timeoutSeconds in whole seconds; config.mjs holds the same two numbers for the
// loader (importing this module there would close a cycle through failopen.mjs). Change both.
export const REVIEW_TIMEOUT_MIN_S = 60;
export const REVIEW_TIMEOUT_MAX_S = 1800;

/** The seconds review.timeoutSeconds gives `lab`, or null when it names none or the value is out of bounds. */
function labTimeoutSeconds(reviewConfig, lab) {
  const map = reviewConfig?.timeoutSeconds;
  if (!map || typeof map !== "object" || Array.isArray(map) || !Object.hasOwn(map, lab)) return null;
  const s = map[lab];
  return Number.isInteger(s) && s >= REVIEW_TIMEOUT_MIN_S && s <= REVIEW_TIMEOUT_MAX_S ? s : null;
}

/**
 * The timeout in milliseconds for one lab: its review.timeoutSeconds entry when that is a whole
 * number of seconds within bounds, else `fallbackMs`. Bounds are re-checked here because an
 * in-process caller may hand in config the loader never saw.
 */
export function labTimeoutMs(reviewConfig, lab, fallbackMs = REVIEW_TIMEOUT_MS) {
  const s = labTimeoutSeconds(reviewConfig, lab);
  return s === null ? fallbackMs : s * 1000;
}
export const META_LAB = "ledger";
export const DEFAULT_MAX_ROUNDS = 3;
// Every git call has a deadline: the CLI's (a whole-branch diff can take a while) and the hook's,
// well inside the PreToolUse hook's 10-second budget. `gh pr view` (one API call) gets its own.
export const GIT_TIMEOUT_MS = 60_000;
export const HOOK_GIT_TIMEOUT_MS = 3_000;
export const GH_TIMEOUT_MS = 5_000;
// The empty tree: the base of a diff of a branch's root commit.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function git(cwd, args, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, killSignal: "SIGKILL" });
  if (r.error) throw new Error(`git ${args[0]}: ${r.error.code === "ETIMEDOUT" ? `timed out after ${Math.round(timeoutMs / 1000)}s` : r.error.message}`);
  if (r.status !== 0) {
    const err = new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim() || `exit ${r.status}`}`);
    err.gitStatus = r.status;
    err.gitStderr = r.stderr ?? "";
    throw err;
  }
  return r.stdout;
}

/** The error gitHead throws when `cwd` is not in a repository or the repository has no commit. */
export class NotARepository extends Error {}

/**
 * { top, head } for the repository `cwd` is in (head: the full sha, read once). Throws
 * NotARepository when `cwd` is not in one or it has no commit yet; any other failure (git missing,
 * a timeout) throws a plain Error.
 */
export function gitHead(cwd, opts = {}) {
  let top;
  try {
    top = git(cwd, ["rev-parse", "--show-toplevel"], opts).trim();
  } catch (err) {
    if (/not a git repository/i.test(err.gitStderr ?? "")) throw new NotARepository(`${cwd} is not in a git repository`);
    throw err;
  }
  try {
    return { top, head: git(top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], opts).trim() };
  } catch (err) {
    if (err.gitStatus === 1) throw new NotARepository(`${top} has no commit yet`);
    throw err;
  }
}

/** The checked-out branch's short name; null when HEAD is detached. */
export function currentBranch(top, opts = {}) {
  try {
    return git(top, ["symbolic-ref", "-q", "--short", "HEAD"], opts).trim() || null;
  } catch {
    return null;
  }
}

/** Every value of git config `key` in `top` (`--get-all`); [] when unset. */
function gitConfig(top, key, opts = {}) {
  try {
    return git(top, ["config", "--get-all", key], opts).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

const LS_REMOTE = fileURLToPath(new URL("./ls-remote.mjs", import.meta.url));

/**
 * The environment for a remote lookup from a hook: nothing may prompt. An empty GIT_ASKPASS is
 * taken by git over `core.askPass` and SSH_ASKPASS and runs nothing, GIT_TERMINAL_PROMPT=0 then
 * refuses the terminal; SSH_ASKPASS is dropped and SSH_ASKPASS_REQUIRE=never, and ssh runs with
 * BatchMode=yes (no password, passphrase or host-key question) on the ssh command the repository
 * already uses. ssh keeps the first value it is given for an option, so `-o BatchMode=yes` goes
 * right after the executable, ahead of the command's own options (a `-o BatchMode=no` there
 * loses). lib/ls-remote.mjs adds `-c core.askPass= -c credential.helper=` so no credential
 * helper (a keychain dialog) runs either.
 */
export function quietRemoteEnv(top, env = process.env) {
  const out = { ...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" };
  delete out.SSH_ASKPASS;
  const configured = gitConfig(top, "core.sshCommand", { timeoutMs: HOOK_GIT_TIMEOUT_MS })[0];
  const ssh = env.GIT_SSH_COMMAND || configured || (env.GIT_SSH ? `'${env.GIT_SSH.replace(/'/g, `'\\''`)}'` : "ssh");
  const [, exe, rest] = /^\s*((?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+)(.*)$/s.exec(ssh) ?? [null, ssh, ""];
  out.GIT_SSH_COMMAND = `${exe} -o BatchMode=yes${rest}`;
  delete out.GIT_SSH;
  return out;
}

/**
 * The sha `remote` has at exactly `ref` now: { sha } or { sha: null, why }. `git ls-remote` runs
 * through lib/ls-remote.mjs, which gives it a process group of its own and kills the whole group
 * after GH_TIMEOUT_MS, so no transport helper outlives the hook; nothing can prompt
 * (quietRemoteEnv). Where process groups do not exist only git is killed, and `why` says so.
 */
function lsRemote(top, remote, ref, env = process.env) {
  const r = spawnSync(process.execPath, [LS_REMOTE, remote, ref, String(GH_TIMEOUT_MS)], {
    cwd: top,
    env: quietRemoteEnv(top, env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: GH_TIMEOUT_MS + 2_000,
    killSignal: "SIGKILL",
  });
  let res = null;
  try {
    res = JSON.parse(String(r.stdout ?? "").trim().split("\n").at(-1));
  } catch {
    /* reported below */
  }
  if (!res) return { sha: null, why: `git ls-remote ${remote} gave no answer (${r.error ? r.error.message : `exit ${r.status}`})` };
  if (res.timedOut) return { sha: null, why: `git ls-remote ${remote} timed out after ${GH_TIMEOUT_MS / 1000}s${res.group ? "" : " (only git itself could be stopped; its transport helpers may still be running)"}` };
  if (res.error) return { sha: null, why: `git ls-remote ${remote} failed (${res.error})` };
  if (res.status !== 0) return { sha: null, why: `git ls-remote ${remote} could not read it (exit ${res.status})` };
  const line = String(res.stdout ?? "")
    .split("\n")
    .map((l) => l.split("\t"))
    .find(([sha, name]) => name === ref && /^[0-9a-f]{40}$/i.test(sha));
  return line ? { sha: line[0].toLowerCase() } : { sha: null, why: `${remote} has no ${ref}` };
}

/** The commit `ref` names in `top`, as a full sha; throws when it names none. */
function commitOf(top, ref, opts = {}) {
  try {
    return git(top, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], opts).trim();
  } catch {
    throw new Error(`${ref} does not name a commit in ${top}`);
  }
}

/**
 * The base of `head`'s branch, as a sha (null: the branch starts at a root commit, diffed against
 * the empty tree). The merge-base with origin/main, else with a local main or master, when it is
 * not `head` itself; else the base the branch's first review recorded (ROOT_BASE for "from the
 * root"), while it is still an ancestor of `head`; else head's parent. Storing the resolved base
 * in every row keeps the round count stable on a branch with no main to measure from.
 */
export function defaultBase(db, top, head, branch) {
  for (const ref of ["origin/main", "main", "master"]) {
    try {
      const mb = git(top, ["merge-base", head, ref]).trim();
      if (mb && mb !== head) return mb;
    } catch {
      /* no such ref, or no common history */
    }
  }
  if (branch) {
    const first = db.prepare("SELECT base_ref FROM cc_reviews WHERE cwd = ? AND branch = ? AND lab <> ? AND base_ref IS NOT NULL ORDER BY id ASC LIMIT 1").get(top, branch, META_LAB);
    if (first?.base_ref === ROOT_BASE) return null;
    if (first) {
      try {
        git(top, ["merge-base", "--is-ancestor", first.base_ref, head]);
        return first.base_ref;
      } catch {
        /* the branch was rewritten past its first base */
      }
    }
  }
  try {
    return commitOf(top, `${head}~1`);
  } catch {
    return null;
  }
}

// The base_ref stored for a review whose base is the root (diffed against the empty tree), so a
// branch's later reviews keep counting from the root instead of from the root commit.
export const ROOT_BASE = EMPTY_TREE;

/** The bare insert, for use inside a transaction that is already open; returns the new row's id. */
function insertRowTx(db, r) {
  const res = db.prepare("INSERT INTO cc_reviews (session_id, cwd, head_sha, base_ref, branch, lab, model, verdict, findings, findings_json, reason, output, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    r.sessionId ?? null,
    r.cwd,
    r.head,
    r.base ?? null,
    r.branch ?? null,
    r.lab,
    r.model ?? null,
    r.verdict,
    r.findings ?? null,
    r.items?.length ? JSON.stringify(r.items) : null,
    r.reason ?? null,
    r.output ?? null,
    r.at,
  );
  return Number(res.lastInsertRowid);
}

/** One row in its own write transaction (the waive, addressed and other meta rows). */
function insertRow(db, dbPath, r) {
  return transaction(db, () => insertRowTx(db, r), dbPath);
}

const short = (sha) => String(sha).slice(0, 8);

/**
 * The findings text of a lab row, rendered from its items (0.4.12): every open item as
 * `<n>. [<severity>] <id>: <text>` (a `fault-tolerance:` kind after the id, continuation lines
 * indented, the item's `note` in parentheses), then one `dismissed: <id> (<disposition>, at
 * <sha8>)` line per dismissed item. "" when nothing is open or dismissed. The review output, the
 * push denial and `review status` all print this stored text, so the id a person reads is the id
 * that is stored.
 */
export function findingsText(items) {
  const lines = [];
  let n = 0;
  for (const i of items ?? []) {
    if (i.resolved) continue;
    const [first, ...more] = String(i.text ?? "").split("\n");
    const body = [`${++n}. [${i.severity}] ${i.id ? `${i.id}: ` : ""}${i.kind ? `${i.kind}: ` : ""}${first}`, ...more.map((l) => `   ${l}`)].join("\n");
    lines.push(i.note ? `${body} (${i.note})` : body);
  }
  for (const i of items ?? []) if (i.dismissed) lines.push(`dismissed: ${i.id} (${i.dismissed.disposition}, at ${short(i.dismissed.sha)})`);
  return lines.join("\n");
}

const DISMISSED_SUFFIX = /; (\d+|all) dismissed$/;

/**
 * A lab row made consistent with its items (0.4.12): a row with items stores
 * `findingsText(items)` as its findings; a row where any item carries `dismissed` also gets its
 * verdict re-derived (verdictOf) and its reason a `; <n> dismissed` (or `; all dismissed`)
 * suffix. A row with no items (pass, unavailable) is returned as it is. The only place a lab
 * row's verdict and findings text are derived from items.
 */
export function settle(row) {
  const items = row.items ?? [];
  if (!items.length) return row;
  const out = { ...row, findings: findingsText(items) || null };
  const dismissed = items.filter((i) => i.dismissed).length;
  if (dismissed) {
    out.verdict = verdictOf(items);
    const base = String(row.reason ?? "").replace(DISMISSED_SUFFIX, "");
    const tail = items.some((i) => !i.resolved) ? `${dismissed} dismissed` : "all dismissed";
    out.reason = base ? `${base}; ${tail}` : tail;
  }
  return out;
}

/**
 * Inside an open transaction: mark the row's items that a dismissal covers (one on the row's own
 * sha, or one in `eligible`, the ancestor dismissals that passed the carry test before the
 * transaction), settle the row, insert it, and return the stored row with its `id`.
 */
function publishLabRowTx(db, row, { eligible = new Set() } = {}) {
  let items = (row.items ?? []).map((i) => ({ ...i }));
  const ids = items.filter((i) => i.id && !i.resolved).map((i) => i.id);
  if (ids.length && row.lab !== META_LAB) {
    const found = db
      .prepare(`SELECT * FROM cc_dismissals WHERE cwd = ? AND lab = ? AND finding_id IN (${ids.map(() => "?").join(",")}) ORDER BY at, id`)
      .all(row.cwd, row.lab, ...ids);
    for (const d of found) {
      if (d.head_sha !== row.head && !eligible.has(d.id)) continue;
      items = items.map((i) => (i.id === d.finding_id && !i.resolved ? { ...i, resolved: true, dismissed: { id: d.id, disposition: d.disposition, by: d.by, at: d.at, sha: d.head_sha } } : i));
    }
  }
  const settled = settle({ ...row, items });
  const id = insertRowTx(db, settled);
  return { ...settled, id };
}

/** The newest cc_dismissals row per finding for `lab`'s open ids, on a sha other than `head`. */
function ancestorDismissals(db, top, lab, head, items) {
  const ids = items.filter((i) => i.id && !i.resolved).map((i) => i.id);
  if (!ids.length) return [];
  const rows = db
    .prepare(`SELECT * FROM cc_dismissals WHERE cwd = ? AND lab = ? AND head_sha <> ? AND finding_id IN (${ids.map(() => "?").join(",")}) ORDER BY at, rowid`)
    .all(top, lab, head, ...ids);
  const newest = new Map();
  for (const d of rows) newest.set(d.finding_id, d);
  return [...newest.values()];
}

function isAncestorSha(top, a, b) {
  try {
    git(top, ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch (err) {
    if (err.gitStatus === 1) return false;
    return null;
  }
}

/**
 * Which ancestor dismissals carry to this row's items (plan 2.5), checked before the write
 * transaction so git never runs under the lock: { eligible: Set<dm-id>, lines, seen: Set<dm-id> }.
 * A dismissal on a commit that is not an ancestor of HEAD does not apply and says nothing; one
 * that fails the carry test leaves the finding open with a line saying why.
 */
function carriedDismissals(db, top, lab, head, items) {
  const eligible = new Set();
  const seen = new Set();
  const lines = [];
  for (const d of ancestorDismissals(db, top, lab, head, items)) {
    seen.add(d.id);
    const item = items.find((i) => i.id === d.finding_id);
    const ancestor = isAncestorSha(top, d.head_sha, head);
    if (ancestor === false) continue;
    const r = ancestor === null ? { ok: false, why: "could not be checked (git failed)" } : citedPaths(top, d.head_sha, head, [d.text, item.text]);
    if (r.ok) eligible.add(d.id);
    else lines.push(`  ${lab} raised ${d.finding_id} again (dismissed at ${short(d.head_sha)} as ${d.disposition}); ${r.why}, so it is open again`);
  }
  return { eligible, lines, seen };
}

/** Ancestor dismissals of the stored row's open items that were recorded after the carry check ran. */
function lateDismissals(db, top, lab, head, items, seen) {
  return ancestorDismissals(db, top, lab, head, items).filter((d) => !seen.has(d.id));
}

/**
 * Publish one lab row: every writer of a lab row (a review's record, the carried rows, the rows
 * `addressed` writes, a dismissal's superseding row) goes through here, so a dismissal committed
 * by another writer is reconciled under the same write lock. Returns the stored row; callers
 * print and decide from it, never from the row they passed in.
 */
export function publishLabRow(db, dbPath, row, opts = {}) {
  return transaction(db, () => publishLabRowTx(db, row, opts), dbPath);
}

/** A row's findings items (from findings_json); [] when none. */
export function rowItems(row) {
  if (!row?.findings_json) return [];
  try {
    return JSON.parse(row.findings_json);
  } catch {
    return [];
  }
}

const countsText = (c) => `${c.blocking} blocking, ${c.should} should, ${c.nit} nit`;

/**
 * The branch's review rounds: one per sha in `base..head` (every ancestor of `head` when `base`
 * is null) that has a lab row (not waive or addressed), ordered by its first review.
 * @returns {Array<{ round, sha, rows }>}
 */
export function branchRounds(db, top, base, head) {
  let shas;
  try {
    shas = new Set(git(top, ["rev-list", base ? `${base}..${head}` : head]).split("\n").filter(Boolean));
  } catch {
    shas = new Set();
  }
  const groups = new Map();
  for (const r of db.prepare("SELECT * FROM cc_reviews WHERE cwd = ? AND lab <> ? ORDER BY id ASC").all(top, META_LAB)) {
    if (!shas.has(r.head_sha)) continue;
    if (!groups.has(r.head_sha)) groups.set(r.head_sha, []);
    groups.get(r.head_sha).push(r);
  }
  return [...groups.entries()].map(([sha, rows], i) => ({ round: i + 1, sha, rows }));
}

/** The round `head` is (or would be) on this branch. */
function roundOf(rounds, head) {
  const at = rounds.findIndex((r) => r.sha === head);
  return at >= 0 ? at + 1 : rounds.length + 1;
}

/** The items of a row: findings_json when present, else parsed from its findings text. */
function itemsOf(row) {
  const items = rowItems(row);
  return items.length || !row?.findings ? items : parseItems(row.findings);
}

/** Open blocking and should items. */
const openSerious = (items) => items.filter((i) => !i.resolved && (i.severity === "blocking" || i.severity === "should"));

/** File paths a finding names (`dir/file.ext`, optionally with `:line`). */
export function namedFiles(text) {
  return [...new Set([...String(text).matchAll(/([A-Za-z0-9_.\/-]+\.[A-Za-z0-9]+)(?::\d+)?/g)].map((m) => m[1].replace(/^\.\//, "")))];
}

const QUOTES = { "`": "`", '"': '"', "'": "'" };
const LINE_REF = /:(\d+)(?:-\d+)?/g;
const extOf = (p) => (/\.([A-Za-z0-9]+)$/.exec(p.split("/").pop() ?? "") ?? [])[1] ?? null;

/** The quoted spans of `text`: [{ value, start, end }], `end` just past the closing quote. */
function quotedSpans(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const close = QUOTES[text[i]];
    if (!close) continue;
    const j = text.indexOf(close, i + 1);
    if (j < 0) break;
    out.push({ value: text.slice(i + 1, j), start: i, end: j + 1 });
    i = j;
  }
  return out;
}

/**
 * Whether a dismissal on `fromSha` carries to the same finding raised again on `toSha` (0.4.12,
 * plan 2.5): every path the findings cite must resolve to exactly one tracked path, and none of
 * those paths may have changed or been renamed since. The rule leans toward reopening; any git
 * failure reopens. Returns { ok: true, paths } or { ok: false, why }.
 */
export function citedPaths(top, fromSha, toSha, texts) {
  // NFC path → every spelling git tracks under it, in either commit. A key that names two files in
  // the same commit (`café` in NFC and in NFD) is ambiguous: a citation of it does not carry.
  const tracked = new Map();
  const ambiguousKeys = new Set();
  try {
    for (const sha of [fromSha, toSha]) {
      const inSha = new Map();
      for (const p of git(top, ["ls-tree", "-r", "-z", "--name-only", sha]).split("\0").filter(Boolean)) {
        const key = p.normalize("NFC");
        if (!tracked.has(key)) tracked.set(key, new Set());
        tracked.get(key).add(p);
        if (inSha.has(key) && inSha.get(key) !== p) ambiguousKeys.add(key);
        inSha.set(key, p);
      }
    }
  } catch {
    return { ok: false, why: "could not be checked (git failed)" };
  }
  const paths = [...tracked.keys()];
  const exts = new Set(paths.map(extOf).filter(Boolean));
  const basenames = new Set(paths.map((p) => p.split("/").pop()).filter((b) => !b.includes(".")));
  const resolve = (c) => {
    if (tracked.has(c)) return { path: c };
    const hits = paths.filter((p) => p.endsWith(`/${c}`));
    return hits.length === 1 ? { path: hits[0] } : hits.length ? { ambiguous: true } : { unresolved: true };
  };
  const resolved = new Set();
  let blocked = null;
  const block = (why) => {
    blocked ??= why;
  };
  for (const raw of texts) {
    const text = String(raw ?? "").normalize("NFC");
    // { value, strict, quoted, start, end, pass }: `start`/`end` is the text the candidate came from;
    // pass 0 (quoted spans, line references) resolves first, then pass 1 (whitespace tokens), then
    // pass 2 (namedFiles matches). A later candidate inside the text of one that resolved is a
    // fragment of that citation and is dropped (REV-03: `docs/naïve.md` is not also `ve.md`).
    const candidates = [];
    const spans = quotedSpans(text);
    // A quoted span is a path candidate when it has a slash or a dot, or when it names a tracked
    // path or a tracked extensionless basename (`Makefile`), a trailing line number stripped.
    const spanPath = (v) => {
      const t = v.replace(/:\d+(?:-\d+)?$/, "").replace(/^\.\//, "");
      return /[/.]/.test(t) || tracked.has(t) || basenames.has(t) ? t : null;
    };
    for (const s of spans) {
      const v = spanPath(s.value);
      if (v) candidates.push({ value: v, strict: true, quoted: true, start: s.start, end: s.end, pass: 0 });
    }
    // Every `X:N`: X runs back to a quote, parenthesis, whitespace or the start; a line number right
    // after a closing quote belongs to that quoted span. Inside a quoted span, X is the whole quoted
    // text before the line number, spaces kept, when that resolves; else it runs back to whitespace
    // or the span's start, and must resolve like any other cited path.
    const lineRefsOk = [];
    for (const m of text.matchAll(LINE_REF)) {
      const k = m.index;
      const span = spans.find((s) => s.end === k);
      if (span) {
        lineRefsOk.push(spanPath(span.value));
        continue;
      }
      const inside = spans.find((s) => k > s.start && k < s.end);
      if (inside) {
        const whole = text.slice(inside.start + 1, k).replace(/^\.\//, "");
        let x = k;
        if (whole && resolve(whole).path) x = inside.start + 1;
        else while (x > inside.start + 1 && !/\s/.test(text[x - 1])) x--;
        const value = text.slice(x, k).replace(/^\.\//, "");
        if (value) candidates.push({ value, strict: true, quoted: true, start: x, end: k, pass: 0 });
        lineRefsOk.push(value || null);
        continue;
      }
      let x = k;
      while (x > 0 && !/[\s`"'(]/.test(text[x - 1])) x--;
      const value = text.slice(x, k).replace(/^\.\//, "");
      if (value) candidates.push({ value, strict: true, quoted: false, start: x, end: k, pass: 0 });
      lineRefsOk.push(value || null);
    }
    const unquoted = spans.reduceRight((t, s) => t.slice(0, s.start) + " ".repeat(s.end - s.start) + t.slice(s.end), text);
    // namedFiles's pattern, kept here for each match's position.
    for (const m of unquoted.matchAll(/([A-Za-z0-9_.\/-]+\.[A-Za-z0-9]+)(?::\d+)?/g)) {
      const f = m[1].replace(/^\.\//, "");
      candidates.push({ value: f, strict: f.includes("/") || exts.has(extOf(f)), quoted: false, start: m.index, end: m.index + m[1].length, pass: 2 });
    }
    for (const m of unquoted.matchAll(/\S+/g)) {
      const t = m[0].replace(/^[(\[{<]+/, "").replace(/[)\]}>.,;:!?]+$/, "").replace(/:\d+(?:-\d+)?$/, "");
      if (!t) continue;
      if (t.includes("/") || tracked.has(t) || basenames.has(t)) candidates.push({ value: t.replace(/^\.\//, ""), strict: t.includes("/") || exts.has(extOf(t)), quoted: false, start: m.index, end: m.index + m[0].length, pass: 1 });
    }
    candidates.sort((a, b) => a.pass - b.pass);
    const resolvedHere = new Set();
    const resolvedRanges = [];
    for (const c of candidates) {
      if (c.pass > 0 && resolvedRanges.some(([s0, e0]) => c.start >= s0 && c.end <= e0)) continue;
      const r = resolve(c.value);
      if (r.path && ambiguousKeys.has(r.path)) block("cites an ambiguous path");
      else if (r.path) {
        resolved.add(r.path);
        resolvedHere.add(c.value);
        resolvedRanges.push([c.start, c.end]);
      } else if (r.ambiguous) block("cites an ambiguous path");
      else if (c.quoted || c.strict) block("cites a path that does not resolve");
    }
    // Orphans: a line number on no resolved path, and a tracked path with a space or a non-ASCII
    // character whose basename the text names while the whole path did not resolve.
    if (lineRefsOk.some((v) => !v || !resolvedHere.has(v))) block("cites a line number on no path that resolves");
    for (const p of paths) {
      if (!/[\s\u0080-￿]/.test(p) || resolved.has(p)) continue;
      if (text.includes(p.split("/").pop())) block("cites a path that does not resolve");
    }
  }
  if (blocked) return { ok: false, why: blocked };
  if (!resolved.size) return { ok: false, why: "cites no path that resolves" };
  const gitPaths = [...resolved].flatMap((p) => [...tracked.get(p)]);
  try {
    const f = git(top, ["diff", "--name-status", "-z", "-M", "--no-ext-diff", fromSha, toSha]).split("\0");
    for (let i = 0; i < f.length; ) {
      const st = f[i] ?? "";
      if (/^[RC]/.test(st)) {
        if (st.startsWith("R") && (gitPaths.includes(f[i + 1]) || gitPaths.includes(f[i + 2]))) return { ok: false, why: `cites ${f[i + 1]}, which was renamed` };
        i += 3;
      } else i += st ? 2 : 1;
    }
    const changed = git(top, ["diff", "--name-only", "-z", "--no-ext-diff", fromSha, toSha, "--", ...gitPaths.map((p) => `:(literal)${p}`)]).split("\0").filter(Boolean);
    if (changed.length) return { ok: false, why: `${changed[0]} changed since` };
  } catch {
    return { ok: false, why: "could not be checked (git failed)" };
  }
  return { ok: true, paths: gitPaths };
}

const words = (t) => new Set(String(t).toLowerCase().match(/[a-z0-9]+/g) ?? []);

/**
 * Whether `item` from an earlier review is still listed as serious among `items` (same text, or
 * same first file and most words shared). A finding relisted only as a nit counts as dropped: the
 * downgrade goes to the judge like a removal.
 */
export function stillListed(item, items) {
  return openSerious(items).some((other) => sameFinding(item, other));
}

const normText = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * How strongly `a` and `b` are the same finding: 2 for equal normalized text, else the share of
 * words they have in common when they name the same first file and share at least half, else 0.
 * Severity, `resolved` and `dismissed` play no part.
 */
function matchScore(a, b) {
  if (normText(a.text) === normText(b.text)) return 2;
  const file = namedFiles(a.text)[0] ?? null;
  if (!file || namedFiles(b.text)[0] !== file) return 0;
  const w = words(a.text);
  const o = words(b.text);
  const shared = [...w].filter((x) => o.has(x)).length;
  const ratio = shared / Math.max(1, new Set([...w, ...o]).size);
  return ratio >= 0.5 ? ratio : 0;
}

/** Whether two items are the same finding (stillListed's test without its serious-only filter, 0.4.12). */
export function sameFinding(a, b) {
  return matchScore(a, b) > 0;
}

/** One-to-one matches between `as` and `bs`, strongest first: [[i, j], …]. `ok(a, b)` can veto a pair. */
function pairUp(as, bs, ok = () => true) {
  const pairs = [];
  as.forEach((a, i) =>
    bs.forEach((b, j) => {
      if (!ok(a, b)) return;
      const score = matchScore(a, b);
      if (score) pairs.push({ i, j, score });
    }),
  );
  pairs.sort((x, y) => y.score - x.score || x.i - y.i || x.j - y.j);
  const usedA = new Set();
  const usedB = new Set();
  const out = [];
  for (const { i, j } of pairs) {
    if (usedA.has(i) || usedB.has(j)) continue;
    usedA.add(i);
    usedB.add(j);
    out.push([i, j]);
  }
  return out;
}

/**
 * Every item that has an id in `lab`'s rows of the branch's rounds, newest row first by id, one
 * copy per id (the newest), whatever its state: open, resolved by the judge, dismissed, or a nit.
 */
export function identityHistory(rounds, lab) {
  const rows = rounds
    .flatMap((r) => r.rows)
    .filter((r) => r.lab === lab)
    .sort((x, y) => y.id - x.id);
  const seen = new Map();
  for (const row of rows) for (const it of rowItems(row)) if (it.id && !seen.has(it.id)) seen.set(it.id, it);
  return [...seen.values()];
}

/** The earliest `at` of `lab`'s rows on `sha` in the rounds; null when there is none. */
function firstAt(rounds, lab, sha) {
  const ats = rounds
    .flatMap((r) => r.rows)
    .filter((r) => r.lab === lab && r.head_sha === sha)
    .map((r) => r.at)
    .sort();
  return ats[0] ?? null;
}

/**
 * A new id and raisedAt for an item that has none. A legacy item (read from a stored row on
 * `stored`) takes the earliest lab-row time on its `since` commit (else that row's commit), even
 * when that commit is HEAD (REV-04: a legacy finding re-listed on the same HEAD is not new). A new
 * reply item (`stored` null) takes its first round's time only when `since` is an earlier commit.
 */
function freshId(item, { rounds, lab, head, at }, stored = null) {
  const sha = stored ? (item.since ?? stored) : item.since && item.since !== head ? item.since : null;
  const first = sha ? firstAt(rounds, lab, sha) : null;
  return { ...item, id: newId("fd"), raisedAt: first ?? at };
}

/**
 * Step 1 of finding identity: each open serious reply item that repeats an owed item (one to
 * one, strongest match first) takes its id and raisedAt; a legacy owed item gets its id here.
 * The same owed item also gives the repeat its `since` and receipt hash (`tag(item, prev)` fills
 * them, prev null for a new item), so all four fields come from one match.
 * Returns { items, repeated }: `repeated` is the set of owed indexes a reply item repeats, so
 * every other owed item is dropped and goes to the judge (one reply item repeats one owed item).
 */
function matchOwed(items, before, ctx, tag = (it) => it) {
  const prevs = new Array(items.length).fill(null);
  const repeated = new Set();
  const serious = (a) => !a.resolved && (a.severity === "blocking" || a.severity === "should");
  if (before) {
    for (const [i, j] of pairUp(items, before.items, (a) => serious(a))) {
      prevs[i] = before.items[j];
      repeated.add(j);
    }
  }
  const out = items.map((it, i) => {
    const prev = prevs[i];
    const tagged = tag(it, prev);
    if (!prev) return tagged;
    const o = prev.id ? prev : freshId(prev, ctx, before.row.head_sha);
    return { ...tagged, id: o.id, raisedAt: o.raisedAt };
  });
  return { items: out, repeated };
}

/**
 * Steps 2 and 3 of finding identity, after the judge step (0.4.12): a reply item still without an
 * id takes, one to one, the id and raisedAt of the same finding in `history` or among the judged
 * items the judge resolved, whose ids are not already claimed; a judged item the judge resolved
 * whose id is claimed this way folds into the claiming item as `judgedFrom` and leaves the list.
 * A judged item the judge did not resolve keeps its id, and no reply item may take it. Anything
 * still without an id gets a new one. Returns the row's final items: the reply items, then the
 * judged items that remain.
 */
export function assignIds(items, { rounds, lab, head, at, history = [], judged = [], stored = null, replyStored = false }) {
  const ctx = { rounds, lab, head, at };
  const reply = [...items];
  let rest = [...judged];
  const claimed = new Set([...reply.map((i) => i.id), ...rest.filter((j) => !j.resolved).map((j) => j.id)].filter(Boolean));
  const pool = [];
  const inPool = new Set();
  for (const c of [...rest.filter((j) => j.resolved && j.id), ...history]) {
    if (claimed.has(c.id) || inPool.has(c.id)) continue;
    inPool.add(c.id);
    pool.push(c);
  }
  const open = reply.map((it, i) => (it.id ? -1 : i)).filter((i) => i >= 0);
  const pairs = pairUp(
    open.map((i) => reply[i]),
    pool,
  );
  for (const [k, j] of pairs) {
    const i = open[k];
    const match = pool[j];
    const folded = rest.find((x) => x.resolved && x.id === match.id);
    reply[i] = { ...reply[i], id: match.id, raisedAt: match.raisedAt ?? at, ...(folded ? { judgedFrom: { severity: folded.severity, judge: folded.judge } } : {}) };
    if (folded) rest = rest.filter((x) => x !== folded);
  }
  // `stored` is the commit of the row the judged items (and, with `replyStored`, the items given)
  // were read from: those are legacy items, dated from their first round.
  return [...reply.map((it) => (it.id ? it : freshId(it, ctx, replyStored ? stored : null))), ...rest.map((it) => (it.id ? it : freshId(it, ctx, stored)))];
}

/**
 * Each lab's outstanding blocking and should findings on this branch: for every lab with a row in
 * `rounds` (the current commit's earlier rows included), its latest row that is not
 * `unavailable`, where a row supersedes the lab's current one only when it is on the same commit
 * or a descendant of it (a later review of an ancestor did not read the descendant's change, so
 * it clears nothing). When that row has open serious items and no `addressed` row came after it
 * on a commit between it and `head`, { lab, row, round, items }. A lab that was skipped or
 * unavailable keeps its findings outstanding.
 * @returns {Map<string, { lab, row, round, items }>}
 */
export function outstanding(db, top, rounds, head) {
  const known = new Map();
  const isAncestor = (a, b) => {
    if (a === b) return true;
    const key = `${a}\0${b}`;
    if (!known.has(key)) {
      try {
        git(top, ["merge-base", "--is-ancestor", a, b]);
        known.set(key, true);
      } catch {
        known.set(key, false);
      }
    }
    return known.get(key);
  };
  const roundOfSha = new Map(rounds.map((r) => [r.sha, r.round]));
  const rows = rounds.flatMap((r) => r.rows).sort((x, y) => x.id - y.id);
  const byLab = new Map();
  for (const row of rows) {
    if (row.verdict === "unavailable") continue;
    const prev = byLab.get(row.lab);
    if (!prev || isAncestor(prev.row.head_sha, row.head_sha)) byLab.set(row.lab, { lab: row.lab, row, round: roundOfSha.get(row.head_sha) });
  }
  const addressedAfter = (row) =>
    db
      .prepare("SELECT head_sha FROM cc_reviews WHERE cwd = ? AND lab = ? AND verdict = 'addressed' AND id > ?")
      .all(top, META_LAB, row.id)
      .some((a) => isAncestor(row.head_sha, a.head_sha) && isAncestor(a.head_sha, head));
  const out = new Map();
  for (const [lab, entry] of byLab) {
    const items = openSerious(itemsOf(entry.row));
    if (items.length && !addressedAfter(entry.row)) out.set(lab, { ...entry, items });
  }
  return out;
}

/** Whether a finding is about the pattern-check receipt: the lab tagged it `fault-tolerance:`, or it names `.pattern-check`. The word "receipt" alone does not count. */
export function aboutReceipt(item) {
  return item?.kind === "fault-tolerance" || /\.pattern-check\b/i.test(String(item?.text ?? ""));
}

/**
 * The identifiers a finding names: its backticked spans that are identifier-shaped (`foo`,
 * `foo()`, `a.b.foo`, normalized to the last segment), at least 3 characters, and not a file
 * (`isPath(span)`, a path in the tree). Bare words never count: too many English words match.
 */
export function namedSymbols(text, isPath = () => false) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/`([^`\n]+)`/g)) {
    const span = m[1].trim().replace(/\(\)$/, "").replace(/^[^\w$]+|[^\w$]+$/g, "");
    if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(span) || isPath(span)) continue;
    const name = span.split(".").at(-1);
    if (name.length >= 3) out.push(name);
  }
  return [...new Set(out)];
}

/** Whether `path` looks like a test file. */
export const isTestPath = (path) => /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]*\.py$/.test(path);

const REGION_CONTEXT_LINES = 15;
const REGION_MAX_LINES = 61;
const NO_ANCHOR_LINES = 60;
const CORE_CONTEXT_LINES = 3;

/** The cited line ranges for `path` in a finding: `path:N` or `path:N-M`, as [from, to]. */
function citedLines(text, path, matches) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/([A-Za-z0-9_.\/-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?/g)) {
    if (!matches(m[1].replace(/^\.\//, ""), path)) continue;
    const a = Number(m[2]);
    out.push([a, Math.max(a, Number(m[3] ?? a))]);
  }
  return out;
}

/** Windows of ±REGION_CONTEXT_LINES around `ranges`, merged, each at most REGION_MAX_LINES long. */
function windows(ranges, n, { merge = true } = {}) {
  const w = ranges.map(([a, b]) => [Math.max(1, a - REGION_CONTEXT_LINES), Math.min(n, b + REGION_CONTEXT_LINES)]).filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of w) {
    const last = merged.at(-1);
    if (merge && last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged.flatMap(([a, b]) => {
    const parts = [];
    for (let s = a; s <= b; s += REGION_MAX_LINES) parts.push([s, Math.min(b, s + REGION_MAX_LINES - 1)]);
    return parts;
  });
}

/**
 * The regions of `path` at `sha` to show the judge, [{ path, from, to, text, rank }], or
 * [{ path, missing: true }] when the tree at `sha` has no such file, [{ path, unreadable: true }] when it
 * does but reading it failed: rank 0 around each cited line (never merged
 * with the rest), rank 1 around lines naming one of the finding's identifiers, rank 2 around the
 * lines changed since (`hunkRanges`), or the first lines when there is no anchor at all. Cited
 * lines are carried from the finding's commit to `sha` through `sinceHunks` (diffHunks), and a
 * region whose citation moved says where it was cited and where it is now.
 */
function regionsAt(top, sha, path, { cited, focus, hunkRanges, sinceHunks = [] }) {
  let text;
  try {
    text = git(top, ["show", `${sha}:${path}`]);
  } catch {
    // Only the tree saying the path is absent counts as deletion; any other failure is a read error.
    let absent = false;
    try {
      absent = !git(top, ["ls-tree", "-z", sha, "--", path]).split("\0").some((e) => e.endsWith(`\t${path}`));
    } catch {}
    return [absent ? { path, missing: true } : { path, unreadable: true }];
  }
  if (text.includes("\0")) return [{ path, from: 1, to: 1, text: "(binary file)", rank: 2 }];
  const lines = text.replace(/\n$/, "").split("\n");
  const n = lines.length;
  const symbolLines = focus ? lines.flatMap((l, i) => (focus.test(l) ? [[i + 1, i + 1]] : [])) : [];
  // Citations are as of when the finding was raised: each is carried to HEAD through the diff
  // since then, and one past the end of the file now is clamped to its last lines, paired with its
  // core so the lookup below cannot miss.
  const cites = cited.map(([a, b]) => {
    const [first, last] = [moveLine(sinceHunks, a), moveLine(sinceHunks, b)];
    const moved = [first.from, Math.max(first.from, last.to)];
    const at = [Math.min(moved[0], n), Math.min(moved[1], n)];
    return { asked: [a, b], moved, how: first.how ?? last.how, at, core: [Math.max(1, at[0] - CORE_CONTEXT_LINES), Math.min(n, at[1] + CORE_CONTEXT_LINES)] };
  });
  const ranked = [
    // Each citation's windows carry its index, so a fragment of a split window keeps its citation.
    ...cites.flatMap((c, i) => windows([c.at], n).map(([a, b]) => (Math.max(a, c.at[0]) <= Math.min(b, c.at[1]) ? [a, b, 0, i] : [a, b, 1]))).sort((x, y) => x[0] - y[0]),
    ...windows(symbolLines, n).map((w) => [...w, 1]),
    ...windows(hunkRanges, n).map((w) => [...w, 2]),
  ];
  // A cited region gives way only to one around the same cited lines, so a citation whose window
  // sits inside another's (both clamped at a file edge) keeps its own core and bare lines.
  const sameCite = (k, r) => r[2] !== 0 || String(cites[k[3]].at) === String(cites[r[3]].at);
  const kept = [];
  for (const r of ranked) if (!kept.some((k) => k[2] <= r[2] && k[0] <= r[0] && k[1] >= r[1] && sameCite(k, r))) kept.push(r);
  if (!kept.length && n) kept.push([1, Math.min(n, NO_ANCHOR_LINES), 2]);
  const show = (from, to) =>
    lines
      .slice(from - 1, to)
      .map((l, i) => `${String(from + i).padStart(4)}| ${l}`)
      .join("\n");
  const span = ([a, b]) => (a === b ? `line ${a}` : `lines ${a}-${b}`);
  const pastEnd = (c) => (c.asked[0] > n && (c.moved[0] > n || c.how === "removed") ? `(cited line ${c.asked[0]} is past the end: the file has ${n} lines at HEAD)\n` : "");
  const movedNote = (c) => {
    if (c.how === "removed") return `(cited at ${span(c.asked)} when the finding was raised; those lines were removed since, shown around ${span(c.at)} at HEAD)\n`;
    if (c.how === "rewritten") return `(cited at ${span(c.asked)} when the finding was raised; those lines were rewritten since, now ${span(c.at)} at HEAD)\n`;
    return c.how === "moved" ? `(cited at ${span(c.asked)} when the finding was raised; that code is now at ${span(c.at)} at HEAD)\n` : "";
  };
  return kept.map(([from, to, rank, ci]) => {
    const region = { path, from, to, rank, text: show(from, to) };
    // The region's own citation: overlapping windows of nearby citations each keep theirs.
    const cite = rank === 0 ? cites[ci] : null;
    if (!cite) return region;
    let [core, [a, b]] = [cite.core, cite.at];
    if (core[0] < from || core[1] > to) {
      // A fragment of a window split for length: a core bounded to the start of its own cited lines.
      [a, b] = [Math.max(cite.at[0], from), Math.min(cite.at[1], to)];
      core = [Math.max(from, a - CORE_CONTEXT_LINES), Math.min(to, a + CORE_CONTEXT_LINES)];
    }
    const bare = Math.min(b, a + 2);
    const note = pastEnd(cite) + movedNote(cite);
    return { ...region, text: note + region.text, core: { from: core[0], to: core[1], text: note + show(core[0], core[1]), bare: { from: a, to: bare, text: note + show(a, bare) } } };
  });
}

/** The hunks of a one-file `git diff -U0`, [{ oldStart, oldCount, newStart, newCount }]; [] for a file added in it. */
export function diffHunks(diff) {
  if (/^--- \/dev\/null$/m.test(String(diff))) return [];
  return [...String(diff).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({
    oldStart: Number(m[1]),
    oldCount: Number(m[2] ?? 1),
    newStart: Number(m[3]),
    newCount: Number(m[4] ?? 1),
  }));
}

/** The new-side line ranges a `git diff -U0` touched. */
function newSideRanges(diff) {
  return [...String(diff).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => {
    const a = Number(m[1]);
    return [Math.max(1, a), Math.max(1, a) + Math.max(1, Number(m[2] ?? 1)) - 1];
  });
}

/**
 * Where old-side `line` is on the new side of `hunks` (diffHunks, in file order): { from, to, how },
 * `how` null when it did not move, "moved" when only lines above it changed, "rewritten" (the new
 * side of its hunk) or "removed" (beside where it was) when its own line changed.
 */
export function moveLine(hunks, line) {
  let delta = 0;
  for (const h of hunks) {
    // A zero-count old side is an insertion after line oldStart.
    if (h.oldCount === 0) {
      if (line <= h.oldStart) break;
      delta += h.newCount;
      continue;
    }
    if (line < h.oldStart) break;
    if (line < h.oldStart + h.oldCount) {
      const at = Math.max(1, h.newStart);
      return h.newCount ? { from: at, to: at + h.newCount - 1, how: "rewritten" } : { from: at, to: at, how: "removed" };
    }
    delta += h.newCount - h.oldCount;
  }
  return { from: line + delta, to: line + delta, how: delta ? "moved" : null };
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * Keep the receipt text the labs read under `receipt:<sha256>` in cc_meta (0.4.10), once per
 * distinct text, so a later round can show the judge what changed. A failure is one errors.log
 * line; the later judge then says the earlier text is not on record.
 */
export function storeReceipt(db, dbPath, sha, text, env = process.env) {
  if (!sha || text == null) return;
  try {
    transaction(db, () => db.prepare("INSERT INTO cc_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(`receipt:${sha}`, text), dbPath);
  } catch (err) {
    logError("review", `receipt snapshot not stored: ${err.message}`, env);
  }
}

/**
 * The receipt text stored under `sha` as { text }, { text: null } when none was stored, or
 * { text: null, unreadable: true } with one errors.log line when the read itself failed.
 */
export function loadReceipt(db, sha, env = process.env) {
  try {
    return { text: db.prepare("SELECT value FROM cc_meta WHERE key = ?").get(`receipt:${sha}`)?.value ?? null };
  } catch (err) {
    logError("review", `receipt snapshot ${String(sha).slice(0, 8)} not readable: ${err.message}; judged without the earlier text`, env);
    return { text: null, unreadable: true };
  }
}

/** `git diff --no-index` of two texts, from a scratch folder removed afterwards; null when git fails. */
export function textDiff(before, after, env = process.env) {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), "ledger-receipt-"));
    writeFileSync(join(dir, "receipt.before.md"), before);
    writeFileSync(join(dir, "receipt.after.md"), after);
    const r = spawnSync("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "-U3", "receipt.before.md", "receipt.after.md"], { cwd: dir, encoding: "utf8", timeout: GIT_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 });
    // --no-index exits 1 when the files differ: that is the answer, not a failure.
    if (r.error || (r.status !== 0 && r.status !== 1)) return null;
    return r.stdout;
  } catch (err) {
    logError("review", `receipt diff not built: ${err.message}; the judge gets the earlier text whole`, env);
    return null;
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (err) {
        logError("review", `receipt diff scratch folder ${dir} not removed: ${err.message}`, env);
      }
    }
  }
}

/** The quotations of `text` that occur on a removed line of `diff`. */
export function removedQuotes(text, diff) {
  const removed = String(diff ?? "")
    .split("\n")
    .filter((l) => l.startsWith("-") && !l.startsWith("---"))
    .map((l) => l.slice(1));
  return quotations(text).filter((q) => removed.some((l) => l.includes(q)));
}

/**
 * Ask the judge about each item against the change from the head where it was first raised
 * (`item.since`; `fromSha` for a row written before 0.4.6, or when `since` is no longer a commit)
 * to `toSha`. The passage (see passageFor) holds the finding; then, when every file it names
 * resolves to exactly one path at `since`, each identifier it names that was in one of those files
 * then and occurs nowhere in the tree at `toSha`, as evidence (the judge still decides: a rename can
 * keep the bug); then the named files as they are at `toSha` around the relevant lines, their diff,
 * the changed test files that refer to them, the receipt for a finding about it, and every other
 * changed file; when nothing changed at
 * all it says so. Returns the items with `since` and `judge` (and `resolved` unless `no`).
 */
async function judgeItems({ db, dbPath, config, env, top, fromSha, toSha, items, receipt, receiptSha, receiptUnreadable = false }) {
  // The current receipt, read here when the caller passed none (`review addressed`), so an item's
  // stored hash is always compared with a real current one (0.4.10).
  const currentReceipt = () => {
    if (receiptSha === undefined) {
      const r = newestReceipt(top, env);
      if (receipt === undefined) receipt = r.text;
      receiptSha = r.sha ?? null;
      receiptUnreadable = Boolean(r.unreadable);
    }
    return { text: receipt ?? null, sha: receiptSha, unreadable: receiptUnreadable };
  };
  const windows = new Map();
  const changedSince = (sha) => {
    if (!windows.has(sha)) {
      try {
        windows.set(sha, git(top, ["diff", "--name-only", sha, toSha]).split("\n").filter(Boolean));
      } catch {
        windows.set(sha, null);
      }
    }
    return windows.get(sha);
  };
  const diffOf = (sha, paths, flags = []) => {
    try {
      return git(top, ["diff", ...flags, sha, toSha, "--", ...paths]);
    } catch {
      return "";
    }
  };
  const renameMaps = new Map();
  /** Map of old path to new path for each rename (R status only) from `sha` to `toSha`. */
  const renamesSince = (sha) => {
    if (!renameMaps.has(sha)) {
      const map = new Map();
      try {
        const f = git(top, ["diff", "--name-status", "-z", "-M", "--no-ext-diff", sha, toSha]).split("\0");
        for (let i = 0; i < f.length; ) {
          const status = f[i] ?? "";
          if (/^[RC]/.test(status)) {
            if (status.startsWith("R")) map.set(f[i + 1], f[i + 2]);
            i += 3;
          } else i += status ? 2 : 1;
        }
      } catch {}
      renameMaps.set(sha, map);
    }
    return renameMaps.get(sha);
  };
  const trees = new Map();
  const treeAt = (sha) => {
    if (!trees.has(sha)) {
      try {
        trees.set(sha, git(top, ["ls-tree", "-r", "-z", "--name-only", sha]).split("\0").filter(Boolean));
      } catch {
        trees.set(sha, []);
      }
    }
    return trees.get(sha);
  };
  /** true, false, or null when git could not say. */
  const occurs = (sha, word, paths = []) => {
    try {
      git(top, ["grep", "-q", "-w", "-F", "-e", word, sha, "--", ...paths.map((p) => `:(literal)${p}`)]);
      return true;
    } catch (err) {
      return err.gitStatus === 1 ? false : null;
    }
  };
  const matches = (f, c) => c === f || c.endsWith(`/${f}`) || f.endsWith(`/${c}`);
  // An exact path wins; an abbreviated one resolves to every path it could mean.
  const candidates = (paths, f) => (paths.includes(f) ? [f] : paths.filter((c) => matches(f, c)));
  const resolveIn = (paths, names) => [...new Set(names.flatMap((f) => candidates(paths, f)))];
  const eachExactlyOne = (paths, names) => names.length > 0 && names.every((f) => candidates(paths, f).length === 1);
  const out = [];
  for (const item of items) {
    let since = item.since ?? fromSha;
    let changed = changedSince(since);
    if (changed === null && since !== fromSha) {
      since = fromSha;
      changed = changedSince(since);
    }
    const judged = { ...item, since };
    const files = namedFiles(item.text);
    const isPath = (span) => treeAt(since).some((c) => matches(span, c)) || treeAt(toSha).some((c) => matches(span, c));
    const symbols = namedSymbols(item.text, isPath);
    const atSince = resolveIn(treeAt(since), files);
    // Evidence for the judge, never a verdict: a rename can keep the bug under a new name.
    const absent = eachExactlyOne(treeAt(since), files)
      ? symbols.flatMap((s) => {
          const where = atSince.filter((p) => occurs(since, s, [p]) === true);
          return where.length && occurs(toSha, s) === false ? [{ name: s, files: where, since: since.slice(0, 8) }] : [];
        })
      : [];
    // Resolved against the whole tree first, so an unchanged exact path never falls through to a
    // changed file that merely shares its suffix.
    // A named path renamed since `since` and gone at `toSha` is read under its new name, and its
    // diff pairs both names so the judge sees the edit, not the whole file as added.
    const sourceOf = new Map();
    const named = [
      ...new Set(
        resolveIn([...new Set([...treeAt(toSha), ...treeAt(since)])], files).map((p) => {
          const to = !treeAt(toSha).includes(p) && renamesSince(since).get(p);
          if (!to) return p;
          sourceOf.set(to, p);
          return to;
        }),
      ),
    ];
    const withSource = (paths) => paths.flatMap((p) => (sourceOf.has(p) ? [sourceOf.get(p), p] : [p]));
    const renameFlags = sourceOf.size ? ["-M"] : [];
    const targets = changed ? named.filter((p) => changed.includes(p)) : [];
    const diff = targets.length ? diffOf(since, withSource(targets), renameFlags) : "";
    const focus = focusPattern(symbols);
    const zeroContext = (path) => {
      try {
        return git(top, ["diff", "-U0", ...renameFlags, since, toSha, "--", ...withSource([path])]);
      } catch {
        return "";
      }
    };
    const current = named.flatMap((path) => {
      const u0 = targets.includes(path) ? zeroContext(path) : "";
      const cited = withSource([path]).flatMap((p) => citedLines(item.text, p, matches));
      return regionsAt(top, toSha, path, { cited, focus, hunkRanges: newSideRanges(u0), sinceHunks: diffHunks(u0) });
    });
    let text = null;
    if (aboutReceipt(item)) {
      if (receipt === undefined) receipt = newestReceipt(top, env).text;
      text = receipt;
    }
    // The receipt changed since this finding was raised: the judge sees the edit and the current
    // text, which is authoritative, and is asked whether the finding still applies (0.4.10).
    let receiptChange = null;
    if (item.receipt) {
      const now = currentReceipt();
      // A receipt that exists but cannot be read is not an edit: the finding is judged as before.
      if (!now.unreadable && item.receipt !== now.sha) {
        const stored = loadReceipt(db, item.receipt, env);
        const old = stored.text;
        const rdiff = old != null ? textDiff(old, now.text ?? "", env) : null;
        receiptChange = { diff: rdiff, old, oldUnreadable: Boolean(stored.unreadable), quotes: rdiff ? removedQuotes(item.text, rdiff) : [], current: now.text };
      }
    }
    const stems = [...targets, ...atSince].map((p) => p.split("/").at(-1).replace(/\.[^.]*$/, "")).filter((s) => s.length >= 3);
    const refersTo = focusPattern([...stems, ...symbols]);
    const tests = [];
    const others = [];
    for (const path of changed ?? []) {
      if (targets.includes(path) || [...sourceOf.values()].includes(path)) continue;
      const d = diffOf(since, [path]);
      let head = "";
      if (isTestPath(path) && refersTo) {
        try {
          head = git(top, ["show", `${toSha}:${path}`]);
        } catch {}
      }
      if (refersTo && isTestPath(path) && (refersTo.test(head) || refersTo.test(d))) tests.push({ path, diff: d });
      else others.push({ path, diff: d });
    }
    const passage = passageFor(`[${item.severity}] ${item.text}`, diff, { current, tests, absent, focus: symbols, receipt: text, receiptChange, others, nothingChanged: changed?.length === 0 });
    const r = await askJudge({ db, dbPath, config, env, passage, ...(receiptChange ? { question: RECEIPT_CHANGED_QUESTION } : {}) });
    out.push(r.verdict === "no" ? { ...judged, resolved: false, judge: "no" } : { ...judged, resolved: true, judge: r.verdict });
  }
  return out;
}

/** The verdict for a set of items: findings when any open blocking/should, pass-with-nits when only open nits, else pass. */
export function verdictOf(items) {
  const open = items.filter((i) => !i.resolved);
  if (open.some((i) => i.severity !== "nit")) return "findings";
  return open.length ? "pass-with-nits" : "pass";
}

const itemLine = (i) => `[${i.severity}] ${i.id ? `${i.id}: ` : ""}${i.text.split("\n")[0]}`;
/** For a finding resolved by absence, the names that are gone; else "". */

/**
 * `ledger review [--base <ref>] [--labs a,b] [--force-round]`: every lab in parallel, one row
 * each for HEAD; refuses a round past review.maxRounds unless forced. HEAD and the base are
 * resolved to shas once, and the diff is taken between those shas, so the commit the rows name
 * is the commit the labs read even if HEAD moves while they run. `--base` changes only the diff
 * the labs read: the rounds, the outstanding findings and the base recorded in each row always
 * come from the branch's own base (defaultBase), so a narrower diff cannot drop a finding
 * without the judge. `timeoutMs` is the fallback for a lab review.timeoutSeconds does not name
 * (labTimeoutMs); the CLI never passes it, so in use it is REVIEW_TIMEOUT_MS.
 * @returns {Promise<{ code: number, text: string }>}
 */
export async function runReview({ db, dbPath, cwd, env = process.env, config, labs = null, base = null, forceRound = false, claudex = [], sessionId = null, cli = "ledger", now = () => Date.now(), timeoutMs = REVIEW_TIMEOUT_MS }) {
  let top, head, branch, branchBase, baseSha, diff;
  try {
    ({ top, head } = gitHead(cwd));
    branch = currentBranch(top);
    branchBase = defaultBase(db, top, head, branch);
    baseSha = base ? commitOf(top, base) : branchBase;
    diff = git(top, ["diff", baseSha ?? EMPTY_TREE, head]);
  } catch (err) {
    return { code: 1, text: `refused ${err.message}; nothing reviewed` };
  }
  const range = `${baseSha ? short(baseSha) : "root"}..${short(head)}`;
  const list = labs ?? config.review?.labs ?? ["codex"];
  if (!list.length) return { code: 1, text: "refused review.labs is empty; nothing reviewed" };
  const max = config.review?.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const rounds = branchRounds(db, top, branchBase, head);
  const round = roundOf(rounds, head);
  if (round > max && !forceRound) {
    return {
      code: 1,
      text: `stopped: this would be review round ${round} for this branch, and review.maxRounds is ${max}. Ask the human: they can type ${waiveAsk(top, head)} as their whole prompt in a Claude Code session, or you continue with \`${cli} review --force-round\`.`,
    };
  }
  // The newest pattern-check receipt in the repository, when one exists, goes in front of the
  // diff so the labs can hold the "how it fails" rows against the code (0.3.3).
  const receipt = newestReceipt(top, env);
  const receiptSha = receipt.sha ?? null;
  storeReceipt(db, dbPath, receiptSha, receipt.text, env);
  const input = receiptSection(receipt.text) + diff;
  // A claudex-loop Codex inspection of exactly this base..HEAD change, against the current
  // receipt, with an APPROVED verdict stands in for the codex lab (0.4.10; lib/review/claudex.mjs).
  const approval = list.includes("codex") && diff.trim() && baseSha ? findApproval({ top, base: baseSha, head, receipt, config, env, paths: claudex, cwd }) : null;
  const results = await Promise.allSettled(
    list.map(async (lab) => {
      if (!diff.trim()) return { verdict: "pass", findings: null, items: [], model: null, reason: `empty diff ${range}` };
      if (lab === "codex" && approval) return approval.result;
      const adapter = ADAPTERS[lab];
      if (!adapter) throw new Error(`unknown lab ${lab}; supported: ${Object.keys(ADAPTERS).join(", ")}`);
      return adapter.run({ diff: input, timeoutMs: labTimeoutMs(config.review, lab, timeoutMs), env, config: config.review ?? {} });
    }),
  );
  // Each lab's serious findings still open on this branch, this commit's earlier rows included:
  // a finding the new reply drops or downgrades goes to the judge, and a lab that is unavailable
  // or not run this time carries its findings onto this commit. Every finding keeps `since`, the
  // head of the round that first raised it (0.4.6), so the judge sees every change since then.
  const owed = outstanding(db, top, rounds, head);
  // The findings text of every row is rendered from its items when it is published (settle), so
  // the carried annotation lives on the item as `note`.
  const carried = (entry, reason, output = null) => ({
    verdict: "findings",
    items: entry.items.map((it) => ({ ...it, since: it.since ?? entry.row.head_sha, note: `from round ${entry.round}` })),
    model: entry.row.model,
    reason,
    output,
  });
  const out = [`review of ${short(head)} (${range}) in ${top}, round ${round} of ${max}${round > max ? " (forced)" : ""}:`];
  let anyFindings = false;
  const record = (lab, given, judged = [], fromRound = null) => {
    // Dismissals on an ancestor commit that the carry test lets through (git runs here, outside
    // the write lock); one on HEAD's own sha is applied by publishLabRow under the lock.
    const carry = carriedDismissals(db, top, lab, head, given.items ?? []);
    const stored = publishLabRow(db, dbPath, { sessionId, cwd: top, head, base: branchBase ?? ROOT_BASE, branch, lab, model: given.model, verdict: given.verdict, findings: given.findings, items: given.items, reason: given.reason ?? null, output: given.output ?? null, at: given.at ?? nowIso(now()) }, { eligible: carry.eligible });
    const r = { ...stored, carried: given.carried };
    const model = r.model ? ` (${r.model})` : "";
    if (r.verdict === "findings") {
      anyFindings = true;
      out.push(`${lab}: findings${model}: ${countsText(severityCounts(r.items))}${r.carried ? ` · ${r.reason}` : ""}`, indent(r.findings));
    } else if (r.verdict === "pass-with-nits") out.push(`${lab}: pass with nits${model}: ${countsText(severityCounts(r.items))}${r.reason ? ` · ${r.reason}` : ""}`, indent(r.findings));
    else if (r.verdict === "unavailable") out.push(`${lab}: unavailable: ${r.reason}`);
    else out.push(`${lab}: pass${model}${r.reason ? ` · ${r.reason}` : ""}`);
    // A lab that timed out or exited non-zero: each stream's byte count and last lines (0.4.14).
    if (r.output) out.push(indent(keptOutputLines(r.output).join("\n")));
    for (const it of judged) out.push(`  judge ${it.judge}: ${itemLine(it)} (round ${fromRound})`);
    for (const it of r.items ?? []) if (it.dismissed && it.dismissed.sha !== head) out.push(`  dismissed carried: ${it.id} (${lab}, ${it.dismissed.disposition}, from ${short(it.dismissed.sha)})`);
    out.push(...carry.lines);
    // The lab row is committed. This read only reports dismissals that came too late for it; they
    // were not applied to the stored row, so a failed read leaves those findings open (the stored
    // verdict stands) and says so instead of throwing after the write.
    let late = [];
    try {
      late = lateDismissals(db, top, lab, head, r.items ?? [], carry.seen);
    } catch (err) {
      out.push(`  ${lab}: late dismissals could not be read (${err?.message ?? err}); any dismissal recorded while this review ran stays open until the next review; run review status`);
    }
    for (const d of late) out.push(`  ${lab} ${d.finding_id}: a dismissal at ${short(d.head_sha)} was recorded while this review ran; it stays open until the next review`);
  };
  for (let i = 0; i < list.length; i++) {
    const lab = list[i];
    const res = results[i];
    // A rejection from runProcess carries the lab's kept output (timeout or non-zero exit).
    let r = res.status === "fulfilled" ? res.value : { verdict: "unavailable", reason: res.reason?.message ?? String(res.reason), model: null, findings: null, items: [], output: res.reason?.output ? renderKeptOutput(res.reason.output) : null };
    const before = owed.get(lab);
    const at = nowIso(now());
    const ids = { rounds, lab, head, at };
    if (r.verdict === "unavailable") {
      if (before) {
        const c = carried(before, `unavailable (${r.reason}); its findings from round ${before.round} stay open`, r.output);
        record(lab, { ...c, items: assignIds(c.items, { ...ids, stored: before.row.head_sha, replyStored: true }), carried: true, at });
      } else record(lab, { ...r, at });
      continue;
    }
    // A finding the lab lists again keeps the `since` of the one it repeats; a new one starts here.
    // Likewise its receipt hash (0.4.10): a repeat keeps the hash of the receipt it was first raised
    // under (none, for an item from before 0.4.10); a new item gets the current receipt's.
    // Both come from the owed item matchOwed pairs it with, the same one that gives its id (REV-02).
    const tagged = (it, prev) => {
      const out = { ...it, since: it.since ?? (prev ? (prev.since ?? before.row.head_sha) : head) };
      const rs = it.receipt ?? (prev ? (prev.receipt ?? null) : receiptSha);
      if (rs) out.receipt = rs;
      return out;
    };
    const owedMatch = matchOwed(r.items ?? [], before, ids, tagged);
    if (r.items?.length) r = { ...r, items: owedMatch.items };
    const judged = [];
    const dropped = before ? before.items.filter((_, j) => !owedMatch.repeated.has(j)) : [];
    if (dropped.length) {
      judged.push(...(await judgeItems({ db, dbPath, config, env, top, fromSha: before.row.head_sha, toSha: head, items: dropped, receipt: receipt.text, receiptSha, receiptUnreadable: Boolean(receipt.unreadable) })));
    }
    const noted = judged.map((it) => (it.judge === "no" ? { ...it, note: `from round ${before.round}; the judge says it is not resolved` } : it));
    const items = assignIds(r.items ?? [], { ...ids, history: identityHistory(rounds, lab), judged: noted, stored: before?.row.head_sha ?? null });
    if (dropped.length) r = { ...r, items, verdict: verdictOf(items) };
    else r = { ...r, items };
    record(lab, { ...r, at }, judged, before?.round);
  }
  for (const [lab, entry] of owed) {
    if (list.includes(lab)) continue;
    const at = nowIso(now());
    const c = carried(entry, `not run this time; its findings from round ${entry.round} stay open`);
    record(lab, { ...c, items: assignIds(c.items, { rounds, lab, head, at, stored: entry.row.head_sha, replyStored: true }), carried: true, at });
  }
  if (anyFindings) {
    out.push(
      round < max
        ? `next: fix the blocking and should findings, commit, and run \`${cli} review\` again (round ${round + 1} of ${max}); a finding that is wrong, intentional or does not matter: ask the human to type its review dismiss line (review status lists them).`
        : `round ${round} of ${max} reached: ask the human: they can type ${waiveAsk(top, head)} as their whole prompt in a Claude Code session, or you continue with \`${cli} review --force-round\`.`,
    );
  }
  return { code: 0, text: out.join("\n") };
}

function indent(text) {
  return String(text ?? "")
    .split("\n")
    .map((l) => `  ${l}`)
    .join("\n");
}

// ---- The human's verbs: review dismiss and review waive (0.4.12) ----
//
// Both are applied only when they arrive as a prompt the human typed: the UserPromptSubmit hook
// builds its context with via "prompt-hook", the only ledger path that carries the human's own
// text. The CLI refuses them before the store opens (scripts/ledger.mjs), and both functions
// check `via` first, so an agent cannot record either one, with or without `--by`.

export const HUMAN_VERBS = Object.freeze(["dismiss", "waive"]);
export const DISPOSITIONS = Object.freeze(["wrong", "intentional", "doesnt-matter"]);
export const REASON_MAX = 1000;
const FD_RE = /^fd-[a-z0-9]+$/;

/** A word for a paste-ready line: quoted when it holds whitespace or a quote. */
const word = (s) => (/[\s"'\\]/.test(s) ? JSON.stringify(s) : s);

/**
 * The paste-ready line for the human to type, from what the refused call carried. Waive names the
 * repository and HEAD it would apply to (git only, never the store); the reason is always left
 * as `"<their reason>"`, since the agent must not compose it.
 */
export function humanLine(verb, fields = {}, cwd = process.cwd()) {
  if (verb === "dismiss") {
    const id = FD_RE.test(fields.findingId ?? "") ? fields.findingId : "<fd-id>";
    const disposition = DISPOSITIONS.includes(fields.disposition) ? fields.disposition : DISPOSITIONS.join("|");
    return `review dismiss ${id} ${disposition} "<their reason>"`;
  }
  const folder = fields.in ? resolvePath(cwd, fields.in) : cwd;
  try {
    const { top, head } = gitHead(folder, { timeoutMs: HOOK_GIT_TIMEOUT_MS });
    return `review waive --in ${word(top)} --head ${head} "<their reason>"`;
  } catch {
    return `review waive --in ${word(folder)} "<their reason>"`;
  }
}

/** The refusal for a dismiss or waive that did not arrive as the human's typed prompt (no `refused ` prefix). */
export function humanOnlyText(verb, fields = {}, cwd = process.cwd()) {
  return `review ${verb} is the human's: ask them to type this as their whole prompt in a Claude Code session (an OMP session does not run ledger's prompt hook): ${humanLine(verb, fields, cwd)}; nothing recorded (needs hooks.userPromptCommands on)`;
}

/** Why a human's reason is refused, or null when it is fine. */
function reasonProblem(verb, why) {
  if (!why) return `review ${verb} needs the reason, in the human's words`;
  if (/^<[^>]*>$/.test(why)) return `review ${verb} needs the human's own reason, not the placeholder ${why}`;
  if (why.startsWith("--")) return `review ${verb}: the reason starts with ${why.split(/\s/)[0]}, which reads as a flag; give the reason in words`;
  if (why.length > REASON_MAX) return `review ${verb}: the reason is ${why.length} characters; at most ${REASON_MAX}`;
  return null;
}

/** The ids of the open blocking and should items in the gate state's latest lab rows, by lab. */
function openSeriousIds(state) {
  return state.labRows.flatMap((r) => rowItems(r).filter((i) => !i.resolved && i.severity !== "nit" && i.id).map((i) => `${i.id} (${r.lab})`));
}

/** The gate's own answer for HEAD after a dismissal, never more than the next push will get. */
function gateAfter(db, top, head, mode, cli) {
  const state = headState(db, top, head);
  const d = gateDecision(state, mode, cli);
  if (!d.deny) return `the review gate now allows ${short(head)}`;
  const open = openSeriousIds(state);
  if (open.length) return `still open: ${open.join(", ")}`;
  return `the review gate still denies ${short(head)}: ${d.deny.split("\n")[0]}`;
}

/**
 * `review dismiss <fd-id> <wrong|intentional|doesnt-matter> <reason…>`, typed by the human: one
 * finding on HEAD is resolved with the human's disposition and reason. A cc_dismissals row and a
 * superseding lab row built from the latest row for (cwd, HEAD, lab) are written in one
 * transaction; the gate reads the latest row per lab, so it sees the dismissal at once.
 * `afterRead` is a test hook, called inside the transaction after the authoritative read.
 */
export function dismiss({ db, dbPath, via, by = null, sessionId = null, promptId = null, findingId, disposition, reason, config = {}, cli = "ledger", now = Date.now(), afterRead = null }) {
  if (via !== "prompt-hook") return { code: 1, text: `refused ${humanOnlyText("dismiss", { findingId, disposition })}` };
  const id = String(findingId ?? "");
  if (!DISPOSITIONS.includes(disposition)) return { code: 1, text: `refused review dismiss: the disposition is one of ${DISPOSITIONS.join(", ")}, not ${disposition ?? "(none)"}: review dismiss ${id || "<fd-id>"} ${DISPOSITIONS.join("|")} "<your reason>"` };
  const why = String(reason ?? "").trim();
  const problem = reasonProblem("dismiss", why);
  if (problem) return { code: 1, text: `refused ${problem}` };
  // Locate the finding outside the lock; git also stays outside it.
  const found = FD_RE.test(id)
    ? db
        .prepare(`SELECT cwd, head_sha, lab FROM cc_reviews WHERE lab <> ? AND findings_json IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(findings_json) WHERE json_extract(value, '$.id') = ?) ORDER BY id DESC LIMIT 1`)
        .get(META_LAB, id)
    : null;
  if (!found) return { code: 1, text: `refused no finding ${id} in the ledger (a finding from before 0.4.12 gets its id when review runs again); the current ids are in review status` };
  let top, head;
  try {
    ({ top, head } = gitHead(found.cwd, { timeoutMs: HOOK_GIT_TIMEOUT_MS }));
  } catch (err) {
    return { code: 1, text: `refused ${err.message}` };
  }
  if (found.head_sha !== head) return { code: 1, text: `refused ${id} is on ${short(found.head_sha)}, and ${top} is at ${short(head)} now; run review, then dismiss` };
  const at = nowIso(now);
  const result = transaction(
    db,
    () => {
      const latest = db.prepare("SELECT * FROM cc_reviews WHERE cwd = ? AND head_sha = ? AND lab = ? ORDER BY id DESC LIMIT 1").get(top, head, found.lab);
      afterRead?.();
      const items = rowItems(latest);
      const item = items.find((i) => i.id === id);
      if (!item) return { refused: `${id} is no longer listed on ${short(head)} (the lab was run again); the current ids are in review status` };
      if (item.dismissed) return { refused: `${id} is already dismissed (${item.dismissed.disposition}, by ${item.dismissed.by} at ${item.dismissed.at})` };
      if (item.resolved) return { refused: `${id} is already resolved (the judge found it fixed); nothing to dismiss` };
      const dmId = newId("dm", now);
      db.prepare("INSERT INTO cc_dismissals (id, finding_id, review_id, cwd, head_sha, branch, lab, severity, text, disposition, reason, by, via, session_id, prompt_id, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
        dmId,
        id,
        latest.id,
        top,
        head,
        latest.branch ?? null,
        found.lab,
        item.severity,
        item.text,
        disposition,
        why,
        by ?? "human",
        via,
        sessionId,
        promptId,
        at,
      );
      const marked = items.map((i) => (i.id === id ? { ...i, resolved: true, dismissed: { id: dmId, disposition, by: by ?? "human", at, sha: head } } : i));
      const row = publishLabRowTx(db, { sessionId, cwd: top, head, base: latest.base_ref, branch: latest.branch, lab: found.lab, model: latest.model, verdict: latest.verdict, reason: latest.reason, items: marked, at });
      return { dmId, row };
    },
    dbPath,
  );
  if (result.refused) return { code: 1, text: `refused ${result.refused}` };
  const mode = config.review?.mode ?? "gate";
  // The dismissal is committed: a failed read of the gate's state after it does not undo it, so it
  // is reported as applied, with the read failure named, never as refused.
  let after;
  try {
    after = gateAfter(db, top, head, mode, cli);
  } catch (err) {
    after = `the dismissal is recorded; the review gate's state could not be read (${err?.message ?? err}); run review status`;
  }
  return { code: 0, id: result.dmId, text: `dismissed ${id} (${found.lab}, ${disposition}) on ${short(head)} in ${top}: ${why}\n${after}` };
}

/**
 * What an agent-facing text says when the human may want to push anyway: the waive line for them
 * to type, bound to the repository and commit (0.4.12). `top` null (a pull request's head) leaves
 * `--in` out, so the waive applies to the folder of the session it is typed in.
 */
export function waiveAsk(top, head) {
  return `\`review waive${top ? ` --in ${word(top)}` : ""} --head ${head} "<their reason>"\``;
}

/**
 * `review waive [--in <folder>] [--head <sha>] <reason…>`, typed by the human: a waived row for
 * HEAD of the folder (`--in`, else the session's cwd). `--head` binds the waive to the commit the
 * human was shown, and is refused once that repository has moved on.
 */
export function waive({ db, dbPath, cwd, reason, via, in: folder = null, head: wantHead = null, sessionId = null, now = Date.now() }) {
  if (via !== "prompt-hook") return { code: 1, text: `refused ${humanOnlyText("waive", { in: folder }, cwd)}` };
  const why = String(reason ?? "").trim();
  const problem = reasonProblem("waive", why);
  if (problem) return { code: 1, text: `refused ${problem}: review waive [--in <folder>] [--head <sha>] "<why>"` };
  let top, head;
  try {
    ({ top, head } = gitHead(folder ? resolvePath(cwd, folder) : cwd, { timeoutMs: HOOK_GIT_TIMEOUT_MS }));
  } catch (err) {
    return { code: 1, text: `refused ${err.message}` };
  }
  if (wantHead && !(/^[0-9a-f]{7,40}$/i.test(wantHead) && head.startsWith(wantHead.toLowerCase()))) {
    return { code: 1, text: `refused review waive --head ${wantHead}: ${top} is at ${head} now; nothing recorded. To waive that commit, type: review waive --in ${word(top)} --head ${head} "<your reason>"` };
  }
  const branch = currentBranch(top);
  const id = transaction(db, () => insertRowTx(db, { sessionId, cwd: top, head, branch, lab: META_LAB, verdict: "waived", reason: why, at: nowIso(now) }), dbPath);
  return { code: 0, id: String(id), text: `waived the review gate for ${short(head)} in ${top}: ${why}` };
}

/**
 * `review addressed "<why>"`: the manual override of findings, for HEAD; the reason is required.
 * The claim covers each lab's outstanding blocking and should findings on earlier commits of this
 * branch (see `outstanding`), and is refused when there are none, or when HEAD has review
 * findings of its own (those are fixed, committed and reviewed again, or waived). The judge
 * checks each finding against the change since its commit: any `no` records a findings row for
 * HEAD naming it (the gate stays closed) and refuses; otherwise an addressed row is recorded,
 * carrying the judged findings, `unverified` ones named.
 */
export async function addressed({ db, dbPath, cwd, reason, config = {}, env = process.env, sessionId = null, now = Date.now() }) {
  const why = String(reason ?? "").trim();
  if (!why) return { code: 1, text: 'refused review addressed needs the reason: review addressed "<why the findings no longer apply>"' };
  let top, head, branch;
  try {
    ({ top, head } = gitHead(cwd));
    branch = currentBranch(top);
  } catch (err) {
    return { code: 1, text: `refused ${err.message}` };
  }
  if (headState(db, top, head).findings.length) {
    return { code: 1, text: `refused ${short(head)} has review findings of its own; fix them, commit, and run \`review\` again, or ask the human to dismiss or waive them` };
  }
  const base = defaultBase(db, top, head, branch);
  const rounds = branchRounds(db, top, base, head);
  const owed = [...outstanding(db, top, rounds, head).values()].filter((e) => e.row.head_sha !== head);
  if (!owed.length) return { code: 1, text: `refused no outstanding review findings on an earlier commit of this branch in ${top}; nothing to address` };
  const judgedByLab = [];
  for (const entry of owed) {
    judgedByLab.push({ row: entry.row, items: await judgeItems({ db, dbPath, config, env, top, fromSha: entry.row.head_sha, toSha: head, items: entry.items }) });
  }
  const sources = [...new Set(owed.map((e) => short(e.row.head_sha)))].join(", ");
  const at = nowIso(now);
  const rejected = judgedByLab.filter(({ items }) => items.some((i) => i.judge === "no"));
  if (rejected.length) {
    const out = [`refused the judge says these findings on ${sources} are not resolved by ${short(head)}; the gate stays closed:`];
    for (const { row, items } of rejected) {
      const stored = publishLabRow(db, dbPath, {
        sessionId,
        cwd: top,
        head,
        base: row.base_ref,
        branch,
        lab: row.lab,
        model: row.model,
        verdict: "findings",
        // A legacy item (before 0.4.12) gets its id and its first round's raisedAt here, so the
        // human can dismiss it; an item that has an id keeps it.
        items: assignIds(items, { rounds, lab: row.lab, head, at, stored: row.head_sha, replyStored: true }),
        reason: `addressed claimed: ${why}; the judge said no`,
        at,
      });
      // Printed from the stored row: a finding dismissed on this commit in the meantime is not blocking.
      for (const i of stored.items.filter((x) => !x.resolved && x.judge === "no")) out.push(`${row.lab}: ${itemLine(i)}`);
    }
    return { code: 1, text: out.join("\n") };
  }
  const all = judgedByLab.flatMap(({ items }) => items);
  const unverified = all.filter((i) => i.judge === "unverified");
  const note = unverified.length ? `; ${unverified.length} unverified by the judge` : "";
  insertRow(db, dbPath, { sessionId, cwd: top, head, branch, lab: META_LAB, verdict: "addressed", items: all, reason: `${why} (findings on ${sources}${note})`, at });
  const out = [`recorded ${short(head)} as addressing the findings on ${sources}: ${why}`];
  for (const i of all) out.push(`  judge ${i.judge}: ${itemLine(i)}`);
  return { code: 0, text: out.join("\n") };
}

/**
 * The review state of `head` in repository `top` (see the table at the top of this file); `top`
 * null reads the rows for `head` from any repository folder (a pull request's head commit).
 */
export function headState(db, top, head) {
  const rows = top
    ? db.prepare("SELECT * FROM cc_reviews WHERE cwd = ? AND head_sha = ? ORDER BY id ASC").all(top, head)
    : db.prepare("SELECT * FROM cc_reviews WHERE head_sha = ? ORDER BY id ASC").all(head);
  const waivedRow = rows.findLast((r) => r.verdict === "waived");
  const lastAddressed = rows.findLast((r) => r.verdict === "addressed");
  const latest = new Map();
  for (const r of rows) if (r.lab !== META_LAB) latest.set(r.lab, r);
  const labRows = [...latest.values()];
  const findings = labRows.filter((r) => r.verdict === "findings" && (!lastAddressed || r.id > lastAddressed.id));
  const nits = labRows.filter((r) => r.verdict === "pass-with-nits");
  const unavailable = labRows.filter((r) => r.verdict === "unavailable");
  const unverifiedFrom = (row) => rowItems(row).filter((i) => i.judge === "unverified");
  const unverified = [...(lastAddressed ? unverifiedFrom(lastAddressed) : []), ...labRows.flatMap(unverifiedFrom)];
  const base = { rows, labRows, findings, nits, unavailable, unverified, head, top };
  if (waivedRow) return { ...base, kind: "waived", reason: waivedRow.reason };
  if (findings.length) return { ...base, kind: "findings" };
  if (lastAddressed) return { ...base, kind: "addressed" };
  if (!labRows.length) return { ...base, kind: "none" };
  if (unavailable.length === labRows.length) return { ...base, kind: "unavailable" };
  return { ...base, kind: "pass" };
}

const unavailableText = (rows) => rows.map((r) => `${r.lab} unavailable: ${r.reason}`).join("; ");
const grouped = (rows) => rows.map((r) => `${r.lab}${r.model ? ` (${r.model})` : ""}:\n${r.findings}`).join("\n\n");

/** One paste-ready dismiss line per open blocking or should finding with an id in `rows`, from the same stored items as their findings text. */
export function dismissLines(rows) {
  return rows.flatMap((r) => openSerious(rowItems(r)).filter((i) => i.id).map((i) => `review dismiss ${i.id} ${DISPOSITIONS.join("|")} "<your reason>"`));
}

/**
 * The gate's answer for `state` under `mode`: { deny: reason } | { notice: line } | {} (silent allow).
 */
export function gateDecision(state, mode, cli = "ledger") {
  if (mode === "off") return {};
  const sha = short(state.head);
  const unverifiedText = state.unverified?.length ? `${state.unverified.length} finding(s) counted as resolved but unverified by the judge: ${state.unverified.map(itemLine).join("; ")}` : "";
  if (state.kind === "waived") return {};
  if (state.kind === "addressed") return unverifiedText ? { notice: `ledger: review addressed for ${sha}; ${unverifiedText}` } : {};
  if (state.kind === "findings") {
    let msg = `ledger: the cross-lab review found problems in ${sha}. Fix the blocking and should findings, commit, and run \`${cli} review\` again; to override a finding that does not apply, \`${cli} review addressed "<why>"\` after committing; if the human wants to push anyway, ask them to type as their whole prompt in a Claude Code session: ${waiveAsk(state.top, state.head)}; you cannot run it.\n\n${grouped(state.findings)}`;
    const lines = dismissLines(state.findings);
    if (lines.length) msg += `\n\nto dismiss a finding that is wrong, intentional or does not matter, ask the human to type one of these as their whole prompt, with their own reason:\n${lines.join("\n")}`;
    return mode === "gate" ? { deny: msg } : { notice: msg };
  }
  if (state.kind === "none") {
    const msg = `ledger: no cross-lab review for ${sha}; run \`${cli} review\` before pushing (if the human says they are prototyping or need the push anyway, ask them to type as their whole prompt in a Claude Code session: ${waiveAsk(state.top, state.head)}; you cannot run it).`;
    return mode === "gate" ? { deny: msg } : { notice: msg };
  }
  if (state.kind === "unavailable") return { notice: `ledger: review gate open for ${sha}: every lab was unavailable (${unavailableText(state.unavailable)})` };
  const parts = [];
  if (state.unavailable.length) parts.push(unavailableText(state.unavailable));
  if (unverifiedText) parts.push(unverifiedText);
  if (state.nits.length) parts.push(`nits, optional:\n\n${grouped(state.nits)}`);
  return parts.length ? { notice: `ledger: review passed for ${sha}; ${parts.join("; ")}` } : {};
}

/**
 * The newest `.md` by mtime under the repository's pattern-check receipt directory
 * (`receiptDir` in `<top>/.pattern-check.json`, default `.pattern-check`): { text, path } or
 * { text: null }. Unreadable → { text: null }, one errors.log line; the review runs without it.
 */
export function newestReceipt(top, env = process.env) {
  let dir = ".pattern-check";
  try {
    const cfg = JSON.parse(readFileSync(join(top, ".pattern-check.json"), "utf8"));
    if (typeof cfg?.receiptDir === "string" && cfg.receiptDir.trim()) dir = cfg.receiptDir.trim();
  } catch {
    /* no config, or unreadable: the default directory */
  }
  const full = join(top, dir);
  let newest = null;
  try {
    for (const name of readdirSync(full)) {
      if (!name.endsWith(".md")) continue;
      const st = statSync(join(full, name));
      if (st.isFile() && (!newest || st.mtimeMs > newest.mtimeMs)) newest = { path: join(full, name), mtimeMs: st.mtimeMs };
    }
  } catch (err) {
    if (err.code !== "ENOENT") {
      logError("review", `pattern-check receipt directory ${full} not readable: ${err.message}; reviewing without a receipt`, env);
      // A receipt may exist that could not be read: a claudex approval cannot be bound to it (0.4.10).
      return { text: null, unreadable: true };
    }
    return { text: null };
  }
  if (!newest) return { text: null };
  try {
    const text = readFileSync(newest.path, "utf8");
    return { text, path: newest.path, sha: sha256(text) };
  } catch (err) {
    logError("review", `pattern-check receipt ${newest.path} not readable: ${err.message}; reviewing without a receipt`, env);
    return { text: null, path: newest.path, unreadable: true };
  }
}

/** `review status`: the gate state for HEAD, the branch's rounds, then HEAD's own rows. */
export function status({ db, cwd, config, cli = "ledger" }) {
  let top, head;
  try {
    ({ top, head } = gitHead(cwd));
  } catch (err) {
    return { code: 1, text: `refused ${err.message}` };
  }
  const state = headState(db, top, head);
  const mode = config.review?.mode ?? "gate";
  const max = config.review?.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const d = gateDecision(state, mode, cli);
  const verdict = d.deny ? "would deny a push" : d.notice ? "allows a push, with a notice" : "allows a push";
  const out = [`review of ${short(head)} in ${top}: ${state.kind}; review.mode ${mode} ${mode === "off" ? "(gate off)" : verdict}`];
  const rounds = branchRounds(db, top, defaultBase(db, top, head, currentBranch(top)), head);
  if (rounds.length) {
    out.push(`rounds on this branch (review.maxRounds ${max}):`, "round  sha       lab      blocking  should  nit  verdict");
    for (const { round, sha, rows } of rounds) {
      for (const r of rows) {
        const c = severityCounts(rowItems(r));
        out.push(`${String(round).padStart(5)}  ${short(sha)}  ${r.lab.padEnd(7)}  ${String(c.blocking).padStart(8)}  ${String(c.should).padStart(6)}  ${String(c.nit).padStart(3)}  ${r.verdict}`);
      }
    }
  }
  if (!state.rows.length) out.push(`no review rows for ${short(head)}; run \`${cli} review\``);
  else out.push(`rows for ${short(head)}:`);
  // A row that is not the latest for its lab is marked, so a finding dismissed in a newer row is
  // not read as open in an older one (0.4.12).
  const latestIds = new Set(state.labRows.map((r) => r.id));
  for (const r of state.rows) {
    const superseded = r.lab !== META_LAB && !latestIds.has(r.id) ? " (superseded)" : "";
    out.push(`${r.at}  ${r.lab.padEnd(7)} ${r.verdict}${r.model ? ` (${r.model})` : ""}${r.reason ? ` · ${r.reason}` : ""}${superseded}`);
    if (r.findings) out.push(indent(r.findings));
    if (r.output) out.push(indent(keptOutputLines(r.output).join("\n")));
  }
  const dismissed = state.labRows.flatMap((r) => rowItems(r).filter((i) => i.dismissed).map((i) => ({ lab: r.lab, item: i })));
  if (dismissed.length) {
    out.push(`dismissals that apply to ${short(head)}:`);
    const reasonOf = db.prepare("SELECT reason FROM cc_dismissals WHERE id = ?");
    for (const { lab, item } of dismissed) {
      const d = item.dismissed;
      out.push(`  ${item.id} (${lab}, ${d.disposition}, by ${d.by}, at ${short(d.sha)}): ${reasonOf.get(d.id)?.reason ?? ""}`);
    }
  }
  const lines = dismissLines(state.labRows);
  if (lines.length) out.push("to dismiss a finding that is wrong, intentional or does not matter, the human types its line as their whole prompt, with their own reason:", ...lines.map((l) => `  ${l}`));
  return { code: 0, text: out.join("\n") };
}

/** The SessionStart line: HEAD's open blocking and should findings summed across labs; "" when none, mode off, or not a repo. */
export function findingsLine(db, cwd, config, cli = "ledger") {
  if ((config.review?.mode ?? "gate") === "off") return "";
  let state;
  try {
    const { top, head } = gitHead(cwd, { timeoutMs: HOOK_GIT_TIMEOUT_MS });
    state = headState(db, top, head);
  } catch {
    return "";
  }
  if (state.kind !== "findings") return "";
  const n = state.findings.reduce((s, r) => {
    const c = severityCounts(itemsOf(r));
    return s + c.blocking + c.should;
  }, 0);
  return `ledger: cross-lab review found ${n} finding(s) on ${short(state.head)}; run \`${cli} review status\``;
}

/** True when `path` is a folder (a link to one counts); false when it is missing or cannot be read. */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Thrown when the gate cannot tell from a command which commit it publishes. */
export class UnknownTarget extends Error {}

// Options that take a separate value, per command, so positional arguments can be told apart.
const PUSH_OPTS_WITH_ARG = new Set(["--repo", "--receive-pack", "--exec", "-o", "--push-option"]);
const GH_MERGE_OPTS_WITH_ARG = new Set(["-R", "--repo", "-b", "--body", "-F", "--body-file", "-t", "--subject", "-A", "--author-email", "--match-head-commit"]);
const GH_CREATE_OPTS_WITH_ARG = new Set(["-t", "--title", "-b", "--body", "-F", "--body-file", "-B", "--base", "-H", "--head", "-R", "--repo", "-a", "--assignee", "-l", "--label", "-m", "--milestone", "-p", "--project", "-r", "--reviewer", "-T", "--template", "--recover"]);

/**
 * A short-option cluster `-abc`, read as gh's and git's parsers do: letters are flags until the first one
 * that takes a value (in `withArg` or `names`), which takes the rest of the token (`-dHx`, `-dH=x`), or the
 * next token when it is the last letter. { flag, value, next } for that letter (`next` true when the value is
 * the next token), or null when the token is not a cluster or no letter in it takes a value.
 */
function shortCluster(a, names, withArg) {
  if (!/^-[^-]/.test(a)) return null;
  for (let j = 1; j < a.length; j++) {
    const flag = `-${a[j]}`;
    if (!withArg.has(flag) && !names.includes(flag)) continue;
    const rest = a.slice(j + 1).replace(/^=/, "");
    return rest ? { flag, value: rest, next: false } : { flag, value: null, next: true };
  }
  return null;
}

/**
 * Every value of `names` in `args` (`--x v`, `--x=v`, `-x v`, `-xv`, `-x=v`, and inside a cluster such as
 * `-dxv` or `-dx v`), in order. The values of the other options in `withArg` are skipped, so `--body --head=x`
 * is a body, not a head; stops at `--`.
 */
function optValues(args, names, withArg) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    if (names.includes(a)) {
      out.push(args[i + 1] ?? null);
      i++;
      continue;
    }
    const long = names.find((name) => name.startsWith("--") && a.startsWith(`${name}=`));
    if (long) {
      out.push(a.slice(long.length + 1));
      continue;
    }
    const short = shortCluster(a, names, withArg);
    if (short) {
      const value = short.next ? (args[i + 1] ?? null) : short.value;
      if (short.next) i++;
      if (names.includes(short.flag)) out.push(value);
      continue;
    }
    if (withArg.has(a)) i++;
  }
  return out;
}

/** The value of the first of `names` in `args`, as optValues reads them; null when absent. */
function optValue(args, names, withArg) {
  return optValues(args, names, withArg)[0] ?? null;
}

/** The positional arguments in `args`, skipping options and the values of those in `withArg`. */
function positionals(args, withArg) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") return [...out, ...args.slice(i + 1)];
    if (args[i].startsWith("-") && args[i] !== "-") {
      if (withArg.has(args[i]) || shortCluster(args[i], [], withArg)?.next) i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

/**
 * The commits one publishing operation (lib/gate.mjs pushOperations) would publish, each
 * { top, sha, unbound? }, `top` null when the commit is looked up by sha in any repository folder.
 * Every operation runs in the directory its `cd`s select, from the hook's cwd:
 *   git push       in the repository its `-C` options select. A deletion (`:dst`, `--delete`)
 *                  publishes nothing. Each refspec's source is resolved there (`+` dropped,
 *                  `HEAD` = HEAD). With no refspec, git uses `remote.<remote>.push` when set
 *                  and then `push.default`: HEAD, unless either says more (a configured push
 *                  refspec, or `matching`).
 *   gh pr create   no `--head`: HEAD (gh pushes the current branch). `--head <branch>`: gh does
 *                  not push, so the pull request's head is the branch on the remote as it is
 *                  now: `git ls-remote` of `refs/heads/<branch>` on `branch.<b>.remote`, else
 *                  on `origin`, bounded by GH_TIMEOUT_MS. Never `branch.<b>.merge`: a branch
 *                  that tracks `main` would check main's tip, not the pull request's head.
 *                  A local remote-tracking ref is never trusted: it may be stale.
 *                  `--head <owner>:<branch>` is another repository. A repeated `--head` yields
 *                  one target per distinct branch named.
 *   gh pr merge    `--match-head-commit <sha>` when it is a full sha, else the head commit
 *                  `gh pr view [<selector>] [--repo …]` reports, marked `unbound`: the merge
 *                  itself does not require that commit.
 * [] when the operation runs outside a repository (git and gh refuse that themselves). Throws
 * UnknownTarget when the command does not say: `--all`, `--mirror`, `--tags`, `--branches`, a
 * matching (`:`) or pattern refspec, a configured push refspec or `push.default matching`,
 * `--git-dir`/`--work-tree`, a `cd` or `-C` the gate cannot resolve, another owner's branch, a
 * remote that cannot be read in time or has no such branch, a ref that names no commit, gh failing.
 */
export function operationTargets(op, cwd, { env = process.env } = {}) {
  const opts = { timeoutMs: HOOK_GIT_TIMEOUT_MS };
  const local = (dir) => {
    try {
      return gitHead(dir, opts);
    } catch (err) {
      if (err instanceof NotARepository) return null;
      throw err;
    }
  };
  const resolveRef = (top, ref) => {
    try {
      return commitOf(top, ref, opts);
    } catch (err) {
      throw new UnknownTarget(err.message);
    }
  };
  if (op.unsupported) throw new UnknownTarget(`${op.unsupported} is not followed`);
  const here = (op.cds ?? []).reduce((dir, d) => resolvePath(dir, d), cwd);
  if (op.tool === "git") {
    const repo = local(op.dirs.reduce((dir, d) => resolvePath(dir, d), here));
    if (!repo) return [];
    if (op.args.includes("--delete") || op.args.includes("-d")) return [];
    const many = op.args.find((a) => ["--all", "--mirror", "--tags", "--branches"].includes(a));
    if (many) throw new UnknownTarget(`git push ${many} publishes more than one ref`);
    const [remoteArg, ...refspecs] = positionals(op.args, PUSH_OPTS_WITH_ARG);
    if (!refspecs.length) {
      const branch = currentBranch(repo.top, opts);
      const first = (key) => gitConfig(repo.top, key, opts)[0] ?? null;
      const remote = remoteArg ?? ((branch && first(`branch.${branch}.pushRemote`)) || first("remote.pushDefault") || (branch && first(`branch.${branch}.remote`)) || "origin");
      if (gitConfig(repo.top, `remote.${remote}.push`, opts).length) throw new UnknownTarget(`remote.${remote}.push is configured, so git push picks its own refs`);
      const mode = first("push.default") ?? "simple";
      if (mode === "matching") throw new UnknownTarget("push.default is matching, so git push publishes every matching branch");
      if (mode === "nothing") return [];
      return [{ top: repo.top, sha: repo.head }];
    }
    const out = [];
    for (const spec of refspecs) {
      const bare = spec.replace(/^\+/, "");
      if (bare === ":") throw new UnknownTarget(`refspec ${spec} pushes every matching branch`);
      const src = bare.split(":")[0];
      if (!src) continue;
      if (src.includes("*")) throw new UnknownTarget(`refspec ${spec} is a pattern`);
      out.push({ top: repo.top, sha: src === "HEAD" ? repo.head : resolveRef(repo.top, src) });
    }
    return out;
  }
  if (op.sub === "create") {
    const repo = local(here);
    if (!repo) return [];
    // A repeated --head checks every branch named, so the gate holds whichever one gh honours.
    const heads = [...new Set(optValues(op.args, ["-H", "--head"], GH_CREATE_OPTS_WITH_ARG).filter(Boolean))];
    if (!heads.length) return [{ top: repo.top, sha: repo.head }];
    // A foreign head cannot be resolved here, so it never excuses a local one beside it.
    const own = heads.filter((head) => !head.includes(":"));
    if (!own.length) throw new UnknownTarget(`gh pr create --head ${heads[0]} names another owner's branch, which is not in this repository`);
    const first = (key) => gitConfig(repo.top, key, opts)[0] ?? null;
    return own.map((head) => {
      const remote = first(`branch.${head}.remote`) ?? "origin";
      const ref = `refs/heads/${head}`;
      const r = lsRemote(repo.top, remote, ref, env);
      if (!r.sha) throw new UnknownTarget(`gh pr create --head ${head} opens the pull request from ${remote}'s ${ref}, and ${r.why}; a local remote-tracking ref may be stale, so it was not used`);
      return { top: repo.top, sha: r.sha };
    });
  }
  const match = optValue(op.args, ["--match-head-commit"], GH_MERGE_OPTS_WITH_ARG);
  if (match && /^[0-9a-f]{40}$/i.test(match)) return [{ top: null, sha: match.toLowerCase() }];
  const repoOpt = optValue(op.args, ["-R", "--repo"], GH_MERGE_OPTS_WITH_ARG);
  const [selector] = positionals(op.args, GH_MERGE_OPTS_WITH_ARG);
  const args = ["pr", "view", ...(selector ? [selector] : []), ...(repoOpt ? ["--repo", repoOpt] : []), "--json", "headRefOid", "--jq", ".headRefOid"];
  const r = spawnSync("gh", args, { cwd: here, env, encoding: "utf8", timeout: GH_TIMEOUT_MS, killSignal: "SIGKILL" });
  const sha = String(r.stdout ?? "").trim();
  if (r.error || r.status !== 0 || !/^[0-9a-f]{40}$/i.test(sha)) {
    const why = r.error ? (r.error.code === "ETIMEDOUT" ? `timed out after ${GH_TIMEOUT_MS / 1000}s` : r.error.message) : String(r.stderr || "").trim().split("\n").at(-1) || `exit ${r.status}`;
    throw new UnknownTarget(`gh pr view did not name the pull request's head commit (${why})`);
  }
  return [{ top: null, sha: sha.toLowerCase(), unbound: true }];
}

/**
 * What the command text alone says the gate cannot check, before any commit is resolved; null
 * when every operation can be followed. Under `gate` the hook denies with `reason`; under
 * `advise` it is a notice.
 *   unfollowed  an operation runs where the gate cannot follow (pushOperations `unsupported`: a
 *               computed `cd` or `-C`, `--git-dir`, `--work-tree`, a `GIT_*` setting, a `-c`
 *               that steers the push), so the repository and commit cannot be named.
 *   chained     a `git push` or `gh pr create` follows a command that may move HEAD or another
 *               ref on the same command line (pushOperations `after`), so the commit it publishes does not
 *               exist yet. `gh pr merge` is refused too unless it names its pull request (a
 *               selector, or a full sha to `--match-head-commit`): with neither, gh picks the
 *               pull request of the branch checked out when it runs, which the earlier
 *               command may have changed.
 * With `cwd` (the hook's), a literal `cd` that names no existing folder is `unfollowed` too when
 * the folder the shell was in is inside a repository: the `cd` fails, and after a `;` the push
 * runs there.
 * Each reason states the way out: the push re-issued as its own literal command.
 */
export function commandRefusal(ops, cli = "ledger", cwd = null) {
  const name = (op) => (op.tool === "git" ? "git push" : `gh pr ${op.sub}`);
  const lost = ops.find((op) => op.unsupported);
  if (!lost && cwd) {
    for (const op of ops) {
      let dir = cwd;
      for (const d of op.cds ?? []) {
        const next = resolvePath(dir, d);
        if (isDirectory(next)) {
          dir = next;
          continue;
        }
        // The push would run in `dir`, the last folder that exists. Outside a repository git
        // and gh refuse it themselves; git failing here is a fault, and a fault never denies.
        try {
          gitHead(dir, { timeoutMs: HOOK_GIT_TIMEOUT_MS });
        } catch {
          break;
        }
        return {
          kind: "unfollowed",
          reason: `ledger: review gate: \`cd ${d}\` names no folder (${next}), so this \`${name(op)}\` would run somewhere the gate did not check. Re-issue it as its own command with a folder that exists: \`cd /absolute/path && git push <remote> <branch>\`.`,
        };
      }
    }
  }
  if (lost) {
    return {
      kind: "unfollowed",
      reason: `ledger: review gate: the gate cannot follow where this \`${name(lost)}\` runs (${lost.unsupported}), so the commit it publishes cannot be checked for a review. Re-issue it as its own command with a literal folder: \`cd /absolute/path && git push <remote> <branch>\`, with no variable, \`$(…)\`, \`~\`, glob or \`cd -\` in the folder, and no \`--git-dir\`, \`--work-tree\`, \`GIT_*\` setting or \`-c\` push config.`,
    };
  }
  const named = (op) => positionals(op.args, GH_MERGE_OPTS_WITH_ARG).length > 0 || /^[0-9a-f]{40}$/i.test(optValue(op.args, ["--match-head-commit"], GH_MERGE_OPTS_WITH_ARG) ?? "");
  const chained = ops.find((op) => op.after && !(op.tool === "gh" && op.sub === "merge" && named(op)));
  if (chained) {
    return {
      kind: "chained",
      reason: `ledger: review gate: \`${chained.after}\` runs before this \`${name(chained)}\` on the same command line and may change the commit it publishes, so the commit that would be published is not the one the gate can check now. Run \`${chained.after}\` first, review the commit to be pushed (\`${cli} review\`), then run \`${name(chained)}\` as its own command.`,
    };
  }
  return null;
}

/**
 * The review gate's answer for a set of publishing operations under `mode`: the strictest of
 * gateDecision over every commit they publish ({ deny } before { notice } before {}), or, when a
 * commit cannot be told from the command, an allow with a notice saying so. An allowed merge
 * whose commit came from `gh pr view` adds a notice naming the commit checked and the flag that
 * binds the merge to it.
 */
export function reviewDecision(db, ops, cwd, mode, { cli = "ledger", env = process.env, targets = null } = {}) {
  if (!targets) {
    try {
      targets = ops.flatMap((op) => operationTargets(op, cwd, { env }));
    } catch (err) {
      if (err instanceof UnknownTarget) return { notice: `ledger: the review gate could not tell which commit this command publishes (${err.message}); allowed without a review check` };
      throw err;
    }
  }
  const seen = new Set();
  const decisions = [];
  for (const t of targets) {
    const key = `${t.top ?? ""}\0${t.sha}`;
    if (seen.has(key)) continue;
    seen.add(key);
    decisions.push(gateDecision(headState(db, t.top, t.sha), mode, cli));
  }
  const deny = decisions.find((d) => d.deny);
  if (deny) return deny;
  const notices = decisions.filter((d) => d.notice).map((d) => d.notice);
  if (mode !== "off") {
    for (const t of targets.filter((x) => x.unbound)) {
      notices.push(`ledger: the review gate checked ${short(t.sha)}, the pull request's head as gh reports it now; the merge is not bound to it. Add \`--match-head-commit ${t.sha}\` so gh refuses the merge if the head moves first.`);
    }
  }
  return notices.length ? { notice: notices.join("\n") } : {};
}

/**
 * Doctor checks, none when mode is off: each configured lab's binary is present (warn per
 * missing), and a judge is configured (warn when not: addressed claims go unverified).
 */
export function labChecks(cfg, env = process.env) {
  const review = cfg.config.review ?? {};
  if (review.mode === "off") return [];
  const labs = (review.labs ?? []).map((lab) => {
    const adapter = ADAPTERS[lab];
    if (!adapter) return { status: "warn", name: `review ${lab}`, text: `unknown lab; supported: ${Object.keys(ADAPTERS).join(", ")}`, detail: [] };
    const bin = env[`LEDGER_REVIEW_BIN_${lab.toUpperCase()}`] || adapter.defaultBin;
    const found = which(bin, env);
    const s = labTimeoutSeconds(review, lab);
    const timeout = `; timeout ${s ?? REVIEW_TIMEOUT_MS / 1000}s (${s === null ? "default" : "review.timeoutSeconds"})`;
    return found
      ? { status: "ok", name: `review ${lab}`, text: `${bin} found at ${found}${timeout}`, detail: [] }
      : { status: "warn", name: `review ${lab}`, text: `${bin} not found on PATH; \`ledger review\` will record ${lab} as unavailable${timeout}`, detail: [] };
  });
  const strangers = Object.keys(review.timeoutSeconds ?? {}).filter((k) => !Object.hasOwn(ADAPTERS, k));
  if (strangers.length) {
    labs.push({ status: "warn", name: "review timeouts", text: `review.timeoutSeconds names ${strangers.join(", ")}, not a lab (${Object.keys(ADAPTERS).join(", ")}); those labs keep ${REVIEW_TIMEOUT_MS / 1000}s`, detail: [] });
  }
  const judge = judgeCommand(cfg.config, env);
  labs.push(
    judge.command
      ? { status: "ok", name: "judge", text: `from ${judge.source}`, detail: [] }
      : { status: "warn", name: "judge", text: `${judge.malformed ? `malformed shared judge file ${judge.malformed}; ` : ""}no LEDGER_JUDGE_BIN, review.judgeCommand, shared judge file command or i-have-audhd enforcement.judgeCommand: addressed claims unverified`, detail: [] },
  );
  return labs;
}
