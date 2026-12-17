// test/measure.test.mjs — scripts/measure.mjs over fixture windows: turn records written with
// lib/records.mjs, transcripts under a temp HOME's ~/.claude/projects (the captured Band turn,
// re-timestamped into the window, plus DERIVED variants).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRecord, recordPath, turnsRoot } from "../lib/records.mjs";
import { DERIVED, captured } from "./derive.mjs";
import { FIXTURES, ROOT, box } from "./helpers.mjs";

const MEASURE = join(ROOT, "scripts", "measure.mjs");
// The real interpreter: a version-manager shim (asdf) exits 126 under the temp HOME the test uses.
const PY = (() => {
  const r = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
})();
const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const ENVELOPE = (body, fromType = "human") => `[INCOMING BAND MESSAGE]\nSettle this message.\n\n<band-message id="11111111-1111-4111-8111-111111111111" room="22222222-2222-4222-8222-222222222222" from="x" from-id="y" from-type="${fromType}" audience="addressed">\n${body}\n</band-message>\n`;

function measure(env, args) {
  const r = spawnSync(process.execPath, [MEASURE, ...args], { env, encoding: "utf8", timeout: 20_000 });
  return { ...r, out: r.stdout };
}

/** A transcript file under HOME/.claude/projects/p/<name>.jsonl with every entry's timestamp at `minAgo`. */
function transcript(env, name, entries, { minAgo = 30, raw = [] } = {}) {
  const dir = join(env.HOME, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.jsonl`);
  const lines = entries.map((e) => JSON.stringify({ ...e, timestamp: ago(minAgo) }));
  writeFileSync(path, `${[...lines, ...raw].join("\n")}\n`);
  return path;
}

/** The captured Band turn with its opener's text replaced by a Band envelope from `fromType`. */
function bandTurn(entries = captured(), fromType = "human", body = "please review the open PR for problems") {
  const e = structuredClone(entries);
  e[0].message.content = [{ type: "text", text: ENVELOPE(body, fromType) }];
  return e;
}

function marker(env, session, promptId, { minAgo = 30, mode = "observe", status = "checked", reason = null, band = true, from = "human", harness = "claude", transcriptPath = null } = {}) {
  const key = harness === "codex" ? `turn:${promptId}` : `prompt:${promptId}`;
  createRecord(env, session, key, "marker", { session, promptId, key, harness, at: ago(minAgo), mode, status, reason, band, from, transcriptPath });
  return key;
}

function verdict(env, session, promptId, body, { harness = "claude" } = {}) {
  const key = harness === "codex" ? `turn:${promptId}` : `prompt:${promptId}`;
  createRecord(env, session, key, "verdict", { session, promptId, key, harness, at: ago(20), mode: "observe", minToolCalls: 1, work: 3, invoked: [], declared: null, statementOrder: "-", skillOrder: "-", order: "-", firstWork: null, firstSkill: null, openerUuid: null, band: true, from: "human", ...body });
}

test("its transcript Skill-call count equals baseline.py on the same window", { skip: !PY && "python3 not found" }, () => {
  const { env } = box();
  transcript(env, "a", bandTurn());
  const withSkill = bandTurn(DERIVED["skill-and-statement"]());
  transcript(env, "b", withSkill);
  transcript(env, "c", DERIVED["dup-skill"]()); // not a Band session: baseline leaves it out
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  const base = spawnSync(PY, ["-I", join(FIXTURES, "baseline.py"), "7"], { env, encoding: "utf8" });
  assert.equal(base.status, 0, base.stderr);
  const baseSkill = Number(/Skill calls (\d+)/.exec(base.stdout)[1]);
  const mine = Number(/^transcripts: .*; Skill calls (\d+)$/m.exec(m.out)[1]);
  assert.equal(mine, baseSkill);
  assert.equal(mine, 1);
  assert.match(m.out, /^transcripts: band sessions 2; band prompts 2 \(from-type human 2, agent 0, other 0\); tool calls \d+; Skill calls 1$/m);
});

test("a window of only pass-none turns reports Skill calls: 0 with parse health ok (a valid zero)", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", { verdict: "pass-none", declared: { none: true, names: [], text: "Skills: none", source: "assistant-text", pos: null }, statementOrder: "before", order: "before" });
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^parse health: ok$/m);
  assert.match(m.out, /^Skill calls: 0 \(from verdict invoked\)$/m);
  assert.match(m.out, /^primary: 1 of 1 usable checked Band turns pass \(100%\)$/m);
  assert.doesNotMatch(m.out, /INCOMPLETE COVERAGE|partial/);
});

test("records deleted for half the window print INCOMPLETE COVERAGE and a partial primary metric", () => {
  const { env } = box();
  for (const [i, min] of [[1, 30], [2, 60], [3, 200], [4, 300]].entries()) transcript(env, `s${i}`, bandTurn(), { minAgo: min[1] });
  marker(env, "s0", "p0");
  verdict(env, "s0", "p0", { verdict: "fail" });
  marker(env, "s1", "p1");
  verdict(env, "s1", "p1", { verdict: "fail" });
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^INCOMPLETE COVERAGE: markers short by 2 \(2 Band markers for 4 transcript Band prompts\)$/m);
  assert.match(m.out, /^primary \(partial\): 0 of 2 usable checked Band turns pass \(0%\)$/m);
});

test("a truncated JSON line in a transcript reports a parse failure", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(), { raw: ["{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_u"] });
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^parse health: FAILED \(unreadable files 0, non-JSON lines 1, /m);
});

const PASS_NONE = { verdict: "pass-none", declared: { none: true, names: [], text: "Skills: none", source: "assistant-text", pos: null }, statementOrder: "before", order: "before" };

test("a malformed transcript whose Band prompt count matches the markers: coverage unknown, primary partial", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()), { raw: ["{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_u"] });
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^parse health: FAILED /m);
  assert.match(m.out, /^coverage: unknown \(transcript parse failed\)$/m);
  assert.match(m.out, /^primary \(partial\): 1 of 1 usable checked Band turns pass \(100%\)$/m);
  assert.match(m.out, /^partial: coverage unknown \(transcript parse failed\), /m);
  assert.doesNotMatch(m.out, /^primary: /m);
});

test("no transcripts at all: the primary figure is partial, never an unqualified 100%", () => {
  const { env } = box();
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^coverage: unknown \(transcripts absent\)$/m);
  assert.match(m.out, /^primary \(partial\): 1 of 1 usable checked Band turns pass \(100%\)$/m);
  assert.match(m.out, /^partial: coverage unknown \(transcripts absent\), /m);
});

test("verdict coverage classes: missing, malformed, malformed, pending, unobserved-inject; all but pending make the metric partial", () => {
  const { env } = box();
  transcript(env, "a", bandTurn());
  marker(env, "s", "old", { minAgo: 120 });
  const k2 = marker(env, "s", "empty", { minAgo: 120 });
  const p2 = recordPath(env, "s", k2, "verdict"); // an exclusive create that never finished writing
  writeFileSync(p2, "");
  marker(env, "s", "mismatch", { minAgo: 120 });
  verdict(env, "s", "mismatch", { verdict: "pass-none", promptId: "someone-else" });
  marker(env, "s", "fresh", { minAgo: 5 });
  marker(env, "s", "inj", { minAgo: 120, mode: "inject" });
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^verdict coverage: usable 0, missing 1, malformed 2, unchecked 0, pending 1, unobserved-inject 1$/m);
  assert.match(m.out, /^partial: 3 of 3 observed checked turns lack a usable verdict \(missing 1, malformed 2, unchecked 0\)$/m);
  assert.match(m.out, /^partial: 1 checked turns ran in inject mode, which records no verdict, so they lack verdict coverage \(unobserved-inject 1\)$/m);
});

test("mixed observe and inject: one passing observed turn plus inject-only turns is partial, never an unqualified 100%", () => {
  const { env } = box();
  for (const [i, min] of [30, 60, 90].entries()) transcript(env, `s${i}`, bandTurn(DERIVED["text-statement-first"]()), { minAgo: min });
  marker(env, "s0", "p0");
  verdict(env, "s0", "p0", PASS_NONE);
  marker(env, "s1", "p1", { minAgo: 60, mode: "inject" });
  marker(env, "s2", "p2", { minAgo: 90, mode: "inject" });
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.doesNotMatch(m.out, /INCOMPLETE COVERAGE|coverage: unknown/);
  assert.match(m.out, /^verdict coverage: usable 1, missing 0, malformed 0, unchecked 0, pending 0, unobserved-inject 2$/m);
  assert.match(m.out, /^primary \(partial\): 1 of 1 usable checked Band turns pass \(100%\)$/m);
  assert.match(m.out, /^partial: 2 checked turns ran in inject mode, which records no verdict, so they lack verdict coverage \(unobserved-inject 2\)$/m);
  assert.doesNotMatch(m.out, /^primary: /m);
});

test("a pending turn alone leaves the primary figure unqualified", () => {
  const { env } = box();
  for (const [i, min] of [30, 5].entries()) transcript(env, `s${i}`, bandTurn(DERIVED["text-statement-first"]()), { minAgo: min });
  marker(env, "s0", "p0");
  verdict(env, "s0", "p0", PASS_NONE);
  marker(env, "s1", "p1", { minAgo: 5 });
  const m = measure(env, ["--hours", "7"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^verdict coverage: usable 1, missing 0, malformed 0, unchecked 0, pending 1, unobserved-inject 0$/m);
  assert.match(m.out, /^primary: 1 of 1 usable checked Band turns pass \(100%\)$/m);
});

test("unchecked verdicts are counted per reason; recorded blocks and block-unrecorded are counted; orphans counted", () => {
  const { env } = box();
  transcript(env, "a", bandTurn());
  marker(env, "s", "u1");
  verdict(env, "s", "u1", { verdict: "unchecked", uncheckedReason: "no-turn", work: null });
  const k = marker(env, "s", "b1");
  verdict(env, "s", "b1", { verdict: "fail", mode: "block" });
  createRecord(env, "s", k, "block", { session: "s", promptId: "b1", at: ago(19), work: 3 });
  const k3 = marker(env, "s", "b2");
  verdict(env, "s", "b2", { verdict: "fail", mode: "block" });
  writeFileSync(recordPath(env, "s", k3, "block"), "");
  createRecord(env, "s", "prompt:ghost", "verdict", { session: "s", promptId: "ghost", at: ago(10), verdict: "fail" });
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^verdict coverage: usable 2, missing 0, malformed 0, unchecked 1 \(no-turn 1\), pending 0, unobserved-inject 0$/m);
  assert.match(m.out, /^blocks: recorded 1 \(an upper bound on emitted\), block-unrecorded 1$/m);
  assert.match(m.out, /^orphans: 1$/m);
});

test("--sample pass-statement 1 prints the declared names and the request text from the transcript", () => {
  const { env } = box();
  const entries = bandTurn(DERIVED["band-statement-first"](), "agent", "@x/y implement the retry logic in the sync worker");
  const path = transcript(env, "a", entries);
  marker(env, "a", "p1", { transcriptPath: path, from: "agent" });
  verdict(env, "a", "p1", { verdict: "pass-statement", declared: { none: false, names: ["research"], text: "Skills: research", source: "band-reply", pos: null }, openerUuid: entries[0].uuid });
  const m = measure(env, ["--hours", "7", "--sample", "pass-statement", "1"]);
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /declared: Skills: research \(band-reply\)/);
  assert.match(m.out, /invoked: \[\]/);
  assert.match(m.out, /request: implement the retry logic in the sync worker/);
});

test("--sample with the transcript gone prints request unavailable", () => {
  const { env } = box();
  marker(env, "a", "p1", { transcriptPath: "/nonexistent/x.jsonl" });
  verdict(env, "a", "p1", { verdict: "pass-none", declared: { none: true, names: [], text: "Skills: none", source: "assistant-text", pos: null }, openerUuid: "u" });
  assert.match(measure(env, ["--hours", "7", "--sample", "pass-none", "3"]).out, /request unavailable/);
});

test("a window longer than retentionDays is refused and says so", () => {
  const { env } = box({ config: { retentionDays: 14 } });
  const m = measure(env, ["--hours", String(15 * 24)]);
  assert.equal(m.status, 1);
  assert.match(m.stderr, /longer than retentionDays \(14 days\)/);
});

test("no transcripts at all: coverage unknown (transcripts absent)", () => {
  const { env } = box();
  marker(env, "a", "p1");
  verdict(env, "a", "p1", { verdict: "fail" });
  assert.match(measure(env, ["--hours", "7"]).out, /^coverage: unknown \(transcripts absent\)$/m);
});

test("Codex records print in their own section with coverage unknown", () => {
  const { env } = box();
  transcript(env, "a", bandTurn());
  marker(env, "c1", "t1", { harness: "codex", band: false, from: null });
  verdict(env, "c1", "t1", { verdict: "pass-statement", harness: "codex", declared: { none: false, names: ["research"], text: "Skills: research", source: "last-message", pos: { end: true } }, statementOrder: "end" }, { harness: "codex" });
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^== harness codex ==$/m);
  assert.match(m.out, /^coverage: unknown \(no independent Codex prompt count\)$/m);
  assert.match(m.out, /^partial: coverage unknown \(no independent Codex prompt count\), /m);
  assert.match(m.out, /statementOrder before 0, after 0, end 1/);
});

test("a marker outside the window is not counted; an old transcript is not read", () => {
  const { env } = box();
  const p = transcript(env, "a", bandTurn(), { minAgo: 60 * 10 });
  const t = (NOW - 10 * 3_600_000) / 1000;
  utimesSync(p, t, t);
  marker(env, "a", "p1", { minAgo: 60 * 10 });
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^markers: 0 /m);
  assert.match(m.out, /^coverage: unknown \(transcripts absent\)$/m);
});

// Round 3 (cross-lab review): a discovery or metadata failure is a coverage failure. Listing the
// projects root, listing a project directory, stat'ing a transcript, listing turns/ or a session
// directory, and reading a record file each count, so the primary figure is never unqualified
// beside data the scan could not see. chmod does not restrict root, so these skip under root.
const ROOT_SKIP = process.getuid?.() === 0 && "running as root: chmod 000 does not stop root from reading, so the failure cannot be produced";

/** Run `fn` with `path` chmod'ed to `mode`, restoring 0o755 and removing `cleanup` afterwards. */
function withMode(path, mode, cleanup, fn) {
  chmodSync(path, mode);
  try {
    return fn();
  } finally {
    chmodSync(path, 0o755);
    rmSync(cleanup, { recursive: true, force: true });
  }
}

/** A transcript in project directory `project` (beside the default `p`). */
function transcriptIn(env, project, name, entries) {
  const dir = join(env.HOME, ".claude", "projects", project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.jsonl`), `${entries.map((e) => JSON.stringify({ ...e, timestamp: ago(30) })).join("\n")}\n`);
  return dir;
}

