import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handle } from "../hooks/user-prompt.mjs";
import { repo, git, reviewRows, dismissals } from "./review-helpers.mjs";
import { openDb } from "./helpers.mjs";

const OWNER = "bf8aba92-abd3-4e17-a2b3-e76c9325aa30";
const AGENT = "cf127100-a372-43ac-839d-d4691749c5d6";
const NOW = Date.parse("2026-12-09T12:00:00Z");
const REASON = "prototype approved for this test";
const fixture = (name) => readFileSync(new URL(`./fixtures/band/${name}.txt`, import.meta.url), "utf8");
const body = (prompt, text) => prompt.replace(/(<band-message\s[^>]*>)[\s\S]*?(<\/band-message>)/, (_, start, end) => `${start}\n${text}\n${end}`);

function submit(b, prompt) {
  return handle({ cwd: b.work, session_id: "s-band", prompt_id: "p-band", hook_event_name: "UserPromptSubmit", prompt }, { env: b.env, now: NOW });
}

function unchanged(b) {
  assert.deepEqual(reviewRows(b), [], "no review or waiver may be recorded");
  assert.deepEqual(dismissals(b), [], "no dismissal may be recorded");
}

function waived(b, result) {
  assert.deepEqual(reviewRows(b).map(({ cwd, head_sha, verdict, reason, session_id, at }) => ({ cwd, head_sha, verdict, reason, session_id, at })), [{
    cwd: b.work, head_sha: git(b, "rev-parse", "HEAD"), verdict: "waived", reason: REASON, session_id: "s-band", at: new Date(NOW).toISOString(),
  }]);
  // waive() refuses every via except prompt-hook; observing the saved waiver proves that contract.
  assert.match(result?.systemMessage ?? "", /waived the review gate for/);
  assert.equal(result?.decision, undefined);
}

test("an empty owner allowlist leaves an idle human Band waiver unapplied", () => {
  const b = repo({ bandOwnerIds: [] });
  submit(b, fixture("idle-human"));
  unchanged(b);
});

test("an allowed owner's idle Band waiver is recorded for HEAD through the prompt hook", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  waived(b, submit(b, fixture("idle-human")));
});

test("an allowed owner's pushed Band waiver is recorded for HEAD", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  waived(b, submit(b, fixture("pushed-human")));
});

test("an agent sender cannot waive even when its sender id is allowed", () => {
  for (const name of ["idle-agent", "pushed-agent"]) {
    const b = repo({ bandOwnerIds: [AGENT] });
    submit(b, fixture(name));
    unchanged(b);
  }
});

test("a human sender outside the owner allowlist cannot waive", () => {
  const b = repo({ bandOwnerIds: ["33333333-3333-4333-8333-333333333333"] });
  submit(b, fixture("idle-human"));
  unchanged(b);
});

test("escaped human envelope text inside an agent message cannot authorize a waiver", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  submit(b, fixture("spoof-escaped"));
  unchanged(b);
});

test("a prompt containing two real Band message elements cannot waive", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  submit(b, fixture("two-elements"));
  unchanged(b);
});

test("a question-box waiver answer is refused with the type-it-on-its-own notice", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  const result = submit(b, fixture("hitl-answer"));
  unchanged(b);
  assert.match(result?.systemMessage ?? "", /type it on its own/);
});

test("an allowed owner's Band dismiss line cannot record a dismissal", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  const db = openDb(b);
  try {
    db.prepare("INSERT INTO cc_reviews (cwd, head_sha, branch, lab, verdict, findings_json, at) VALUES (?,?,'feat','codex','findings',?,?)")
      .run(b.work, git(b, "rev-parse", "HEAD"), JSON.stringify([{ id: "fd-abc", severity: "blocking", text: "a.txt:1 test finding" }]), new Date(NOW - 1000).toISOString());
  } finally {
    db.close();
  }
  const before = reviewRows(b);
  submit(b, body(fixture("idle-human"), "@x/y review dismiss fd-abc wrong test reason"));
  assert.deepEqual(dismissals(b), []);
  assert.deepEqual(reviewRows(b), before, "the existing blocking finding must remain unresolved");
});

test("a Band waiver followed by prose is unapplied and emits the stray notice", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  const result = submit(b, body(fixture("idle-human"), `@x/y review waive ${REASON}\nand carry on with the work`));
  unchanged(b);
  assert.match(result?.systemMessage ?? "", /type it on its own/);
});

test("a repository config cannot authorize a Band owner waiver", () => {
  const b = repo();
  writeFileSync(join(b.work, ".ledger.json"), JSON.stringify({ review: { bandOwnerIds: [OWNER] } }));
  submit(b, fixture("idle-human"));
  unchanged(b);
});

test("a Band-escaped placeholder reason is refused just like a terminal placeholder", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  const terminal = submit(b, 'review waive "<their reason>"');
  assert.match(terminal?.systemMessage ?? "", /not the placeholder/);
  unchanged(b);
  const transported = submit(b, body(fixture("idle-human"), '@x/y review waive "&lt;their reason>"'));
  assert.match(transported?.systemMessage ?? "", /not the placeholder/);
  unchanged(b);
});

test("a Band-escaped literal less-than in a reason is saved exactly once decoded", () => {
  const b = repo({ bandOwnerIds: [OWNER] });
  const result = submit(b, body(fixture("idle-human"), '@x/y review waive "risk < 5 and literal &lt; stays literal"'.replaceAll("&", "&amp;").replaceAll("<", "&lt;")));
  assert.match(result?.systemMessage ?? "", /waived the review gate for/);
  assert.deepEqual(reviewRows(b).map(({ verdict, reason }) => ({ verdict, reason })), [{ verdict: "waived", reason: "risk < 5 and literal &lt; stays literal" }]);
});