test("one readable project beside one unlistable project: parse health FAILED, primary partial", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  const hidden = transcriptIn(env, "q", "b", bandTurn());
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = withMode(hidden, 0o000, root, () => measure(env, ["--hours", "7"]));
  assert.equal(m.status, 0, m.stderr);
  assert.match(m.out, /^parse health: FAILED \(unreadable files 0, .*, unlistable directories 1, non-object lines 0\)$/m);
  assert.match(m.out, /^coverage: unknown \(transcript parse failed\)$/m);
  assert.match(m.out, /^primary \(partial\): 1 of 1 usable checked Band turns pass \(100%\)$/m);
  assert.doesNotMatch(m.out, /^primary: /m);
});

test("control: the same two projects, both readable, give parse health ok and an unqualified figure", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  transcriptIn(env, "q", "b", DERIVED["dup-skill"]()); // not a Band session, so the counts still agree
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^parse health: ok$/m);
  assert.match(m.out, /^records: ok$/m);
  assert.match(m.out, /^primary: 1 of 1 usable checked Band turns pass \(100%\)$/m);
});

test("a transcript whose stat fails counts as an unreadable file: parse health FAILED, primary partial", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  const dir = join(env.HOME, ".claude", "projects", "p");
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  // r-- without x: the directory lists, but nothing in it can be stat'ed.
  const m = withMode(dir, 0o444, root, () => measure(env, ["--hours", "7"]));
  assert.match(m.out, /^parse health: FAILED \(unreadable files 1, /m);
  assert.match(m.out, /^primary \(partial\): /m);
});

test("an unlistable projects root is a parse failure, not transcripts absent", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = withMode(join(env.HOME, ".claude", "projects"), 0o000, root, () => measure(env, ["--hours", "7"]));
  assert.match(m.out, /unlistable directories 1, /);
  assert.match(m.out, /^coverage: unknown \(transcript parse failed\)$/m);
  assert.match(m.out, /^primary \(partial\): /m);
});

test("a plain file in the projects root (ENOTDIR) is skipped silently: parse health ok", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  writeFileSync(join(env.HOME, ".claude", "projects", ".DS_Store"), "x");
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^parse health: ok$/m);
  assert.match(m.out, /^primary: 1 of 1 /m);
});

test("a JSON line that is not an object counts in parse health", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()), { raw: ["42"] });
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^parse health: FAILED \(.*non-object lines 1\)$/m);
  assert.match(m.out, /^primary \(partial\): /m);
});

test("an unlistable turns/ session directory: records FAILED, primary partial", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  marker(env, "b", "p2");
  const hidden = recordPath(env, "b", "prompt:p2", "marker").replace(/\/[^/]+$/, "");
  const m = withMode(hidden, 0o000, root, () => measure(env, ["--hours", "7"]));
  assert.match(m.out, /^records: FAILED \(unlistable directories 1, unreadable record files 0, malformed markers in window 0\)$/m);
  assert.match(m.out, /^primary \(partial\): 1 of 1 /m);
  assert.match(m.out, /^partial: the turn records could not all be read /m);
});

test("an unlistable turns/ root: records FAILED, primary partial", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const m = withMode(turnsRoot(env), 0o000, root, () => measure(env, ["--hours", "7"]));
  assert.match(m.out, /^records: FAILED \(unlistable directories 1, /m);
  assert.match(m.out, /^primary \(partial\): /m);
});

test("an unreadable record file: records FAILED, primary partial", { skip: ROOT_SKIP }, () => {
  const { root, env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  marker(env, "b", "p2");
  const m = withMode(recordPath(env, "b", "prompt:p2", "marker"), 0o000, root, () => measure(env, ["--hours", "7"]));
  assert.match(m.out, /unreadable record files 1, malformed markers in window 0\)$/m);
  assert.match(m.out, /^primary \(partial\): /m);
});

test("a marker file in the window that does not parse: records FAILED, primary partial", () => {
  const { env } = box();
  transcript(env, "a", bandTurn(DERIVED["text-statement-first"]()));
  marker(env, "a", "p1");
  verdict(env, "a", "p1", PASS_NONE);
  const bad = recordPath(env, "b", "prompt:p2", "marker");
  mkdirSync(bad.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(bad, "{not json");
  const m = measure(env, ["--hours", "7"]);
  assert.match(m.out, /^records: FAILED \(unlistable directories 0, unreadable record files 0, malformed markers in window 1\)$/m);
  assert.match(m.out, /^primary \(partial\): /m);
});
