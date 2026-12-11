import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, cli, hook, openDb, typed } from "./helpers.mjs";
import { ask, askWord, judgeCommand, JUDGE_TIMEOUT_MS } from "../lib/ledger-judge.mjs";

const SID = "s-review";

function git(b, ...args) {
  const r = spawnSync("git", args, { cwd: b.work, encoding: "utf8", env: { ...b.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function commit(b, name, text) {
  writeFileSync(join(b.work, name), text);
  git(b, "add", name);
  git(b, "commit", "-qm", `add ${name}`);
  return git(b, "rev-parse", "HEAD");
}

/** A repo with a commit on main and one on branch `feat`, the user file's review settings, and a note so the note gate passes. */
function repo(review = {}) {
  const b = sandbox();
  git(b, "init", "-q", "-b", "main");
  commit(b, "a.txt", "one\n");
  git(b, "checkout", "-q", "-b", "feat");
  commit(b, "b.txt", "two\n");
  b.writeConfig({ review: { mode: "gate", ...review } });
  cli(b, ["note", "pushing the change"], { env: { LEDGER_SESSION_ID: SID } });
  return b;
}

/** An executable stub that prints `reply` (and its argv to `<path>.args`, env to `<path>.env`, cwd to `<path>.pwd`), exiting `code`. */
function stub(b, name, reply, code = 0) {
  const path = join(b.root, `stub-${name}`);
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > "${path}.args"\nenv > "${path}.env"\npwd -P > "${path}.pwd"\ncat > /dev/null\ncat <<'EOF'\n${reply}\nEOF\nexit ${code}\n`);
  chmodSync(path, 0o755);
  return path;
}

// The first line is verbatim from a live `kimi -p … --output-format stream-json` run (kimi 2.1.1);
// the assistant line has the shape kimi's PromptJsonWriter writes: {"role":"assistant","content":…}.
const KIMI_META = '{"role":"meta","type":"system.version","version":"2.1.1"}';
/** A kimi stub replying in stream-json: the meta line, then `reply` as one assistant message (or a tool call first). */
function kimi(b, reply, { toolCall = false } = {}) {
  const lines = [KIMI_META];
  if (toolCall) lines.push(JSON.stringify({ role: "assistant", tool_calls: [{ type: "function", id: "t1", function: { name: "Bash", arguments: '{"command":"id"}' } }] }), JSON.stringify({ role: "tool", tool_call_id: "t1", content: "uid=1" }));
  lines.push(JSON.stringify({ role: "assistant", content: reply }));
  return stub(b, "kimi", lines.join("\n"));
}

/** A folder holding a `gh` stub that prints `sha` for `gh pr view … --json headRefOid`; its argv goes to `<dir>/gh.args`. */
function ghStub(b, sha) {
  const dir = join(b.root, "ghbin");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "gh"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/gh.args"\n${sha ? `echo ${sha}` : "echo 'no pull requests found' >&2; exit 1"}\n`);
  chmodSync(join(dir, "gh"), 0o755);
  return { PATH: `${dir}:${b.env.PATH}` };
}

/** A judge stub: prints `answer`, appends one line per call to `<path>.calls`, saves its stdin to `<path>.prompt`. */
function judge(b, answer) {
  const path = join(b.root, `judge-${answer}`);
  writeFileSync(path, `#!/bin/sh\ncat > "${path}.prompt"\necho x >> "${path}.calls"\necho ${answer}\n`);
  chmodSync(path, 0o755);
  return path;
}
const calls = (path) => {
  try {
    return readFileSync(`${path}.calls`, "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};

const review = (b, args = [], env = {}) => cli(b, ["review", ...args], { env: { LEDGER_SESSION_ID: SID, ...env } });
const push = (b, command = "git push origin feat", env = {}) =>
  hook(b, "pre-tool-use", { session_id: SID, cwd: b.work, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, { env });
const decision = (r) => r.json?.hookSpecificOutput?.permissionDecision ?? "allow";
const reviews = (b) => {
  const db = openDb(b);
  try {
    return db.prepare("SELECT lab, verdict, findings, reason, model FROM cc_reviews ORDER BY id").all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
};
const reviewBounces = (b) => {
  const db = openDb(b);
  try {
    return db.prepare("SELECT outcome FROM cc_bounces WHERE rule = 'reviewGate' ORDER BY id").all().map((r) => r.outcome);
  } finally {
    db.close();
  }
};

test("review (a): PASS from the lab → a pass row and the gate allows silently", () => {
  const b = repo();
  const env = { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") };
  const r = review(b, [], env);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^codex: pass$/m);
  assert.deepEqual(reviews(b).map((x) => [x.lab, x.verdict]), [["codex", "pass"]]);
  const p = push(b);
  assert.equal(p.out, "");
  // codex reads its prompt from stdin: the last argument is `-`, in a read-only sandbox.
  const args = readFileSync(`${env.LEDGER_REVIEW_BIN_CODEX}.args`, "utf8").trim().split("\n");
  assert.equal(args[0], "exec");
  assert.equal(args.at(-1), "-");
  assert.ok(args.includes("read-only"));
});

test("review (b): findings → a findings row; the gate denies with them; SessionStart names the count; a reviewGate bounce", () => {
  const b = repo();
  const env = { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. a.txt:1 off by one\n2. b.txt:1 missing check") };
  review(b, [], env);
  assert.equal(reviews(b)[0].verdict, "findings");
  const p = push(b);
  assert.equal(decision(p), "deny");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /codex:\n1\. \[should\] (fd-[a-z0-9]+: )?a\.txt:1 off by one/);
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /review waive/);
  const ctx = hook(b, "session-start", { session_id: SID, cwd: b.work, source: "startup" }).json.hookSpecificOutput.additionalContext;
  assert.match(ctx, /ledger: cross-lab review found 2 finding\(s\) on [0-9a-f]{8}; run `.*review status`/);
  assert.deepEqual(reviewBounces(b), [null]);
  // gh pr merge: the gate asks gh for the pull request's head commit and checks that commit.
  const gh = ghStub(b, git(b, "rev-parse", "HEAD"));
  assert.equal(decision(push(b, "gh pr merge 12 --rebase", gh)), "deny", "gh pr merge is gated too");
  assert.match(readFileSync(join(b.root, "ghbin", "gh.args"), "utf8"), /^pr\nview\n12\n--json\nheadRefOid\n/);
});

test("review (c): addressed needs a reason and an earlier commit's findings; with both and the judge saying yes, the gate allows", () => {
  const b = repo();
  const bare = review(b, ["addressed"]);
  assert.equal(bare.code, 1);
  assert.match(bare.out, /^refused review addressed needs the reason/);
  assert.match(review(b, ["addressed", "fixed"]).out, /^refused no outstanding review findings on an earlier commit/);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] c.txt:1 bug") });
  commit(b, "c.txt", "fix\n");
  const r = review(b, ["addressed", "the bug is fixed in c.txt"], { LEDGER_JUDGE_BIN: judge(b, "yes") });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?c\.txt:1 bug$/m);
  assert.equal(push(b).out, "");
  assert.deepEqual(reviewBounces(b), [], "no bounce: the push was never denied");
});

test("review (d): a failing or missing lab → unavailable row with the error; the gate allows with a notice", () => {
  const b = repo();
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "boom", 3) });
  assert.equal(r.code, 0);
  assert.match(r.out, /^codex: unavailable: .* exited 3: boom \(5 bytes on stdout, 0 on stderr; tail kept, see review status\)$/m);
  let p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /review gate open for [0-9a-f]{8}: every lab was unavailable \(codex unavailable: /);
  const b2 = repo();
  review(b2, [], { LEDGER_REVIEW_BIN_CODEX: join(b2.root, "no-such-codex") });
  assert.equal(reviews(b2)[0].verdict, "unavailable");
  assert.match(reviews(b2)[0].reason, /not found/);
  p = push(b2);
  assert.equal(decision(p), "allow");
});

test("review (e): waive needs a reason; with one, the gate allows and the reason is recorded", () => {
  const b = repo();
  // 0.4.12: waive is typed by the human as a prompt; the CLI refuses it (review-waive-lock.test.mjs).
  const bare = typed(b, "review waive");
  assert.match(bare.message, /^1: refused review waive needs the reason/m);
  assert.equal(decision(push(b)), "deny", "no row yet");
  assert.match(typed(b, "review waive prototyping, Jo said push it").message, /waived the review gate for/);
  assert.equal(push(b).out, "");
  assert.deepEqual(reviews(b).map((x) => [x.lab, x.verdict, x.reason]), [["ledger", "waived", "prototyping, Jo said push it"]]);
  assert.deepEqual(reviewBounces(b), ["satisfied"], "the earlier deny is satisfied by the allowed push");
});

test("review (f): mode advise never denies; it says so when HEAD has no review", () => {
  const b = repo({ mode: "advise" });
  const p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /no cross-lab review for [0-9a-f]{8}; run `.*review`/);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. bug") });
  const q = push(b);
  assert.equal(decision(q), "allow");
  assert.match(q.json.systemMessage, /found problems/);
});

test("review (g): mode off → no rows from review, no notices from the gate", () => {
  const b = repo({ mode: "off" });
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  assert.match(r.out, /review\.mode is off/);
  assert.equal(push(b).out, "");
  assert.deepEqual(reviews(b), []);
  assert.deepEqual(reviewBounces(b), []);
});

test("review (h): a new commit after a pass is unreviewed: the gate denies again", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  assert.equal(push(b).out, "");
  commit(b, "d.txt", "more\n");
  const p = push(b);
  assert.equal(decision(p), "deny");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /no cross-lab review for/);
});

test("review (i): the store unreachable → the push is allowed with a notice", () => {
  const b = repo();
  const p = push(b, "git push", { LEDGER_DB: b.work });
  assert.equal(p.code, 0);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /ledger/);
});

test("review (j): two labs, one pass one findings → deny naming the findings lab", () => {
  const b = repo({ labs: ["codex", "kimi"] });
  const env = { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_REVIEW_BIN_KIMI: kimi(b, "1. kimi saw a race") };
  review(b, [], env);
  assert.deepEqual(reviews(b).map((x) => [x.lab, x.verdict]), [["codex", "pass"], ["kimi", "findings"]]);
  const reason = push(b).json.hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /kimi:\n1\. \[should\] (fd-[a-z0-9]+: )?kimi saw a race/);
  assert.ok(!reason.includes("codex:"), reason);
  // kimi takes the prompt as its -p argument, with stream-json output and the tool-free agent file.
  const args = readFileSync(`${env.LEDGER_REVIEW_BIN_KIMI}.args`, "utf8");
  assert.match(args, /^-p\n/);
  assert.match(args, /--output-format\nstream-json\n/);
  assert.match(args, /--agent-file\n.*ledger-reviewer\.md\n--skills-dir\n/);
});

test("review (k): two labs, one unavailable one pass → allow, the notice names the unavailable lab", () => {
  const b = repo({ labs: ["codex", "claude"], maxRounds: 9 });
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_REVIEW_BIN_CLAUDE: stub(b, "claude", "nope", 1) });
  const p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /review passed for [0-9a-f]{8}; claude unavailable: /);
});

test("review (l): --labs overrides review.labs for one run", () => {
  const b = repo({ labs: ["codex", "kimi"] });
  review(b, ["--labs", "kimi"], { LEDGER_REVIEW_BIN_KIMI: kimi(b, "PASS") });
  assert.deepEqual(reviews(b).map((x) => x.lab), ["kimi"]);
});

// 0.3.1: no built-in profile. A user config with profiles: {glm: ""} is rejected by the config
// loader (a non-empty string is required), and with a built-in default that rejection silently
// ran every GLM review under --profile agent-system-2.
test("review: glm runs through omp with no --profile and zai/glm-5.3; review.profiles.glm and review.models.glm override", () => {
  const b = repo({ labs: ["glm"] });
  const bin = stub(b, "omp", "PASS");
  review(b, [], { LEDGER_REVIEW_BIN_GLM: bin });
  let args = readFileSync(`${bin}.args`, "utf8").split("\n");
  assert.equal(args[0], "-p");
  assert.ok(!args.includes("--profile"), `no --profile by default: ${args.join(" ")}`);
  assert.deepEqual(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2), ["--model", "zai/glm-5.3"]);
  assert.ok(args.some((a) => /^@.*change\.diff$/.test(a)), "the diff goes in as an @file");
  assert.deepEqual(reviews(b).map((x) => [x.lab, x.verdict, x.model]), [["glm", "pass", "zai/glm-5.3"]]);
  b.writeConfig({ review: { mode: "gate", labs: ["glm"], models: { glm: "zai/glm-5.3-flash" }, profiles: { glm: "work" } } });
  review(b, [], { LEDGER_REVIEW_BIN_GLM: bin });
  args = readFileSync(`${bin}.args`, "utf8").split("\n");
  assert.deepEqual(args.slice(args.indexOf("--profile"), args.indexOf("--profile") + 2), ["--profile", "work"]);
  assert.ok(args.includes("zai/glm-5.3-flash"), args.join(" "));
});

test("review: a project file's review key is ignored with a notice; the user file decides", () => {
  const b = repo({ mode: "gate" });
  writeFileSync(join(b.work, ".ledger.json"), JSON.stringify({ review: { mode: "off" } }));
  const p = push(b);
  assert.equal(decision(p), "deny");
  assert.match(p.json.systemMessage, /review is read from the user file only/);
});

test("review: status lists the rows for HEAD and the gate's state", () => {
  const b = repo({ labs: ["codex", "kimi"] });
  assert.match(review(b, ["status"]).out, /: none; review\.mode gate would deny a push/);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_REVIEW_BIN_KIMI: kimi(b, "1. x") });
  const out = review(b, ["status"]).out;
  assert.match(out, /: findings; review\.mode gate would deny a push/);
  assert.match(out, /codex\s+pass/);
  assert.match(out, /kimi\s+findings\n {2}1\. \[should\] (fd-[a-z0-9]+: )?x/);
});

test("review: doctor warns per configured lab whose binary is missing, and not when mode is off", () => {
  const b = repo({ labs: ["codex", "glm"] });
  openDb(b).close();
  const r = cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath, LEDGER_REVIEW_BIN_GLM: join(b.root, "no-omp") } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok {3}review codex: /m);
  assert.match(r.out, /^warn review glm: .*no-omp not found on PATH/m);
  b.writeConfig({ review: { mode: "off", labs: ["glm"] } });
  assert.ok(!cli(b, ["doctor"]).out.includes("review glm"));
});

test("severity parsing: tagged, untagged and mixed items; nits only is pass-with-nits", async () => {
  const { parseReply } = await import("../lib/review/common.mjs");
  const tagged = parseReply("1. [blocking] a.js:3 null deref\n2. **[nit]** b.js:9 name\n3. [Should] c.js:1 missing test\n   it would catch the regression");
  assert.equal(tagged.verdict, "findings");
  assert.deepEqual(tagged.items.map((i) => i.severity), ["blocking", "nit", "should"]);
  assert.equal(tagged.items[2].text, "c.js:1 missing test\nit would catch the regression");
  assert.deepEqual(parseReply("1. something off\n2. [nit] style").items.map((i) => i.severity), ["should", "nit"]);
  assert.deepEqual(parseReply("just a paragraph of worry").items, [{ severity: "should", text: "just a paragraph of worry" }]);
  assert.equal(parseReply("1. [nit] a\n2. [nit] b").verdict, "pass-with-nits");
  assert.equal(parseReply("**PASS**").verdict, "pass");
});

// 0.5.2: an all-clear may list what the reviewer could not check, each line starting "Not checked:".
// Any other reply is read as before: numbered findings keep their severity, prose is one should.
test("all-clear: PASS then only Not checked: lines is pass-with-nits with one nit holding those lines", async () => {
  const { parseReply } = await import("../lib/review/common.mjs");
  const one = parseReply("PASS\nNot checked: the migration against a real database.");
  assert.deepEqual(one, { verdict: "pass-with-nits", findings: "PASS\nNot checked: the migration against a real database.", items: [{ severity: "nit", text: "Not checked: the migration against a real database." }] });
  const several = parseReply("**PASS**\n\nNot checked: callers outside the diff.\n- not checked: the shell script on Linux.\n**Not checked:** the README example.");
  assert.equal(several.verdict, "pass-with-nits");
  assert.equal(several.items.length, 1);
  assert.equal(several.items[0].severity, "nit");
  assert.equal(several.items[0].text, "Not checked: callers outside the diff.\n- not checked: the shell script on Linux.\n**Not checked:** the README example.");
  assert.match(several.findings, /^\*\*PASS\*\*\n/);
});

test("all-clear: the prompt's last line states the all-clear format", async () => {
  const { PROMPT } = await import("../lib/review/common.mjs");
  assert.equal(PROMPT.split("\n").at(-1), 'If you find nothing worth fixing, the first line of your reply is the single word PASS. After it, the only thing allowed is what you could not check, each on its own line starting with "Not checked:". Any other text is recorded as a finding.');
});

test("all-clear: a lone PASS is unchanged", async () => {
  const { parseReply } = await import("../lib/review/common.mjs");
  for (const t of ["PASS", " pass. ", "**PASS**", "PASS\n\n"]) assert.deepEqual(parseReply(t), { verdict: "pass", findings: null, items: [] }, t);
});

test("all-clear: PASS followed by any other line stays a finding", async () => {
  const { parseReply } = await import("../lib/review/common.mjs");
  const defect = parseReply("PASS\napi.js:40 leaks access tokens.");
  assert.equal(defect.verdict, "findings");
  assert.deepEqual(defect.items, [{ severity: "should", text: "PASS\napi.js:40 leaks access tokens." }]);
  const after = parseReply("PASS\nNot checked: the retry path.\napi.js:40 leaks access tokens.");
  assert.equal(after.verdict, "findings");
  assert.deepEqual(after.items.map((i) => i.severity), ["should"]);
  assert.equal(after.findings, "PASS\nNot checked: the retry path.\napi.js:40 leaks access tokens.");
  const numbered = parseReply("PASS\n1. [blocking] x");
  assert.equal(numbered.verdict, "findings");
  assert.deepEqual(numbered.items, [{ severity: "blocking", text: "x" }]);
  // A numbered finding keeps its own severity after PASS: a tagged nit is still only a nit.
  const nit = parseReply("PASS\n1. [nit] api.js:40 needs a comment.");
  assert.equal(nit.verdict, "pass-with-nits");
  assert.deepEqual(nit.items, [{ severity: "nit", text: "api.js:40 needs a comment." }]);
});

test("all-clear: prose all-clears and prose findings stay one should finding, as before", async () => {
  const { parseReply } = await import("../lib/review/common.mjs");
  const prose = [
    "No actionable bugs found. The review also identified a security vulnerability: api.js:40 logs access tokens.",
    // The five recorded prose all-clears (first sentence as recorded, second sentence plausible).
    "No concrete correctness bug found in the supplied diff. I could not verify the callers of parseRow, which are outside the diff.",
    "No concrete correctness findings in the supplied diff. The migration was not run, so its behaviour on existing rows is unverified.",
    "No actionable bugs found in the supplied diff. Not verified: how the new flag interacts with the cache.",
    "No actionable findings in the supplied diff. I did not check the shell script on Linux.",
    "No actionable defects found in the supplied diff. Test coverage for the error path could not be confirmed from the diff alone.",
    // Three recorded prose findings.
    "**CLAIM** [P2] Preserve the Spotlight kind when the story is re-ranked. The diff drops it in rank.js:88.",
    "**CLAIM** **[P1] Exclude invalid stories** from the feed before paging. feed.js:120 pages first.",
    "I found two bugs worth fixing before merge. Review coverage is limited to the diff; feed.js:40 and rank.js:12 are both affected.",
  ];
  for (const t of prose) {
    const r = parseReply(t);
    assert.equal(r.verdict, "findings", t);
    assert.equal(r.findings, t);
    assert.deepEqual(r.items, [{ severity: "should", text: t }], t);
  }
});

test("review loop: pass-with-nits allows with a notice listing the nits", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [nit] a.txt:1 trailing space") });
  assert.equal(reviews(b)[0].verdict, "pass-with-nits");
  const p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /review passed for [0-9a-f]{8}; nits, optional:[\s\S]*\[nit\] (?:fd-[a-z0-9]+: )?a\.txt:1 trailing space/);
});

test("review loop: findings → fix → pass over two shas; status shows rounds 1 and 2", () => {
  const b = repo();
  const first = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 wrong value\n2. [nit] b.txt:1 style") });
  assert.match(first.out, /round 1 of 3:/);
  assert.match(first.out, /^codex: findings: 1 blocking, 0 should, 1 nit$/m);
  assert.match(first.out, /^next: fix the blocking and should findings, commit, and run `.*review` again \(round 2 of 3\); a finding that is wrong, intentional or does not matter: ask the human to type its review dismiss line \(review status lists them\)\.$/m);
  commit(b, "a.txt", "fixed\n");
  const second = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: judge(b, "yes") });
  assert.match(second.out, /round 2 of 3:/);
  assert.match(second.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?a\.txt:1 wrong value \(round 1\)$/m);
  assert.equal(push(b).out, "");
  const status = review(b, ["status"]).out;
  assert.match(status, /^round  sha       lab      blocking  should  nit  verdict$/m);
  assert.match(status, /^ {4}1  [0-9a-f]{8}  codex +1 +0 +1  findings$/m);
  assert.match(status, /^ {4}2  [0-9a-f]{8}  codex +0 +0 +0  pass$/m);
});

test("review loop: at review.maxRounds the next round stops and says to ask the human; --force-round continues", () => {
  const b = repo({ maxRounds: 1 });
  const bin = stub(b, "codex", "1. [should] a.txt:1 x");
  const one = review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin });
  assert.match(one.out, /^round 1 of 1 reached: ask the human: they can type `review waive --in \S+ --head [0-9a-f]{40} "<their reason>"` as their whole prompt in a Claude Code session, or you continue with `.*review --force-round`\.$/m);
  commit(b, "e.txt", "e\n");
  const stopped = review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin });
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /^stopped: this would be review round 2 for this branch, and review\.maxRounds is 1\. Ask the human/);
  assert.equal(reviews(b).length, 1, "no row for the stopped round");
  assert.match(review(b, ["--force-round"], { LEDGER_REVIEW_BIN_CODEX: bin }).out, /round 2 of 1 \(forced\):/);
});

test("judge: no on an addressed claim keeps the gate closed and names the finding", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 wrong value") });
  const raised = git(b, "rev-parse", "HEAD");
  commit(b, "z.txt", "unrelated\n");
  const no = judge(b, "no");
  const r = review(b, ["addressed", "it is fine"], { LEDGER_JUDGE_BIN: no });
  assert.equal(r.code, 1);
  assert.match(r.out, /^refused the judge says these findings on [0-9a-f]{8} are not resolved by [0-9a-f]{8}; the gate stays closed:\ncodex: \[blocking\] (?:fd-[a-z0-9]+: )?a\.txt:1 wrong value\n$/);
  assert.match(readFileSync(`${no}.prompt`, "utf8"), /Does this change resolve the finding\? Answer yes or no\./);
  const p = push(b);
  assert.equal(decision(p), "deny");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /a\.txt:1 wrong value/);
  const db = openDb(b);
  const items = JSON.parse(db.prepare("SELECT findings_json FROM cc_reviews ORDER BY id DESC LIMIT 1").get().findings_json);
  db.close();
  // 0.4.12: the finding keeps the fd- id and raisedAt it was given in round 1.
  const [{ id, raisedAt, ...rest }] = items;
  assert.match(id, /^fd-[a-z0-9]+$/);
  assert.match(raisedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([rest], [{ severity: "blocking", text: "a.txt:1 wrong value", since: raised, resolved: false, judge: "no" }]);
});

test("judge: no on a finding a later round dropped keeps it open in that round", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] a.txt:1 missing check") });
  commit(b, "a.txt", "still wrong\n");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: judge(b, "no") });
  assert.match(r.out, /^codex: findings: 0 blocking, 1 should, 0 nit$/m);
  assert.match(r.out, /\[should\] (?:fd-[a-z0-9]+: )?a\.txt:1 missing check \(from round 1; the judge says it is not resolved\)/);
  assert.equal(decision(push(b)), "deny");
});

test("judge: missing → unverified, counted as resolved, and the gate allows with a notice saying so", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 wrong value") });
  commit(b, "a.txt", "fixed\n");
  const r = review(b, ["addressed", "fixed it"], { LEDGER_JUDGE_BIN: join(b.root, "no-such-judge") });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ {2}judge unverified: \[blocking\] (?:fd-[a-z0-9]+: )?a\.txt:1 wrong value$/m);
  const p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /review addressed for [0-9a-f]{8}; 1 finding\(s\) counted as resolved but unverified by the judge: \[blocking\] (?:fd-[a-z0-9]+: )?a\.txt:1 wrong value/);
});

test("judge: a cached answer does not run the judge again", async () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 wrong value") });
  commit(b, "a.txt", "fixed\n");
  const yes = judge(b, "yes");
  assert.equal(review(b, ["addressed", "fixed"], { LEDGER_JUDGE_BIN: yes }).code, 0);
  assert.equal(calls(yes), 1);
  const again = review(b, ["addressed", "fixed, again"], { LEDGER_JUDGE_BIN: yes });
  assert.match(again.out, /^refused no outstanding review findings/, "the first claim already covers those findings");
  assert.equal(calls(yes), 1);
  const db = openDb(b);
  const env = { ...b.env, LEDGER_JUDGE_BIN: yes };
  const first = await ask({ db, config: {}, env, passage: "Finding:\nx\n\nChange (unified diff):\ny" });
  const second = await ask({ db, config: {}, env, passage: "Finding:\nx\n\nChange (unified diff):\ny" });
  assert.deepEqual([first.cached, second.cached, second.verdict], [false, true, "yes"]);
  assert.equal(calls(yes), 2, "the second ask is answered from cc_judge_cache");
  // 0.3.3: the cache keeps the passage and the question, not just the word.
  const rows = db.prepare("SELECT key, question, passage, answer, at FROM cc_judge_cache ORDER BY at").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.answer === "yes" && r.question && r.passage && r.at), JSON.stringify(rows));
  assert.ok(rows.some((r) => r.passage === "Finding:\nx\n\nChange (unified diff):\ny"));
  assert.equal(db.prepare("SELECT count(*) AS n FROM cc_meta WHERE key LIKE 'judge:%'").get().n, 0);
  db.close();
});

test("judge: doctor warns when no judge is configured, and names the i-have-audhd fallback when it is used", () => {
  const b = repo();
  openDb(b).close();
  const r = cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath } });
  assert.match(r.out, /^warn judge: .*addressed claims unverified$/m);
  const profile = join(b.root, "audhd-profile.json");
  writeFileSync(profile, JSON.stringify({ enforcement: { judgeCommand: "echo yes" } }));
  const fallback = cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath, I_HAVE_AUDHD_PROFILE: profile } });
  assert.match(fallback.out, /^ok {3}judge: from enforcement\.judgeCommand in .*audhd-profile\.json \(legacy\)$/m);
});

// 0.3.7: lib/judge.mjs is plugin-kit's shared copy. Ledger's own settings still come first, then
// the shared file, then the i-have-audhd profile.
test("judge: LEDGER_JUDGE_BIN, then review.judgeCommand, then the shared judge file, then the i-have-audhd profile", () => {
  const b = sandbox();
  const profile = join(b.root, "audhd-profile.json");
  writeFileSync(profile, JSON.stringify({ enforcement: { judgeCommand: "legacy-judge" } }));
  const env = { ...b.env, I_HAVE_AUDHD_PROFILE: profile };
  assert.deepEqual(judgeCommand({}, env), { command: "legacy-judge", timeoutMs: JUDGE_TIMEOUT_MS, source: `enforcement.judgeCommand in ${profile} (legacy)`, malformed: null });
  const shared = join(b.env.XDG_CONFIG_HOME, "judge", "config.json");
  mkdirSync(join(b.env.XDG_CONFIG_HOME, "judge"), { recursive: true });
  writeFileSync(shared, JSON.stringify({ command: "shared-judge" }));
  assert.deepEqual(judgeCommand({}, env), { command: "shared-judge", timeoutMs: JUDGE_TIMEOUT_MS, source: shared, malformed: null });
  writeFileSync(shared, JSON.stringify({ command: "shared-judge", timeoutMs: 90000 }));
  assert.equal(judgeCommand({}, env).timeoutMs, 90000, "a shared timeoutMs longer than ledger's 60 s is honoured");
  writeFileSync(shared, JSON.stringify({ command: "shared-judge", timeoutMs: 30000 }));
  assert.equal(judgeCommand({}, env).timeoutMs, JUDGE_TIMEOUT_MS, "ledger's diff judge never runs shorter than 60 s");
  writeFileSync(shared, JSON.stringify({ command: "shared-judge", timeoutMs: 0.5 }));
  assert.equal(judgeCommand({}, env).timeoutMs, JUDGE_TIMEOUT_MS, "a fractional timeoutMs under 1 is no timeout");
  const own = judgeCommand({ review: { judgeCommand: "own-judge" } }, env);
  assert.deepEqual([own.command, own.source], ["own-judge", "review.judgeCommand"]);
  const bin = judgeCommand({ review: { judgeCommand: "own-judge" } }, { ...env, LEDGER_JUDGE_BIN: "env-judge" });
  assert.deepEqual([bin.command, bin.source], ["env-judge", "env LEDGER_JUDGE_BIN"]);
  writeFileSync(shared, "{ not json");
  const broken = judgeCommand({}, env);
  assert.equal(broken.command, null, "a malformed shared file does not fall through to the legacy profile");
  assert.match(broken.malformed, /judge\/config\.json/);
  assert.equal(judgeCommand({ review: { judgeCommand: "own-judge" } }, env).command, "own-judge", "ledger's own setting still wins");
});

// Codex review round 1 of 0.3.7: one regression per finding fixed.

test("0.3.7 S1: the shared timeoutMs reaches dispatch, floored at 60 s, for ask and askWord", async () => {
  const b = sandbox();
  const dir = join(b.env.XDG_CONFIG_HOME, "judge");
  mkdirSync(dir, { recursive: true });
  const seen = [];
  const run = async (_prompt, { command, timeoutMs }) => {
    seen.push([command, timeoutMs]);
    return { ok: true, stdout: "yes\n", stderr: "" };
  };
  const db = openDb(b);
  for (const [timeoutMs, expected] of [[30000, 60000], [90000, 90000]]) {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ command: "shared-judge", timeoutMs }));
    const r = await ask({ db, config: {}, env: b.env, passage: `Finding:\nt${timeoutMs}`, run });
    assert.equal(r.verdict, "yes");
    const w = await askWord({ config: {}, env: b.env, passage: "p", question: "q", words: ["fine"], run: async (p, o) => (await run(p, o), { ok: true, stdout: "fine\n", stderr: "" }) });
    assert.equal(w.answer, "fine");
    assert.deepEqual(seen.splice(0), [["shared-judge", expected], ["shared-judge", expected]], `shared timeoutMs ${timeoutMs}`);
  }
  db.close();
});

test("0.3.7 S2: a judge printing a claude -p --output-format json envelope is read through it", async () => {
  const b = sandbox();
  const envelope = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "yes" });
  const db = openDb(b);
  const env = { ...b.env, LEDGER_JUDGE_BIN: `cat > /dev/null; printf '%s\\n' '${envelope}'` };
  assert.deepEqual(await ask({ db, config: {}, env, passage: "Finding:\nenvelope" }), { verdict: "yes", cached: false, error: null });
  const bold = { ...b.env, LEDGER_JUDGE_BIN: `cat > /dev/null; printf '%s\\n' '${JSON.stringify({ type: "result", result: "**biting**" })}'` };
  assert.deepEqual(await askWord({ config: {}, env: bold, passage: "p", question: "q", words: ["biting", "silent", "fine"] }), { answer: "biting", error: null });
  db.close();
});

test("0.3.7 S3: a malformed shared judge file is named by doctor and by ask's error", async () => {
  const b = repo();
  openDb(b).close();
  mkdirSync(join(b.env.XDG_CONFIG_HOME, "judge"), { recursive: true });
  writeFileSync(join(b.env.XDG_CONFIG_HOME, "judge", "config.json"), "{ nope");
  const r = cli(b, ["doctor"], { env: { LEDGER_REVIEW_BIN_CODEX: process.execPath } });
  assert.match(r.out, /^warn judge: malformed shared judge file .*judge\/config\.json: .*addressed claims unverified$/m);
  const db = openDb(b);
  const a = await ask({ db, config: {}, env: b.env, passage: "Finding:\nmalformed" });
  assert.equal(a.verdict, "unverified");
  assert.match(a.error, /^no judge configured \(malformed .*judge\/config\.json: /);
  db.close();
  const w = await askWord({ config: {}, env: b.env, passage: "p", question: "q", words: ["fine"] });
  assert.deepEqual([w.answer, /^no judge configured \(malformed /.test(w.error)], [null, true]);
});

// Codex review round 1 of 0.3.0: one regression per finding fixed.

test("B1: a review deny becomes an allow with a notice while the store cannot take a write", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 bug") });
  assert.equal(decision(push(b)), "deny");
  const db = openDb(b);
  db.exec("BEGIN IMMEDIATE");
  const p = push(b);
  db.exec("ROLLBACK");
  db.close();
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /ledger/);
  assert.deepEqual(reviewBounces(b), [null], "only the first, writable deny left a row");
});

test("B2: the gate checks the commit the command publishes: another repository, a refspec source, a PR head", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  assert.equal(push(b).out, "", "HEAD is reviewed");
  // Another repository through git -C (quoted, with a space): its HEAD has no review.
  const other = join(b.sibling, "my repo");
  mkdirSync(other);
  const g = (...args) => assert.equal(spawnSync("git", args, { cwd: other, env: { ...b.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).status, 0);
  g("init", "-q");
  writeFileSync(join(other, "x.txt"), "x\n");
  g("add", "x.txt");
  g("commit", "-qm", "x");
  assert.equal(decision(push(b, `git -C "${other}" push origin HEAD`)), "deny");
  // A refspec whose source is an unreviewed branch.
  git(b, "checkout", "-q", "-b", "other");
  commit(b, "o.txt", "o\n");
  git(b, "checkout", "-q", "feat");
  assert.equal(decision(push(b, "git push origin other:main")), "deny");
  assert.equal(push(b, "git push origin +HEAD:main").out, "");
  assert.equal(push(b, "git push origin --delete old").out, "", "a deletion publishes no commit");
  // A command that does not say which commit: allowed, with a notice saying so.
  let p = push(b, "git push --all origin");
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /could not tell which commit this command publishes \(git push --all publishes more than one ref\)/);
  // gh pr merge: --match-head-commit names the commit outright (gh is not asked); gh failing → notice.
  const head = git(b, "rev-parse", "HEAD");
  const gh = ghStub(b, null);
  assert.equal(push(b, `gh pr merge 5 --rebase --match-head-commit ${head}`, gh).out, "");
  p = push(b, "gh pr merge 5 --rebase", gh);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /gh pr view did not name the pull request's head commit \(no pull requests found\)/);
});

test("B3 and round base: rows record the base and the branch as resolved shas; a branch with no main keeps its first base", () => {
  const b = sandbox();
  git(b, "init", "-q", "-b", "work");
  commit(b, "a.txt", "one\n");
  commit(b, "b.txt", "two\n");
  b.writeConfig({ review: { mode: "gate" } });
  const bin = stub(b, "codex", "1. [should] b.txt:1 nit-picky");
  assert.match(review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin }).out, /round 1 of 3:/);
  commit(b, "c.txt", "three\n");
  assert.match(review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin, LEDGER_JUDGE_BIN: judge(b, "yes") }).out, /round 2 of 3:/, "not round 1 again: the base is the first review's");
  const db = openDb(b);
  try {
    const rows = db.prepare("SELECT base_ref, branch FROM cc_reviews ORDER BY id").all();
    assert.equal(new Set(rows.map((r) => r.base_ref)).size, 1);
    assert.match(rows[0].base_ref, /^[0-9a-f]{40}$/);
    assert.deepEqual([...new Set(rows.map((r) => r.branch))], ["work"]);
  } finally {
    db.close();
  }
});

test("B4: reviewers run tool-free, in an empty scratch folder, with an allowlisted environment", () => {
  const b = repo({ labs: ["claude"] });
  const bin = stub(b, "claude", "PASS");
  review(b, [], { LEDGER_REVIEW_BIN_CLAUDE: bin, ANTHROPIC_API_KEY: "k-anthropic", SECRET_TOKEN: "do-not-pass", GH_TOKEN: "gh-secret" });
  const args = readFileSync(`${bin}.args`, "utf8").split("\n");
  assert.deepEqual(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2), ["--tools", ""]);
  assert.ok(args.includes("--strict-mcp-config") && args.includes("--disable-slash-commands"), args.join(" "));
  const env = readFileSync(`${bin}.env`, "utf8");
  assert.match(env, /^ANTHROPIC_API_KEY=k-anthropic$/m);
  assert.match(env, /^LEDGER_ENABLED=0$/m);
  assert.ok(!/SECRET_TOKEN|GH_TOKEN|LEDGER_DB/.test(env), env);
  const pwd = readFileSync(`${bin}.pwd`, "utf8").trim();
  assert.ok(!pwd.startsWith(b.work), `the reviewer ran in ${pwd}, inside the repository`);
  assert.match(pwd, /ledger-review-/);
});

test("B5: kimi's stream-json reply is read from its final assistant message; a tool call makes the review unavailable", () => {
  const b = repo({ labs: ["kimi"] });
  review(b, [], { LEDGER_REVIEW_BIN_KIMI: kimi(b, "PASS") });
  review(b, ["--force-round"], { LEDGER_REVIEW_BIN_KIMI: kimi(b, "PASS", { toolCall: true }) });
  assert.deepEqual(reviews(b).map((x) => [x.lab, x.verdict]), [["kimi", "pass"], ["kimi", "unavailable"]]);
  assert.match(reviews(b)[1].reason, /kimi tried to call a tool/);
});

test("S3: a review timeout kills the CLI's whole process group", async () => {
  const { runProcess } = await import("../lib/review/common.mjs");
  const b = sandbox();
  const pidFile = join(b.root, "child.pid");
  await assert.rejects(runProcess("/bin/sh", ["-c", `sleep 30 & echo $! > "${pidFile}"; wait`], { cwd: b.root, timeoutMs: 300, env: b.env }), /timed out/);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "the grandchild sleep outlived the timeout");
});

test("note (i): only a deny writes a reviewGate bounce; an allow with a notice writes none and satisfies an open one", () => {
  const b = repo({ mode: "advise" });
  const p = push(b);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /no cross-lab review/);
  assert.deepEqual(reviewBounces(b), []);
  b.writeConfig({ review: { mode: "gate" } });
  assert.equal(decision(push(b)), "deny");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [nit] a.txt:1 spacing") });
  assert.match(push(b).json.systemMessage, /nits, optional/);
  assert.deepEqual(reviewBounces(b), ["satisfied"]);
});

test("S1: the push matcher reads shell quoting, comments and here-documents", async () => {
  const { isPushCommand, pushOperations } = await import("../lib/gate.mjs");
  const merge = ["create", "merge"];
  assert.equal(isPushCommand('echo "git push origin main"', merge), false, "a quoted string is an argument, not a push");
  assert.equal(isPushCommand("git commit -m 'then git push' && ls", merge), false);
  assert.equal(isPushCommand("ls # git push later", merge), false, "a comment is not a command");
  assert.equal(isPushCommand("cat <<EOF\ngit push origin main\nEOF\nls", merge), false, "a here-document body is not a command");
  assert.equal(isPushCommand("cat <<'EOF' > notes.md\ngh pr merge 3\nEOF", merge), false);
  assert.equal(isPushCommand("cd x && GIT_TRACE=1 git push", merge), true);
  assert.equal(isPushCommand("cat <<EOF\nbody\nEOF\ngit push", merge), true, "a push after the here-document still counts");
  assert.deepEqual(pushOperations('git -C "my repo" -c user.name=x push origin "feat:main"', merge), [{ tool: "git", cds: [], dirs: ["my repo"], unsupported: null, after: null, args: ["origin", "feat:main"] }]);
  assert.deepEqual(pushOperations('gh pr create --title "git push fix" --head feat', merge), [{ tool: "gh", sub: "create", cds: [], unsupported: null, after: null, args: ["--title", "git push fix", "--head", "feat"] }]);
});

test("live run finding 5: a push with no note and no review is denied once, naming both, and writes both bounce rows", () => {
  const b = sandbox();
  git(b, "init", "-q", "-b", "main");
  commit(b, "a.txt", "one\n");
  git(b, "checkout", "-q", "-b", "feat");
  commit(b, "b.txt", "two\n");
  b.writeConfig({ review: { mode: "gate" } });
  const p = push(b);
  assert.equal(decision(p), "deny");
  const reason = p.json.hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /^ledger: this push needs two things first, and both are missing:\n1\. record what this push is before pushing: .*\n2\. .*review/s);
  const db = openDb(b);
  try {
    assert.deepEqual(db.prepare("SELECT rule FROM cc_bounces ORDER BY id").all().map((r) => r.rule), ["pushNeedsNote", "reviewGate"]);
  } finally {
    db.close();
  }
  // With the note recorded, the deny is the review gate's alone, unchanged in form.
  cli(b, ["note", "pushing the change"], { env: { LEDGER_SESSION_ID: SID } });
  assert.doesNotMatch(push(b).json.hookSpecificOutput.permissionDecisionReason, /two things/);
});

// Codex review round 2 of 0.3.0: one regression per finding fixed.

test("R2-B1: a matching push, a configured push refspec and push.default matching are not taken for HEAD", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  assert.equal(push(b, "git push origin").out, "", "push.default simple publishes HEAD, which is reviewed");
  for (const cmd of ["git push origin :", "git push origin +:"]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "allow");
    assert.match(p.json.systemMessage, /could not tell which commit this command publishes \(refspec \+?: pushes every matching branch\)/);
  }
  git(b, "config", "remote.origin.push", "refs/heads/other:refs/heads/main");
  assert.match(push(b, "git push origin").json.systemMessage, /remote\.origin\.push is configured/);
  git(b, "config", "--unset", "remote.origin.push");
  git(b, "config", "push.default", "matching");
  assert.match(push(b, "git push").json.systemMessage, /push\.default is matching/);
  git(b, "config", "push.default", "nothing");
  assert.equal(push(b, "git push").out, "", "push.default nothing publishes nothing");
});

test("R2-B2 and R3-B4: gh pr create --head checks the branch on the remote as it is now, never a tracking ref; an unbound merge names the commit checked", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const reviewed = git(b, "rev-parse", "HEAD");
  git(b, "checkout", "-q", "-b", "elsewhere");
  const unreviewed = commit(b, "r.txt", "remote\n");
  git(b, "checkout", "-q", "feat");
  const remote = join(b.sibling, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  git(b, "push", "-q", "origin", "elsewhere:feat");
  // The tracking ref says the reviewed commit; the remote has moved on to an unreviewed one.
  git(b, "update-ref", "refs/remotes/origin/feat", reviewed);
  assert.equal(decision(push(b, "gh pr create --head feat --title t")), "deny", "the remote's feat is the pull request's head, and it is unreviewed");
  git(b, "push", "-qf", "origin", "feat:feat");
  git(b, "update-ref", "refs/remotes/origin/feat", unreviewed);
  assert.equal(push(b, "gh pr create --head feat --title t").out, "", "the remote's feat is reviewed, whatever the tracking ref says");
  assert.match(push(b, "gh pr create --head someone:feat --title t").json.systemMessage, /names another owner's branch/);
  assert.match(push(b, "gh pr create --head nowhere --title t").json.systemMessage, /origin has no refs\/heads\/nowhere; a local remote-tracking ref may be stale, so it was not used/);
  git(b, "remote", "set-url", "origin", join(b.sibling, "gone.git"));
  const gone = push(b, "gh pr create --head feat --title t");
  assert.equal(decision(gone), "allow");
  assert.match(gone.json.systemMessage, /git ls-remote origin could not read it \(exit \d+\); a local remote-tracking ref may be stale/);
  const p = push(b, "gh pr merge 7 --rebase", ghStub(b, reviewed));
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, new RegExp(`checked ${reviewed.slice(0, 8)}, the pull request's head as gh reports it now.*--match-head-commit ${reviewed}`));
});

test("gh pr create: a --head inside another option's value is that option's value, and the real --head is the one checked; a repeated --head checks every branch named", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const remote = join(b.sibling, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  git(b, "push", "-q", "origin", "feat:reviewed");
  const unreviewed = commit(b, "u.txt", "unreviewed\n");
  git(b, "push", "-q", "origin", "feat:unreviewed");
  git(b, "reset", "-q", "--hard", "HEAD~1");
  assert.equal(push(b, "gh pr create --head reviewed --title t").out, "", "the reviewed branch passes");
  for (const cmd of [
    "gh pr create --body '--head=reviewed' --head unreviewed --title t",
    "gh pr create -b --head=reviewed -H unreviewed --title t",
    "gh pr create --title --head -H unreviewed",
    "gh pr create --head reviewed --head unreviewed --title t",
    "gh pr create -H reviewed --head=unreviewed --title t",
    "gh pr create -Hunreviewed --title t",
    "gh pr create -H=unreviewed --title t",
    "gh pr create --head reviewed -Hunreviewed --title t",
    "gh pr create -btext --head unreviewed --title t",
  ]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(`no cross-lab review for ${unreviewed.slice(0, 8)}`), cmd);
  }
  assert.equal(push(b, "gh pr create --head reviewed --head reviewed --title t").out, "", "the same reviewed branch named twice passes");
  assert.equal(push(b, "gh pr create -Hreviewed --title t").out, "", "an attached short --head naming the reviewed branch passes");
  assert.equal(push(b, "gh pr create --head reviewed --head someone:feat --title t").out, "", "the local head is checked and reviewed; the foreign one cannot be resolved here");
});

test("gh pr create: a -H inside a short-option cluster is a head, and a value-taking letter in a cluster takes the rest of it as its value", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const remote = join(b.sibling, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  git(b, "push", "-q", "origin", "feat:reviewed");
  const unreviewed = commit(b, "u.txt", "unreviewed\n");
  git(b, "push", "-q", "origin", "feat:unreviewed");
  git(b, "reset", "-q", "--hard", "HEAD~1");
  assert.equal(push(b, "gh pr create -d --title t --body b").out, "", "local HEAD is reviewed");
  for (const cmd of [
    "gh pr create -dHunreviewed --title t --body b",
    "gh pr create -dH unreviewed --title t --body b",
    "gh pr create -dH=unreviewed --title t --body b",
    "gh pr create -dt x -H unreviewed",
    "gh pr create -dtfoo -dHunreviewed",
    "gh pr create -db - -H unreviewed",
  ]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(`no cross-lab review for ${unreviewed.slice(0, 8)}`), cmd);
  }
  // A value-taking letter ends the cluster: the H in -tHunreviewed is part of the title, and the next token is not a value.
  for (const cmd of ["gh pr create -dtHunreviewed --body b", "gh pr create -dbH -Hreviewed", "gh pr create -dHreviewed --body -Hx"]) {
    assert.equal(push(b, cmd).out, "", cmd);
  }
});

test("gh pr create: a foreign --head beside a local one does not skip the local one, in either order", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const remote = join(b.sibling, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  git(b, "push", "-q", "origin", "feat:reviewed");
  const unreviewed = commit(b, "u.txt", "unreviewed\n");
  git(b, "push", "-q", "origin", "feat:unreviewed");
  git(b, "reset", "-q", "--hard", "HEAD~1");
  assert.equal(push(b, "gh pr create --title t --body b").out, "", "local HEAD is reviewed");
  for (const cmd of ["gh pr create --head someone:feat --head unreviewed --title t --body b", "gh pr create --head unreviewed --head someone:feat --title t --body b"]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(`no cross-lab review for ${unreviewed.slice(0, 8)}`), cmd);
  }
  assert.match(push(b, "gh pr create --head someone:feat --title t --body b").json.systemMessage, /--head someone:feat names another owner's branch/);
  assert.equal(push(b, "gh pr create --head someone:feat --head reviewed --title t --body b").out, "", "the local head is reviewed");
});

test("git push: a value-taking letter at the end of a short-option cluster takes the next token, so it is not read as the remote", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const remote = join(b.sibling, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  const unreviewed = commit(b, "u.txt", "unreviewed\n");
  for (const cmd of ["git push -uo ci.skip origin", "git push -uoci.skip origin"]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(`no cross-lab review for ${unreviewed.slice(0, 8)}`), cmd);
  }
});

test("gh pr create --head on a branch whose upstream is origin/main checks the branch's own tip on the remote, not main's; from a `cd` target, with and without --base", () => {
  const b = repo();
  const remote = join(b.root, "remote.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", remote]).status, 0);
  git(b, "remote", "add", "origin", remote);
  git(b, "push", "-q", "origin", "main:main", "feat:feat");
  // `git checkout -b feat origin/main` leaves this upstream: the branch tracks main, HEAD is ahead of it.
  git(b, "config", "branch.feat.remote", "origin");
  git(b, "config", "branch.feat.merge", "refs/heads/main");
  const main = git(b, "rev-parse", "main");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const reviewed = git(b, "rev-parse", "HEAD");
  assert.notEqual(reviewed, main);
  // The session sits in another repository whose HEAD is unreviewed; the command `cd`s into the branch's repo.
  assert.equal(spawnSync("git", ["init", "-q", "-b", "main", b.sibling]).status, 0);
  writeFileSync(join(b.sibling, "s.txt"), "s\n");
  assert.equal(spawnSync("git", ["-C", b.sibling, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "s", "--allow-empty"]).status, 0);
  const from = (command) => hook(b, "pre-tool-use", { session_id: SID, cwd: b.sibling, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, { cwd: b.sibling });
  const cmds = [
    `cd ${b.work} && GH_PAGER=cat gh pr create --repo o/r --base main --head feat --title t --body-file /dev/null`,
    `cd ${b.work} && GH_PAGER=cat gh pr create --repo o/r --head feat --title t --body-file /dev/null`,
    `cd ${b.work} && gh pr create --title t --body-file /dev/null`,
  ];
  for (const c of cmds) {
    const p = from(c);
    assert.equal(decision(p), "allow", `${c} (main ${main.slice(0, 8)}, reviewed head ${reviewed.slice(0, 8)}): ${p.out}`);
    assert.equal(p.out, "", `${c}: the reviewed branch tip passes silently`);
  }
  // An unreviewed head is still refused, naming its own commit and not main's.
  const unreviewed = commit(b, "u.txt", "unreviewed\n");
  git(b, "push", "-q", "origin", "feat:feat");
  for (const c of cmds) {
    const p = from(c);
    assert.equal(decision(p), "deny", c);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(`no cross-lab review for ${unreviewed.slice(0, 8)}`), c);
    assert.doesNotMatch(p.json.hookSpecificOutput.permissionDecisionReason, new RegExp(main.slice(0, 8)), c);
  }
});

test("R2-B3: a same-commit retry, a downgrade to nit and a skipped or unavailable lab do not clear a finding without the judge", () => {
  const b = repo({ labs: ["codex", "claude"], maxRounds: 9 });
  const find = "1. [blocking] a.txt:1 wrong value";
  review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", find) });
  const no = judge(b, "no");
  // The same commit again, now passing: the judge is asked, says no, and the finding stays.
  let r = review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.match(r.out, /^ {2}judge no: \[blocking\] (?:fd-[a-z0-9]+: )?a\.txt:1 wrong value \(round 1\)$/m);
  assert.equal(decision(push(b)), "deny");
  // Listed again only as a nit on a new commit: still a removal, so judged.
  commit(b, "z.txt", "unrelated\n");
  r = review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [nit] a.txt:1 wrong value"), LEDGER_JUDGE_BIN: no });
  assert.match(r.out, /^codex: findings/m);
  assert.equal(decision(push(b)), "deny");
  // codex not run this time: its findings are carried onto the new commit.
  commit(b, "y.txt", "unrelated\n");
  r = review(b, ["--labs", "claude"], { LEDGER_REVIEW_BIN_CLAUDE: stub(b, "claude", "PASS") });
  assert.match(r.out, /^codex: findings: 1 blocking, 0 should, 0 nit · not run this time; its findings from round \d stay open$/m);
  assert.equal(decision(push(b)), "deny");
  // codex unavailable: the same.
  commit(b, "x.txt", "unrelated\n");
  r = review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "boom", 1) });
  assert.match(r.out, /^codex: findings: 1 blocking, 0 should, 0 nit · unavailable \(.*\); its findings from round \d stay open$/m);
  assert.equal(decision(push(b)), "deny");
});

test("R2-B4 and R2-S2: a finding a later review passed is not outstanding; addressed is refused while HEAD has findings", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] a.txt:1 wrong value") });
  const yes = judge(b, "yes");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: yes });
  assert.equal(calls(yes), 1);
  commit(b, "z.txt", "unrelated\n");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.match(r.out, /^codex: pass$/m, "the earlier pass superseded the old findings");
  assert.equal(calls(no), 0);
  assert.match(review(b, ["addressed", "old issue"], { LEDGER_JUDGE_BIN: no }).out, /^refused no outstanding review findings/);
  commit(b, "y.txt", "unrelated\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] y.txt:1 new bug") });
  const a = review(b, ["addressed", "fixed old issue"], { LEDGER_JUDGE_BIN: yes });
  assert.equal(a.code, 1);
  assert.match(a.out, /^refused [0-9a-f]{8} has review findings of its own/);
  assert.equal(decision(push(b)), "deny");
});

test("R2-S1: pushes inside command substitutions count; cd and -C directories are followed", async () => {
  const { pushOperations } = await import("../lib/gate.mjs");
  const merge = ["create", "merge"];
  assert.equal(pushOperations('echo "$(git push origin HEAD)"', merge).length, 1, "a substitution inside double quotes runs");
  assert.equal(pushOperations("x=`git push origin HEAD`", merge).length, 1);
  assert.equal(pushOperations("cat <<EOF\n$(git push origin HEAD)\nEOF", merge).length, 1, "an unquoted here-document expands substitutions");
  assert.equal(pushOperations("cat <<'EOF'\n$(git push origin HEAD)\nEOF", merge).length, 0, "a quoted one does not");
  assert.equal(pushOperations("echo '$(git push origin HEAD)'", merge).length, 0);
  const [op] = pushOperations("cd /other && git -C nested push origin HEAD", merge);
  assert.deepEqual([op.cds, op.dirs, op.unsupported], [["/other"], ["nested"], null]);
  assert.ok(pushOperations("cd $REPO && git push", merge)[0].unsupported, "a computed directory is not resolved");
  // End to end: a cd into another repository checks that repository's HEAD.
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const other = join(b.sibling, "other repo");
  mkdirSync(other);
  const g = (...args) => assert.equal(spawnSync("git", args, { cwd: other, env: { ...b.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).status, 0);
  g("init", "-q");
  writeFileSync(join(other, "x.txt"), "x\n");
  g("add", "x.txt");
  g("commit", "-qm", "x");
  assert.equal(decision(push(b, `cd "${other}" && git push origin HEAD`)), "deny");
  assert.equal(push(b, `git -C "${other}" status && git push origin HEAD`).out, "", "git -C does not change the shell's folder");
});

test("R2-S3: a branch reviewed from its root commit keeps counting from the root", () => {
  const b = sandbox();
  git(b, "init", "-q", "-b", "work");
  commit(b, "a.txt", "one\n");
  b.writeConfig({ review: { mode: "gate" } });
  const bin = stub(b, "codex", "PASS");
  assert.match(review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin }).out, /\(root\.\.[0-9a-f]{8}\) .*round 1 of 3:/);
  commit(b, "b.txt", "two\n");
  assert.match(review(b, [], { LEDGER_REVIEW_BIN_CODEX: bin }).out, /\(root\.\.[0-9a-f]{8}\) .*round 2 of 3:/);
});

test("R2-S5: the judge passage is capped whole, marks the cut, and names the whole input's digest", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const long = "x".repeat(PASSAGE_CAP_BYTES);
  const fixed = passageFor(long, `${"d".repeat(PASSAGE_CAP_BYTES)}\n+FIXED`);
  const broken = passageFor(long, `${"d".repeat(PASSAGE_CAP_BYTES)}\n+BROKEN`);
  assert.ok(Buffer.byteLength(fixed) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(fixed)} bytes`);
  assert.match(fixed, /\[cut: the passage was \d+ bytes, over the \d+-byte limit; left out: finding \d+ bytes, named diff \d+ bytes; sha256 of the whole: [0-9a-f]{64}\]$/);
  assert.notEqual(fixed, broken, "inputs that differ only past the cut are told apart");
  assert.equal(passageFor("short", "diff"), "Finding:\nshort\n\nChange (unified diff):\ndiff");
});

// Codex review round 3 of 0.3.0: one regression per finding fixed.

test("R3-B1: --base changes only the diff the labs read; it cannot drop a finding without the judge", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] b.txt:1 wrong value") });
  const no = judge(b, "no");
  let r = review(b, ["--base", "HEAD"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.match(r.out, /^ {2}judge no: \[blocking\] (?:fd-[a-z0-9]+: )?b\.txt:1 wrong value \(round 1\)$/m, "an empty diff is not a pass over an open finding");
  assert.equal(decision(push(b)), "deny");
  commit(b, "z.txt", "unrelated\n");
  r = review(b, ["--base", "HEAD~1"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.match(r.out, /round 2 of 3:/, "rounds count from the branch's base, not --base");
  assert.match(r.out, /^ {2}judge no: \[blocking\] (?:fd-[a-z0-9]+: )?b\.txt:1 wrong value \(round 1\)$/m, "a base moved past the finding's commit still reconciles it");
  assert.equal(decision(push(b)), "deny");
  const db = openDb(b);
  try {
    assert.equal(new Set(db.prepare("SELECT base_ref FROM cc_reviews WHERE lab = 'codex'").all().map((x) => x.base_ref)).size, 1, "every row records the branch's base");
  } finally {
    db.close();
  }
});

test("R3-B2: a later review of an ancestor does not clear a descendant's finding", () => {
  const b = repo();
  commit(b, "c.txt", "bug\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] c.txt:1 bug") });
  git(b, "checkout", "-q", "HEAD~1");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  git(b, "checkout", "-q", "feat");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: judge(b, "no") });
  assert.match(r.out, /^ {2}judge no: \[blocking\] (?:fd-[a-z0-9]+: )?c\.txt:1 bug \(round 1\)$/m);
  assert.equal(decision(push(b)), "deny");
});

test("R3-B3: command-local git config or environment that steers a push is not followed: gate denies it, advise says so", async () => {
  const { pushOperations } = await import("../lib/gate.mjs");
  for (const cmd of [
    "git -c push.default=matching push origin",
    "git -c remote.origin.push=other:main push origin",
    "git -c branch.feat.pushRemote=fork push",
    "git --config-env=push.default=PD push",
    "git --config-env push.default=PD push",
    "GIT_CONFIG_PARAMETERS=\"'push.default'='matching'\" git push origin",
    "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=matching; git push origin",
    "env GIT_DIR=/x git push",
  ]) {
    assert.ok(pushOperations(cmd)[0].unsupported, cmd);
  }
  assert.equal(pushOperations("git -c user.name=x push origin HEAD")[0].unsupported, null, "config that does not steer a push is fine");
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  let p = push(b, "git -c push.default=matching push origin");
  assert.equal(decision(p), "deny");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /cannot follow where this `git push` runs \(-c push\.default\)/);
  b.writeConfig({ review: { mode: "advise" } });
  p = push(b, "git -c push.default=matching push origin");
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /could not tell which commit this command publishes \(-c push\.default is not followed\)/);
});

/** A second repository in a folder whose name has hyphens, with one commit; returns its path. */
function hyphenRepo(b) {
  const dir = join(b.sibling, "story-charts-step1");
  mkdirSync(dir);
  const env = { ...b.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  writeFileSync(join(dir, "a.txt"), "one\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "a.txt"], ["commit", "-q", "-m", "one"]]) assert.equal(spawnSync("git", args, { cwd: dir, env }).status, 0);
  return dir;
}

test("0.3.11 hole one: under gate a push from a folder the gate cannot follow is denied, with the literal form as the way out", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  assert.equal(push(b).out, "", "HEAD is reviewed, so only the folder is in question");
  for (const [cmd, why] of [
    [`W=${b.work}; cd $W; git push origin feat; gh pr create --fill`, "cd $W"],
    [`W=${b.work}; cd "$W" && git push`, "cd $W"],
    ["cd $(git rev-parse --show-toplevel) && git push origin feat", "cd $(git rev-parse --show-toplevel)"],
    ["cd `pwd` && git push origin feat", "cd `pwd`"],
    ["cd ~/code/repo && git push origin feat", "cd ~/code/repo"],
    ["cd ../wor* && git push origin feat", "cd ../wor*"],
    ["cd ../wor[k] && git push origin feat", "cd ../wor[k]"],
    [`cd ${b.work.slice(0, -1)}[jk] && git push origin feat`, `cd ${b.work.slice(0, -1)}[jk]`],
    ["cd ../{work,sibling} && git push origin feat", "cd ../{work,sibling}"],
    ["git -C ../wor[k] push origin feat", "-C ../wor[k]"],
    ["cd - && git push origin feat", "cd -"],
    ["cd && git push origin feat", "cd (home)"],
    ["git -C $REPO push origin feat", "-C $REPO"],
    [`git --git-dir ${b.work}/.git push origin feat`, "--git-dir"],
    [`cd $W && gh pr create --fill`, "cd $W"],
  ]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    const reason = p.json.hookSpecificOutput.permissionDecisionReason;
    assert.ok(reason.includes(`(${why})`), `${cmd}: ${reason}`);
    assert.match(reason, /Re-issue it as its own command with a literal folder: `cd \/absolute\/path && git push <remote> <branch>`/, cmd);
  }
  // A literal cd to a folder that does not exist fails, and after `;` the push runs in the hook's folder.
  for (const cmd of ["cd /no/such-folder; git push origin feat", "cd nowhere-here; gh pr create --fill", `cd ${b.work} && cd missing-sub; git push`]) {
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /names no folder \(.*\), so this `(git push|gh pr create)` would run somewhere the gate did not check\. Re-issue it as its own command with a folder that exists: `cd \/absolute\/path && git push <remote> <branch>`/, cmd);
  }
  assert.equal(decision(hook(b, "pre-tool-use", { session_id: SID, cwd: b.sibling, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cd nowhere-here; git push origin feat" } })), "allow", "outside a repository git refuses the push itself");
  assert.ok(reviewBounces(b).length >= 18, "each deny left a reviewGate bounce row");
  assert.equal(push(b, `cd ${b.work} && git push origin feat`).out, "", "the literal form the reason names passes");
  assert.equal(reviewBounces(b).at(-1), "satisfied");
});

test("0.3.11 hole one: advise keeps the notice, off says nothing, and a locked store turns the deny into an allow", () => {
  const b = repo({ mode: "advise" });
  let p = push(b, "cd $W && git push origin feat");
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /could not tell which commit this command publishes \(cd \$W is not followed\); allowed without a review check/);
  b.writeConfig({ review: { mode: "off" } });
  assert.equal(push(b, "cd $W && git push origin feat").out, "");
  b.writeConfig({ review: { mode: "advise" } });
  assert.equal(decision(push(b, "cd /no/such-folder; git push origin feat")), "allow", "advise never denies");
  b.writeConfig({ review: { mode: "gate" } });
  const db = openDb(b);
  db.exec("BEGIN IMMEDIATE");
  p = push(b, "cd $W && git push origin feat");
  db.exec("ROLLBACK");
  db.close();
  assert.equal(decision(p), "allow", "a deny is only given while the store can record it");
});

test("0.3.11: a literal absolute cd with hyphens resolves: reviewed HEAD allows, unreviewed denies for the review, waived allows", async () => {
  const { pushOperations } = await import("../lib/gate.mjs");
  const [op] = pushOperations("cd /tmp/x/agent-scratch/kitchen/story-charts-step1-plumbing && git push -u origin feat-a-b");
  assert.deepEqual([op.cds, op.unsupported, op.after], [["/tmp/x/agent-scratch/kitchen/story-charts-step1-plumbing"], null, null]);
  assert.equal(pushOperations("git -C /a/story-charts-step1 push")[0].unsupported, null);
  const b = repo();
  const dir = hyphenRepo(b);
  const cmd = `cd ${dir} && git push origin HEAD`;
  let p = push(b, cmd);
  assert.equal(decision(p), "deny", "unreviewed HEAD");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /no cross-lab review for/);
  assert.doesNotMatch(p.json.hookSpecificOutput.permissionDecisionReason, /cannot follow/);
  const reviewed = cli(b, ["review"], { cwd: dir, env: { LEDGER_SESSION_ID: SID, LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") } });
  assert.match(reviewed.out, /^codex: pass$/m, reviewed.out + reviewed.err);
  assert.equal(push(b, cmd).out, "", "reviewed HEAD");
  assert.equal(push(b, `git -C ${dir} push origin HEAD`).out, "");
  const env = { ...b.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  assert.equal(spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "two"], { cwd: dir, env }).status, 0);
  assert.equal(decision(push(b, cmd)), "deny", "a new HEAD has no review");
  assert.match(typed(b, "review waive prototype, Jo said push it", { cwd: dir }).message, /waived the review gate for/);
  assert.equal(push(b, cmd).out, "", "waived HEAD");
});

test("0.3.11 hole two: under gate a push chained after a HEAD-moving command is denied, even on a reviewed HEAD", async () => {
  const { pushOperations } = await import("../lib/gate.mjs");
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  for (const [cmd, mover] of [
    [`cd ${b.work} && git rebase origin/main && git push origin feat`, "git rebase"],
    ['git add -A && git commit -m "fix" && git push origin feat', "git commit"],
    ["git commit -am fix; git push", "git commit"],
    [`git -C ${b.work} commit -am fix && git -C ${b.work} push origin feat`, "git commit"],
    ["git merge main && git push origin feat", "git merge"],
    ["git cherry-pick abc123 && git push origin feat", "git cherry-pick"],
    ["git revert HEAD --no-edit && git push origin feat", "git revert"],
    ["git reset --hard origin/feat && git push origin feat", "git reset"],
    ["git pull --rebase && git push origin feat", "git pull"],
    ["git checkout other && git push origin HEAD", "git checkout"],
    ["git switch other && git push origin HEAD", "git switch"],
    ["git am fix.patch && git push origin feat", "git am"],
    ["(git commit -m x) && git push origin feat", "git commit"],
    ["gh pr checkout 5 && git push", "gh pr checkout"],
    ["git stash branch recovered stash@{0} && git push origin HEAD", "git stash branch"],
    ["git stash -q branch recovered && git push origin HEAD", "git stash branch"],
    ["git fetch -u origin main:feat && git push origin feat", "git fetch"],
    ['git ci -m "an alias for commit" && git push origin feat', "git ci"],
    ["git subtree pull --prefix lib other main && git push origin feat", "git subtree"],
    ["git update-ref HEAD abc123 && git push origin feat", "git update-ref"],
    ["git branch -f release abc123 && git push origin release", "git branch"],
    ["git branch release abc123 && git push origin release", "git branch"],
    ["git tag -f v1 abc123 && git push origin v1", "git tag"],
    ["git fetch origin source:release && git push origin release", "git fetch"],
    ["git fetch origin && git push origin origin/main:release", "git fetch"],
    ["git config remote.origin.push other:main && git push origin", "git config"],
    ["git submodule update --remote sub && git -C sub push origin HEAD:release", "git submodule"],
    ["git worktree add -B release /tmp/release-worktree abc123 && git push origin release", "git worktree"],
    ["git remote update && git push origin origin/main:release", "git remote"],
    ["git remote set-url origin git@example.com:x/y.git && git push origin feat", "git remote"],
    ["git notes add -m reviewed HEAD && git push origin refs/notes/commits", "git notes"],
    ["git tag -l -d v1 && git push origin feat", "git tag"],
    ["git gc --prune=now && git push origin feat", "git gc"],
    ["git stash push && git push origin refs/stash:refs/heads/recovery", "git stash"],
    ["git stash && git push origin refs/stash:refs/heads/recovery", "git stash"],
    ["git add -A && git stash && git stash pop && git push origin feat", "git stash"],
  ]) {
    assert.equal(pushOperations(cmd)[0].after, mover, cmd);
    const p = push(b, cmd);
    assert.equal(decision(p), "deny", cmd);
    const reason = p.json.hookSpecificOutput.permissionDecisionReason;
    assert.ok(reason.includes(`\`${mover}\` runs before this \`git push\` on the same command line and may change the commit it publishes`), `${cmd}: ${reason}`);
    assert.match(reason, /review the commit to be pushed \(`.*review`\), then run `git push` as its own command/, cmd);
  }
  let p = push(b, 'git commit -m "x" && gh pr create --fill');
  assert.equal(decision(p), "deny", "gh pr create pushes the current branch");
  assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /`git commit` runs before this `gh pr create`/);
  // What stays allowed: the push on its own, a push before the mover, commands that do not move HEAD.
  for (const cmd of ["git push origin feat", "git push origin feat && git checkout main", "git status && git diff --stat && git log -1 --oneline && git push origin feat", "git branch --show-current && git tag -l && git config --get user.name && git submodule status && git push origin feat", "git branch --list 'release*' && git tag --list 'v*' && git push origin HEAD", "git branch -a --contains HEAD && git tag -l 'v*' --points-at HEAD && git push origin HEAD", "git remote -v && git remote show origin && git worktree list && git notes list && git reflog && git push origin feat", "git add -A && git stash list && git stash show -p && git push origin feat", "git --version && git branch -vv && git remote -v && git push origin feat", 'echo "git commit" && git push origin feat', "git push -u origin feat && gh pr create --fill"]) {
    assert.equal(pushOperations(cmd)[0].after, null, cmd);
    assert.equal(push(b, cmd).out, "", cmd);
  }
  // gh pr merge that names its pull request merges the remote's commit, not HEAD: a mover before it does not refuse it.
  const head = git(b, "rev-parse", "HEAD");
  assert.equal(push(b, `git checkout main && gh pr merge 5 --rebase --match-head-commit ${head}`).out, "");
  assert.equal(push(b, `gh pr checkout 5 && gh pr merge --merge --match-head-commit ${head}`).out, "", "a full sha binds the merge");
  // With no selector gh merges the pull request of the branch checked out when it runs.
  for (const cmd of ["gh pr checkout 5 && gh pr merge --merge", "git switch other && gh pr merge --squash --delete-branch", "gh pr checkout 5 && gh pr merge --merge --match-head-commit abc123"]) {
    p = push(b, cmd, ghStub(b, head));
    assert.equal(decision(p), "deny", cmd);
    assert.match(p.json.hookSpecificOutput.permissionDecisionReason, /` runs before this `gh pr merge` on the same command line and may change the commit it publishes/, cmd);
  }
  // advise: the push is checked against HEAD as it is, and a notice says what that misses.
  b.writeConfig({ review: { mode: "advise" } });
  p = push(b, "git commit -am fix && git push origin feat");
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /^ledger: review gate \(advise\): `git commit` runs before this `git push`/m);
});

/** True while `pid` exists; null when this process may not ask (EPERM), so the caller can skip. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM" ? null : false;
  }
}

test("R3-B4 and R4-S1: a remote that hangs is cut off with its helpers, and the push is allowed with a notice, not denied", async (t) => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const pids = join(b.root, "ext.pids");
  git(b, "config", "protocol.ext.allow", "always");
  // `git remote-ext` runs `sh`, which records its pid and its parent's (remote-ext), then becomes `sleep 30`.
  git(b, "remote", "add", "origin", `ext::sh -c echo% $$% $PPID% >% ${pids};% exec% sleep% 30`);
  const started = Date.now();
  const p = push(b, "gh pr create --head feat --title t");
  assert.ok(Date.now() - started < 9000, `${Date.now() - started} ms`);
  assert.equal(decision(p), "allow");
  assert.match(p.json.systemMessage, /git ls-remote origin timed out after 5s; a local remote-tracking ref may be stale/);
  const [sleeper, helper] = readFileSync(pids, "utf8").trim().split(/\s+/).map(Number);
  assert.ok(sleeper > 1 && helper > 1, `pids ${sleeper} ${helper}`);
  let left = [sleeper, helper].map(alive);
  for (let i = 0; i < 40 && left.some(Boolean); i++) {
    await new Promise((r) => setTimeout(r, 50));
    left = [sleeper, helper].map(alive);
  }
  if (left.includes(null)) return t.skip("this sandbox does not let the test signal those pids");
  assert.deepEqual(left, [false, false], "sleep and git remote-ext were killed with git");
});

test("R4-B1: the remote lookup runs no askpass program and no credential helper", async () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS") });
  const marker = join(b.root, "prompted");
  const prompt = join(b.root, "askpass");
  writeFileSync(prompt, `#!/bin/sh\necho "$0 $*" >> "${marker}"\necho secret\n`);
  chmodSync(prompt, 0o755);
  // A server in its own process (the hook runs synchronously) that answers every request with a Basic-auth challenge.
  const server = spawn(process.execPath, ["-e", "const s=require('http').createServer((q,r)=>{r.writeHead(401,{'WWW-Authenticate':'Basic realm=\"x\"'});r.end();});s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const port = await new Promise((resolve, reject) => {
      server.stdout.once("data", (d) => resolve(String(d).trim()));
      server.once("error", reject);
    });
    git(b, "remote", "add", "origin", `http://127.0.0.1:${port}/repo.git`);
    git(b, "config", "core.askPass", prompt);
    git(b, "config", "credential.helper", `!${prompt}`);
    const p = push(b, "gh pr create --head feat --title t", { GIT_ASKPASS: prompt, SSH_ASKPASS: prompt, SSH_ASKPASS_REQUIRE: "force", DISPLAY: ":0" });
    assert.equal(decision(p), "allow");
    assert.match(p.json.systemMessage, /git ls-remote origin could not read it \(exit \d+\)/);
    assert.equal(readFileSafe(marker), "", "no askpass program or credential helper ran");
  } finally {
    server.kill("SIGKILL");
  }
});

function readFileSafe(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

test("R4-B1: the quiet environment drops every prompt and keeps the repository's ssh command", async () => {
  const { quietRemoteEnv } = await import("../lib/review.mjs");
  const b = repo();
  const env = quietRemoteEnv(b.work, { PATH: process.env.PATH, GIT_ASKPASS: "/x", SSH_ASKPASS: "/y", GIT_SSH_COMMAND: "ssh -i key" });
  assert.deepEqual([env.GIT_ASKPASS, env.GIT_TERMINAL_PROMPT, env.SSH_ASKPASS, env.SSH_ASKPASS_REQUIRE, env.GIT_SSH_COMMAND], ["", "0", undefined, "never", "ssh -o BatchMode=yes -i key"]);
  git(b, "config", "core.sshCommand", "ssh -F cfg");
  assert.equal(quietRemoteEnv(b.work, { PATH: process.env.PATH }).GIT_SSH_COMMAND, "ssh -o BatchMode=yes -F cfg");
});

test("R5-S1: BatchMode=yes goes right after the ssh executable, so a BatchMode=no in the command does not win", async (t) => {
  const { quietRemoteEnv } = await import("../lib/review.mjs");
  const b = repo();
  git(b, "config", "core.sshCommand", "ssh -o BatchMode=no");
  const cmd = quietRemoteEnv(b.work, { PATH: process.env.PATH }).GIT_SSH_COMMAND;
  assert.equal(cmd, "ssh -o BatchMode=yes -o BatchMode=no");
  for (const [given, built] of [
    ["'/opt/my ssh' -o BatchMode=no", "'/opt/my ssh' -o BatchMode=yes -o BatchMode=no"],
    ['"/opt/my ssh" -p 22', '"/opt/my ssh" -o BatchMode=yes -p 22'],
    ["/opt/my\\ ssh", "/opt/my\\ ssh -o BatchMode=yes"],
    ["ssh-wrapper --flag", "ssh-wrapper -o BatchMode=yes --flag"],
  ]) {
    assert.equal(quietRemoteEnv(b.work, { PATH: process.env.PATH, GIT_SSH_COMMAND: given }).GIT_SSH_COMMAND, built, given);
  }
  // ssh itself: `-G` prints the options it would use, without connecting.
  const r = spawnSync("sh", ["-c", `${cmd} -G example.invalid`], { encoding: "utf8" });
  if (r.error || r.status !== 0) return t.skip(`ssh -G is not available here (${r.error?.message ?? `exit ${r.status}`})`);
  assert.match(r.stdout, /^batchmode yes$/m);
});

test("R3-S1: a cd inside a subshell or command substitution does not move a later push", async () => {
  const { pushOperations } = await import("../lib/gate.mjs");
  for (const cmd of ['echo "$(cd /tmp)"; git push origin HEAD', "(cd /tmp); git push origin HEAD", "(cd /tmp && true) && git push origin HEAD", "x=`cd /tmp`; git push origin HEAD", "(cd $X); git push origin HEAD"]) {
    const [op] = pushOperations(cmd);
    assert.deepEqual([op.cds, op.unsupported], [[], null], cmd);
  }
  assert.deepEqual(pushOperations("(cd /tmp && git push origin HEAD)")[0].cds, ["/tmp"], "inside the subshell the cd holds");
  assert.deepEqual(pushOperations("cd /a; (cd b; git push); git push")[0].cds, ["/a", "b"]);
  assert.deepEqual(pushOperations("cd /a; (cd b; git push); git push")[1].cds, ["/a"]);
});

/** A judge stub that answers yes only when its prompt holds `needle`; saves the prompt to `<path>.prompt`. */
function needleJudge(b, name, needle) {
  const path = join(b.root, `judge-needle-${name}`);
  writeFileSync(path, `#!/bin/sh\ncat > "${path}.prompt"\nif grep -qF -e '${needle}' "${path}.prompt"; then echo yes; else echo no; fi\n`);
  chmodSync(path, 0o755);
  return path;
}
const FIX = "+const x = FIXED_VALUE;";

test("0.4.6 (a): a finding judged no keeps the round that raised it; a later round judges every change since, the named file first", () => {
  const b = repo();
  const raised = commit(b, "card.tsx", "const x = broken;\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] card.tsx:1 x is broken") });
  const fixed = commit(b, "card.tsx", "const x = FIXED_VALUE;\n");
  let r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: judge(b, "no") });
  assert.match(r.out, /^ {2}judge no: \[blocking\] (?:fd-[a-z0-9]+: )?card\.tsx:1 x is broken \(round 1\)$/m);
  commit(b, "other.ts", "export const unrelated = 1;\n");
  const cond = needleJudge(b, "a", FIX);
  r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?card\.tsx:1 x is broken \(round 2\)$/m, r.out);
  assert.match(r.out, /^codex: pass$/m);
  const passage = readFileSync(`${cond}.prompt`, "utf8");
  const hunk = passage.indexOf(FIX);
  assert.ok(hunk > 0, passage);
  assert.ok(passage.indexOf("other.ts") > hunk, "no other.ts diff precedes the card.tsx hunk");
  assert.match(passage, /\nOther files changed since the finding was raised \(unified diff\):\nFile: other\.ts\n/);
  assert.equal(push(b).out, "");
  const db = openDb(b);
  try {
    const row = db.prepare("SELECT findings_json FROM cc_reviews WHERE head_sha = ?").get(fixed);
    assert.equal(JSON.parse(row.findings_json)[0].since, raised, "the judged-no finding keeps the head that raised it");
  } finally {
    db.close();
  }
});

test("0.4.6 (b): a fix in a sibling file the finding does not name is in the passage", () => {
  const b = repo();
  commit(b, "card.tsx", "const x = helper();\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] card.tsx:1 helper can return null") });
  commit(b, "helper.ts", "export const helper = () => NEVER_NULL;\n");
  const cond = needleJudge(b, "b", "+export const helper = () => NEVER_NULL;");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[should\] (?:fd-[a-z0-9]+: )?card\.tsx:1 helper can return null \(round 1\)$/m, r.out);
  const passage = readFileSync(`${cond}.prompt`, "utf8");
  assert.match(passage, /Change \(unified diff\):\n\(no change to the files the finding names\)\n/);
  assert.match(passage, /File: helper\.ts\n/);
});

test("0.4.6 (c): a finding about the pattern-check receipt is judged with the receipt as it is now; no change at all is said plainly", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] fault-tolerance: the timeout row has no recovery step") });
  mkdirSync(join(b.work, ".pattern-check"));
  writeFileSync(join(b.work, ".pattern-check", "r.md"), "| timeout | RECOVERY_STEP_KILL_GROUP |\n");
  const cond = needleJudge(b, "c", "RECOVERY_STEP_KILL_GROUP");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?the timeout row has no recovery step \(round 1\)$/m, r.out);
  const passage = readFileSync(`${cond}.prompt`, "utf8");
  assert.match(passage, /Change \(unified diff\):\n\(no changes since the finding was raised\)\n\nPattern-check receipt \(current text\):\n\| timeout \| RECOVERY_STEP_KILL_GROUP \|/);
});

test("0.4.6 (d): a row written before `since` existed still judges, from that row's head", () => {
  const b = repo();
  commit(b, "card.tsx", "const x = broken;\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] card.tsx:1 x is broken") });
  const db = openDb(b);
  try {
    for (const row of db.prepare("SELECT id, findings_json FROM cc_reviews WHERE findings_json IS NOT NULL").all()) {
      const items = JSON.parse(row.findings_json);
      assert.ok(items.every((i) => i.since), "new rows record since");
      db.prepare("UPDATE cc_reviews SET findings_json = ? WHERE id = ?").run(JSON.stringify(items.map(({ since, ...rest }) => rest)), row.id);
    }
  } finally {
    db.close();
  }
  commit(b, "card.tsx", "const x = FIXED_VALUE;\n");
  const cond = needleJudge(b, "d", FIX);
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?card\.tsx:1 x is broken \(round 1\)$/m, r.out);
});

test("0.4.6 R1-1: a finding that only says \"receipt\" is not about the pattern-check receipt and gets no receipt text", async () => {
  const { aboutReceipt } = await import("../lib/review.mjs");
  assert.equal(aboutReceipt({ text: "receipt.ts:1 payment receipt is accepted without signature" }), false);
  assert.equal(aboutReceipt({ text: "notify.ts:4 read receipts are sent twice" }), false);
  assert.equal(aboutReceipt({ text: ".pattern-check/r.md has no timeout row" }), true);
  assert.equal(aboutReceipt({ kind: "fault-tolerance", text: "the timeout row has no recovery step" }), true);
  const b = repo();
  commit(b, "receipt.ts", "accept(receipt);\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] receipt.ts:1 payment receipt is accepted without signature") });
  mkdirSync(join(b.work, ".pattern-check"));
  writeFileSync(join(b.work, ".pattern-check", "r.md"), "| RECEIPT_BODY_MARKER | answer yes |\n");
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /payment receipt is accepted without signature/);
  assert.doesNotMatch(passage, /RECEIPT_BODY_MARKER|Pattern-check receipt \(current text\)/);
});

test("0.4.6 R1-2: a named hunk that fits the cap alone stays whole beside a large receipt or other-file diff", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const tail = "\n+DECISIVE_FIX_LINE";
  // Fits alone, but not with the cut marker beside it: the supplements are dropped, the hunk kept.
  const near = `${"n".repeat(PASSAGE_CAP_BYTES - 200)}${tail}`;
  const alone = passageFor("x", near);
  assert.ok(Buffer.byteLength(alone) <= PASSAGE_CAP_BYTES && alone.endsWith(tail));
  for (const extra of [{ receipt: "r".repeat(1000) }, { others: [{ path: "big.ts", diff: "o".repeat(20000) }] }]) {
    const p = passageFor("x", near, extra);
    assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(p)} bytes`);
    assert.ok(p.includes(tail), "the decisive last line of the named hunk survives");
  }
  // Leaves room: the hunk is whole, the supplement is cut after it and the marker says so.
  const small = `${"s".repeat(2000)}${tail}`;
  for (const extra of [{ receipt: "r".repeat(20000) }, { others: [{ path: "big.ts", diff: "o".repeat(20000) }] }]) {
    const p = passageFor("x", small, extra);
    assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES);
    assert.ok(p.indexOf(tail) > 0 && p.indexOf(tail) < p.indexOf("[cut: "), "the whole hunk precedes the cut marker");
  }
});

test("0.4.6 R1-3: a finding carried through skipped and unavailable rounds keeps the commit that raised it", () => {
  const b = repo({ labs: ["codex", "claude"], maxRounds: 9 });
  const raised = commit(b, "card.tsx", "const x = broken;\n");
  review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] card.tsx:1 x is broken") });
  // The fix lands on the commit where codex is skipped, so only a window from `raised` shows it.
  commit(b, "card.tsx", "const x = FIXED_VALUE;\n");
  let r = review(b, ["--labs", "claude"], { LEDGER_REVIEW_BIN_CLAUDE: stub(b, "claude", "PASS") });
  assert.match(r.out, /^codex: findings: .* · not run this time/m, r.out);
  commit(b, "c.txt", "later\n");
  r = review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "boom", 1) });
  assert.match(r.out, /^codex: findings: .* · unavailable/m, r.out);
  const db = openDb(b);
  try {
    const carried = db.prepare("SELECT findings_json FROM cc_reviews WHERE lab = 'codex' ORDER BY id").all().map((row) => JSON.parse(row.findings_json)[0].since);
    assert.deepEqual(carried, [raised, raised, raised], "every carried row keeps the commit that raised the finding");
  } finally {
    db.close();
  }
  commit(b, "other.ts", "export const unrelated = 1;\n");
  const cond = needleJudge(b, "carry", FIX);
  r = review(b, ["--labs", "codex"], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[blocking\] (?:fd-[a-z0-9]+: )?card\.tsx:1 x is broken/m, r.out);
  assert.ok(readFileSync(`${cond}.prompt`, "utf8").includes(FIX));
});

// The judge's passage holds the named files at HEAD and the tests, and a finding whose identifier
// is gone from the tree is resolved without the judge.

/** Commit `text` at `name`, creating its folders. */
function commitAt(b, name, text) {
  mkdirSync(join(b.work, name, ".."), { recursive: true });
  return commit(b, name, text);
}

const EVIDENCE = "`committedSince` named in the finding no longer occurs anywhere at HEAD (was in lib/card.ts at ";

test("absent: an identifier gone from the tree is evidence at the top of the passage, and the judge decides", () => {
  const b = repo();
  commitAt(b, "lib/card.ts", "export function committedSince() {\n  return stale;\n}\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] lib/card.ts:1 `committedSince` returns stale state") });
  commitAt(b, "lib/card.ts", "export function fresh() {\n  return now();\n}\n");
  const cond = needleJudge(b, "evidence", EVIDENCE);
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[should\] (?:fd-[a-z0-9]+: )?lib\/card\.ts:1 `committedSince` returns stale state \(round 1\)$/m, r.out);
  const passage = readFileSync(`${cond}.prompt`, "utf8");
  const at = passage.indexOf("Evidence from the tree:\n" + EVIDENCE);
  assert.ok(at > 0 && at < passage.indexOf("The files the finding names"), "the evidence comes right after the finding");
  assert.equal(push(b).out, "");
});

test("absent: a rename that keeps the bug is not resolved by the absence; a judge no still prints", () => {
  const b = repo();
  commitAt(b, "lib/card.ts", "export function committedSince() {\n  return stale;\n}\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] lib/card.ts:1 `committedSince` returns stale state") });
  commitAt(b, "lib/card.ts", "export function fresh() {\n  return stale;\n}\n");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, "the judge is asked");
  assert.match(readFileSync(`${no}.prompt`, "utf8"), /Evidence from the tree:\n`committedSince` named in the finding/);
  assert.match(r.out, /\[should\] (?:fd-[a-z0-9]+: )?lib\/card\.ts:1 `committedSince` returns stale state \(from round 1; the judge says it is not resolved\)/, r.out);
  assert.equal(decision(push(b)), "deny");
});

test("absent: no evidence line when one named path exists and another resolves to nothing", () => {
  const b = repo();
  commitAt(b, "lib/card.ts", "export function committedSince() {}\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] lib/card.ts:1 and lib/missing.ts:2 `committedSince` is stale") });
  commitAt(b, "lib/card.ts", "export function fresh() {}\n");
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.doesNotMatch(readFileSync(`${no}.prompt`, "utf8"), /Evidence from the tree/);
});

test("absent: an identifier that was never there (a finding about something missing) still goes to the judge, and a no still prints", () => {
  const b = repo();
  commitAt(b, "auth.ts", "login(user);\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] auth.ts:1 `validateToken` is never called before login") });
  commitAt(b, "auth.ts", "login(user); // unchanged behaviour\n");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1);
  assert.match(r.out, /\[blocking\] (?:fd-[a-z0-9]+: )?auth\.ts:1 `validateToken` is never called before login \(from round 1; the judge says it is not resolved\)/, r.out);
  assert.equal(decision(push(b)), "deny");
});

test("absent: a named path that resolves to no file gets no evidence line, even when the identifier left another file", () => {
  const b = repo();
  commitAt(b, "util.ts", "export const staleFn = () => 1;\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] wrong/path.ts:3 `staleFn` leaks a handle") });
  commitAt(b, "util.ts", "export const other = () => 1;\n");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, "the judge decides");
  assert.match(r.out, /^ {2}judge no: \[should\] (?:fd-[a-z0-9]+: )?wrong\/path\.ts:3 `staleFn` leaks a handle \(round 1\)$/m, r.out);
  assert.doesNotMatch(readFileSync(`${no}.prompt`, "utf8"), /Evidence from the tree/);
});

test("passage: a fix that lives in a test file is in the passage, with the named file as it is at HEAD", () => {
  const b = repo();
  commitAt(b, "src/parse.ts", "export const parse = (s) => s.trim();\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] src/parse.ts:1 `parse` has no test for empty input") });
  commitAt(b, "test/parse.test.mjs", "import { parse } from '../src/parse.ts';\ntest('EMPTY_INPUT_CASE', () => parse(''));\n");
  commitAt(b, "notes.md", "unrelated\n");
  const cond = needleJudge(b, "tests", "EMPTY_INPUT_CASE");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: \[should\] (?:fd-[a-z0-9]+: )?src\/parse\.ts:1 `parse` has no test for empty input \(round 1\)$/m, r.out);
  const passage = readFileSync(`${cond}.prompt`, "utf8");
  assert.match(passage, /The files the finding names, as they are at HEAD [^\n]*:\nFile: src\/parse\.ts \(lines 1-1 at HEAD\)\n {3}1\| export const parse = \(s\) => s\.trim\(\);/);
  assert.match(passage, /Test files changed since the finding was raised that refer to it \(unified diff\):\nFile: test\/parse\.test\.mjs\n/);
  const others = passage.indexOf("Other files changed since");
  assert.ok(others > passage.indexOf("EMPTY_INPUT_CASE"), "the test comes before the other files");
  assert.ok(passage.indexOf("File: notes.md") > others, "an unrelated file is under the other files");
});

test("passage over the cap: the cited line survives at the end of a long run of identifier mentions, and the cut is named", async () => {
  const { PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const b = repo();
  const line = (i) => (i === 190 ? "  CITED_LINE_MARKER(symbolX);" : `  symbolX(${"p".repeat(200)}, ${i});`);
  commitAt(b, "big.ts", `${Array.from({ length: 200 }, (_, k) => line(k + 1)).join("\n")}\n`);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] big.ts:190 `symbolX` is called with the wrong arity") });
  commitAt(b, "big.ts", `${Array.from({ length: 200 }, (_, k) => line(k + 1).replace("p", "q")).join("\n")}\n`);
  for (let k = 0; k < 4; k++) commitAt(b, `other${k}.txt`, `${"o".repeat(6000)}\n`);
  const cond = needleJudge(b, "cap", "CITED_LINE_MARKER");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: cond });
  assert.match(r.out, /^ {2}judge yes: /m, r.out);
  const passage = readFileSync(`${cond}.prompt`, "utf8").replace(/\n\nQuestion: [\s\S]*$/, "");
  assert.ok(Buffer.byteLength(passage) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(passage)} bytes`);
  assert.match(passage, / 190\|   CITED_LINE_MARKER\(symbolX\);/);
  assert.match(passage, /\[cut: the passage was \d+ bytes, over the \d+-byte limit; left out: [^\]]*other files \d+ bytes[^\]]*; sha256 of the whole: [0-9a-f]{64}\]$/);
});

test("passageFor: a byte-heavy cited region keeps its cited lines before smaller lower-ranked regions", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const current = [
    { path: "a.ts", from: 1, to: 80, rank: 0, text: Array.from({ length: 80 }, () => "x".repeat(230)).join("\n"), core: { from: 13, to: 19, text: "  16| CORE_CITED_LINE" } },
    ...Array.from({ length: 5 }, (_, k) => ({ path: "a.ts", from: 100 + k * 40, to: 110 + k * 40, rank: 1, text: `small ${k}` })),
  ];
  const p = passageFor("a.ts:16 bug", "", { current });
  assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES);
  assert.match(p, /File: a\.ts \(lines 13-19 at HEAD\)\n {2}16\| CORE_CITED_LINE/);
  assert.ok(p.indexOf("CORE_CITED_LINE") < p.indexOf("small 0"), "shown in file order");
});

test("passageFor: two inputs that differ only in an other file past the cut are cached apart", async () => {
  const { passageFor } = await import("../lib/ledger-judge.mjs");
  const others = (last) => [...Array.from({ length: 30 }, (_, k) => ({ path: `f${k}.ts`, diff: `@@ -1 +1 @@\n+${"o".repeat(1000)}` })), { path: "z.ts", diff: `@@ -1 +1 @@\n+${"o".repeat(1000)}${last}` }];
  const one = passageFor("x", "d", { others: others("ONE") });
  const two = passageFor("x", "d", { others: others("TWO") });
  assert.doesNotMatch(one, /ONE/, "z.ts is past the cut");
  assert.notEqual(one, two);
});

test("namedSymbols: backticked identifiers, dotted ones by their last segment, files left out", async () => {
  const { namedSymbols } = await import("../lib/review.mjs");
  const isPath = (s) => s === "lib/review.mjs" || s === "review.mjs";
  assert.deepEqual(namedSymbols("In lib/review.mjs, `worker.committedSince` keeps `foo()`; see `review.mjs`, `a.txt:1`, `x`, and plain words", isPath), ["committedSince", "foo"]);
  assert.deepEqual(namedSymbols("no backticks here: committedSince"), []);
});

test("passageFor: a near-cap primary with different omitted supplements still differs, through the digest", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const near = `${"n".repeat(PASSAGE_CAP_BYTES - 200)}\n+DECISIVE`;
  for (const [a, b] of [
    [{ receipt: "r".repeat(3000) + "A" }, { receipt: "r".repeat(3000) + "B" }],
    [{ others: [{ path: "o.ts", diff: "o".repeat(3000) + "A" }] }, { others: [{ path: "o.ts", diff: "o".repeat(3000) + "B" }] }],
  ]) {
    const one = passageFor("x", near, a);
    const two = passageFor("x", near, b);
    assert.ok(Buffer.byteLength(one) <= PASSAGE_CAP_BYTES);
    assert.match(one, /sha256 of the whole: [0-9a-f]{64}\]$/);
    assert.notEqual(one, two);
  }
});

test("passageFor: changes outside an identifier's excerpt window are never collapsed together", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const hunk = (fix) => `@@ -1,200 +1,200 @@\n+symbolX();\n${Array.from({ length: 200 }, (_, k) => `+line ${k} ${"z".repeat(20)}`).join("\n")}\n+${fix}`;
  const under = [passageFor("x", hunk("FIX_A"), { focus: ["symbolX"] }), passageFor("x", hunk("FIX_B"), { focus: ["symbolX"] })];
  assert.ok(Buffer.byteLength(under[0]) <= PASSAGE_CAP_BYTES);
  assert.match(under[0], /FIX_A/, "under the cap nothing is excerpted");
  const pad = { others: [{ path: "big.ts", diff: `@@ -1 +1 @@\n+${"o".repeat(PASSAGE_CAP_BYTES)}` }] };
  const over = [passageFor("x", hunk("FIX_A"), { focus: ["symbolX"], ...pad }), passageFor("x", hunk("FIX_B"), { focus: ["symbolX"], ...pad })];
  assert.notEqual(over[0], over[1]);
  assert.match(over[0], /\[cut: .*named diff \d+ bytes.*sha256 of the whole/);
});

test("passageFor: a file entry with no hunk (a mode change) beside an edited file stays in the named diff", async () => {
  const { passageFor } = await import("../lib/ledger-judge.mjs");
  const diff = "diff --git a/s.sh b/s.sh\nold mode 100644\nnew mode 100755\ndiff --git a/x.ts b/x.ts\nindex 1..2 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const p = passageFor("s.sh is not executable", diff);
  assert.match(p, /new mode 100755/);
  assert.match(p, /\+\+\+ b\/x\.ts\n@@ -1 \+1 @@\n-a\n\+b/);
  const cut = passageFor("s.sh is not executable", diff, { others: [{ path: "big.ts", diff: `@@ -1 +1 @@\n+${"o".repeat(40000)}` }] });
  assert.match(cut, /new mode 100755/, "kept when the passage is cut too");
});

test("absent: an exact named path wins over a longer suffix match, and the other file's removal is no evidence", () => {
  const b = repo();
  commitAt(b, "src/auth.ts", "login(user);\n");
  commitAt(b, "packages/src/auth.ts", "validateToken(t);\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] src/auth.ts:1 `validateToken` is never called") });
  commitAt(b, "packages/src/auth.ts", "check(t);\n");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, "the missing call in src/auth.ts goes to the judge");
  assert.match(r.out, /the judge says it is not resolved/, r.out);
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /File: src\/auth\.ts \(lines 1-1 at HEAD\)/);
  assert.doesNotMatch(passage, /File: packages\/src\/auth\.ts \(lines/);
  assert.doesNotMatch(passage, /Evidence from the tree/);
});

test("passageFor: a second cited region whose core does not fit keeps its bare cited lines over smaller lower-ranked units", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const wide = (n) => Array.from({ length: n }, () => "é".repeat(115)).join("\n");
  const current = [
    { path: "a.ts", from: 1, to: 66, rank: 0, text: Array.from({ length: 66 }, () => "f".repeat(230)).join("\n") },
    { path: "a.ts", from: 50, to: 80, rank: 0, text: wide(31), core: { from: 62, to: 68, text: wide(7), bare: { from: 65, to: 65, text: "  65| SECOND_CITED_LINE" } } },
    ...Array.from({ length: 8 }, (_, k) => ({ path: "a.ts", from: 200 + k * 40, to: 205 + k * 40, rank: 1, text: `small ${k}` })),
  ];
  const p = passageFor("a.ts:16 and a.ts:65 bug", "", { current });
  assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES);
  assert.match(p, /\(lines 65-65 at HEAD\)\n {2}65\| SECOND_CITED_LINE/);
});

test("passageFor: a long path with almost no room left never pushes the passage over the cap", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const deep = `${"d/".repeat(1500)}f.ts`;
  for (const pad of [600, 560, 530, 300]) {
    const p = passageFor("x", `@@ -1 +1 @@\n+${"n".repeat(PASSAGE_CAP_BYTES - pad)}`, { others: [{ path: deep, diff: "@@ -1 +1 @@\n+y" }], tests: [{ path: `test/${deep}`, diff: "@@ -1 +1 @@\n+t" }] });
    assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES, `pad ${pad}: ${Buffer.byteLength(p)} bytes`);
    assert.match(p, /sha256 of the whole: [0-9a-f]{64}\]$/);
  }
});

test("passageFor: HEAD region lines are kept whole under the cap and clipped only when cut, with the clip counted", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const region = (tail) => [{ path: "a.ts", from: 1, to: 1, rank: 0, text: `   1| ${"w".repeat(400)}${tail}` }];
  const under = [passageFor("a.ts:1 bug", "", { current: region("DEFECT_A") }), passageFor("a.ts:1 bug", "", { current: region("DEFECT_B") })];
  assert.match(under[0], /DEFECT_A/, "a line past 240 bytes is whole under the cap");
  assert.notEqual(under[0], under[1]);
  const pad = { others: [{ path: "big.ts", diff: `@@ -1 +1 @@\n+${"o".repeat(PASSAGE_CAP_BYTES)}` }] };
  const over = [passageFor("a.ts:1 bug", "", { current: region("DEFECT_A"), ...pad }), passageFor("a.ts:1 bug", "", { current: region("DEFECT_B"), ...pad })];
  assert.doesNotMatch(over[0], /DEFECT_A/, "clipped once the passage is cut");
  assert.match(over[0], /left out: [^\]]*files at HEAD \d+ bytes/);
  assert.notEqual(over[0], over[1], "the digest covers the unclipped line");
});

test("passageFor: excerpting a cited region over 4 kB keeps the cited line even when the identifier sits far from it", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  const lines = Array.from({ length: 200 }, (_, k) => `${String(k + 1).padStart(4)}| ${k + 1 === 5 ? "symbolX();" : k + 1 === 190 ? "CITED_ONLY_HERE();" : `filler ${"f".repeat(30)}`}`);
  const show = (a, b) => lines.slice(a - 1, b).join("\n");
  const current = [{ path: "a.ts", from: 1, to: 200, rank: 0, text: show(1, 200), core: { from: 187, to: 193, text: show(187, 193), bare: { from: 190, to: 190, text: show(190, 190) } } }];
  for (const padBytes of [PASSAGE_CAP_BYTES, 4 * PASSAGE_CAP_BYTES]) {
    const p = passageFor("a.ts:190 `symbolX` misuse", "", { current, focus: ["symbolX"], others: [{ path: "big.ts", diff: `@@ -1 +1 @@\n+${"o".repeat(padBytes)}` }] });
    assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(p)} bytes`);
    assert.match(p, / 190\| CITED_ONLY_HERE\(\);/);
    assert.match(p, /\[cut: .*sha256 of the whole: [0-9a-f]{64}\]$/);
  }
});

test("passage: an unchanged exact named path contributes no diff and does not fall through to a changed suffix match", () => {
  const b = repo();
  commitAt(b, "src/auth.ts", "login(user);\n");
  commitAt(b, "packages/src/auth.ts", "first();\n");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] src/auth.ts:1 login skips the token check") });
  commitAt(b, "packages/src/auth.ts", "PACKAGES_ONLY_CHANGE();\n");
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /Change \(unified diff\):\n\(no change to the files the finding names\)\n/);
  assert.match(passage, /File: src\/auth\.ts \(lines 1-1 at HEAD\)/);
  assert.ok(passage.indexOf("PACKAGES_ONLY_CHANGE") > passage.indexOf("Other files changed since"), "the packages change is only under the other files");
});

for (const [keep, past, what] of [[15, false, "its end"], [5, true, "its start and end"]]) test(`regions: a cited range with ${what} past the end of the shrunken file still reaches the judge`, () => {
  {
    const b = repo();
    commitAt(b, "file.ts", `${Array.from({ length: 30 }, (_, k) => `line${k + 1}();`).join("\n")}\n`);
    review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] file.ts:10-20 the loop body is wrong") });
    commitAt(b, "file.ts", `${Array.from({ length: keep }, (_, k) => `line${k + 1}();`).join("\n")}\n`);
    const no = judge(b, "no");
    const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
    assert.equal(r.code, 0, r.out);
    assert.equal(calls(no), 1, `the judge is asked (file cut to ${keep} lines)`);
    assert.match(r.out, /\[should\] (?:fd-[a-z0-9]+: )?file\.ts:10-20 the loop body is wrong \(from round 1; the judge says it is not resolved\)/, r.out);
    const passage = readFileSync(`${no}.prompt`, "utf8");
    assert.match(passage, new RegExp(`File: file\\.ts \\(lines 1-${keep} at HEAD\\)\\n`), passage);
    assert.match(passage, new RegExp(`\\s${keep}\\| line${keep}\\(\\);`));
    if (past) assert.match(passage, /\(cited line 10 is past the end: the file has 5 lines at HEAD\)/);
    else assert.doesNotMatch(passage, /past the end/);
  }
});

test("moveLine: lines before, inside and after an inserted, a rewritten and a removed hunk", async () => {
  const { moveLine } = await import("../lib/review.mjs");
  const inserted = [{ oldStart: 100, oldCount: 0, newStart: 101, newCount: 20 }];
  assert.deepEqual(moveLine(inserted, 100), { from: 100, to: 100, how: null }, "the line the insertion follows stays");
  assert.deepEqual(moveLine(inserted, 101), { from: 121, to: 121, how: "moved" }, "the first line after it moves down");
  assert.deepEqual(moveLine(inserted, 1), { from: 1, to: 1, how: null });
  assert.deepEqual(moveLine([{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 3 }], 1), { from: 4, to: 4, how: "moved" }, "an insertion at the top");
  const rewritten = [{ oldStart: 10, oldCount: 3, newStart: 10, newCount: 5 }];
  assert.deepEqual(moveLine(rewritten, 9), { from: 9, to: 9, how: null });
  assert.deepEqual(moveLine(rewritten, 10), { from: 10, to: 14, how: "rewritten" });
  assert.deepEqual(moveLine(rewritten, 12), { from: 10, to: 14, how: "rewritten" });
  assert.deepEqual(moveLine(rewritten, 13), { from: 15, to: 15, how: "moved" });
  const removed = [{ oldStart: 6, oldCount: 25, newStart: 5, newCount: 0 }];
  assert.deepEqual(moveLine(removed, 5), { from: 5, to: 5, how: null });
  assert.deepEqual(moveLine(removed, 6), { from: 5, to: 5, how: "removed" });
  assert.deepEqual(moveLine(removed, 30), { from: 5, to: 5, how: "removed" });
  assert.deepEqual(moveLine(removed, 31), { from: 6, to: 6, how: "moved" });
  const both = [...inserted.map((h) => ({ ...h, oldStart: 5, newStart: 6 })), { oldStart: 50, oldCount: 2, newStart: 70, newCount: 1 }];
  assert.deepEqual(moveLine(both, 49), { from: 69, to: 69, how: "moved" });
  assert.deepEqual(moveLine(both, 51), { from: 70, to: 70, how: "rewritten" });
  assert.deepEqual(moveLine(both, 52), { from: 71, to: 71, how: "moved" });
  assert.deepEqual(moveLine([], 7), { from: 7, to: 7, how: null });
});

test("diffHunks: reads both sides of each hunk, with a missing count as 1, and nothing for an added file", async () => {
  const { diffHunks } = await import("../lib/review.mjs");
  const diff = "diff --git a/f.ts b/f.ts\nindex 1..2 100644\n--- a/f.ts\n+++ b/f.ts\n@@ -100,0 +101,20 @@ fn\n+x\n@@ -150 +170,2 @@\n-y\n+z\n+w\n";
  assert.deepEqual(diffHunks(diff), [
    { oldStart: 100, oldCount: 0, newStart: 101, newCount: 20 },
    { oldStart: 150, oldCount: 1, newStart: 170, newCount: 2 },
  ]);
  assert.deepEqual(diffHunks("diff --git a/n.ts b/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,3 @@\n+a\n+b\n+c\n"), []);
  assert.deepEqual(diffHunks(""), []);
});

test("regions: a cited line with 20 lines inserted above it is shown where the defect is now, with both line numbers", () => {
  const b = repo();
  const body = (inserted) => [...Array.from({ length: 300 }, (_, k) => (k + 1 === 254 ? "DEFECT_HERE();" : `line${k + 1}();`)).flatMap((l, k) => (inserted && k === 100 ? [...Array.from({ length: 20 }, (_, j) => `INSERTED_${j}();`), l] : [l]))].join("\n");
  commitAt(b, "file.ts", `${body(false)}\n`);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [blocking] file.ts:254 the call here is wrong") });
  commitAt(b, "file.ts", `${body(true)}\n`);
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, r.out);
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, / 274\| DEFECT_HERE\(\);/, passage);
  assert.match(passage, /\(cited at line 254 when the finding was raised; that code is now at line 274 at HEAD\)/);
  assert.doesNotMatch(passage, / 254\| line234\(\);/, "the code that now sits at line 254 is not shown as the cited line");
  assert.doesNotMatch(passage, /past the end/);
});

test("regions: a citation inside a rewritten hunk is shown as that hunk's new lines", () => {
  const b = repo();
  const old = Array.from({ length: 60 }, (_, k) => `line${k + 1}();`);
  commitAt(b, "file.ts", `${old.join("\n")}\n`);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] file.ts:30 the guard is inverted") });
  const now = [...Array.from({ length: 10 }, (_, j) => `TOP_${j}();`), ...old.slice(0, 27), ...Array.from({ length: 8 }, (_, j) => `NEW_${j}();`), ...old.slice(32)];
  commitAt(b, "file.ts", `${now.join("\n")}\n`);
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /\(cited at line 30 when the finding was raised; those lines were rewritten since, now lines 38-45 at HEAD\)/, passage);
  assert.match(passage, / {2}38\| NEW_0\(\);\n {2}39\| NEW_1\(\);/);
  assert.match(passage, / {2}45\| NEW_7\(\);/);
});

test("passageFor: two cited regions where the first alone would fill the budget both keep their cores", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  // 230-byte lines stay under the per-line clip, so only the budget decides what is cut.
  const line = (tag, k) => `${String(k).padStart(4)}| ${tag}_${String(k).padStart(2, "0")} ${"é".repeat(108)}`;
  const show = (tag, a, b) => Array.from({ length: b - a + 1 }, (_, i) => line(tag, a + i)).join("\n");
  const region = (path, tag) => ({ path, from: 1, to: 66, rank: 0, text: show(tag, 1, 66), core: { from: 28, to: 34, text: show(tag, 28, 34), bare: { from: 31, to: 31, text: show(tag, 31, 31) } } });
  const current = [region("a.ts", "AAA"), region("b.ts", "BBB"), ...Array.from({ length: 4 }, (_, k) => ({ path: "c.ts", from: 100 + k * 40, to: 110 + k * 40, rank: 1, text: `small ${k}` }))];
  const [whole, core] = [Buffer.byteLength(current[0].text), Buffer.byteLength(current[0].core.text)];
  assert.ok(whole < PASSAGE_CAP_BYTES && whole + core > PASSAGE_CAP_BYTES - 512, "the first region alone fits, but not beside the second core");
  const p = passageFor("a.ts:31 and b.ts:31 bug", "", { current });
  assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(p)} bytes`);
  for (const tag of ["AAA", "BBB"]) for (const k of [28, 31, 34]) assert.match(p, new RegExp(`${tag}_${k} `), `${tag} core line ${k}`);
  assert.ok(p.indexOf("AAA_31") < p.indexOf("BBB_31"), "shown in their original order");
  assert.match(p, /\[cut: .*files at HEAD \d+ bytes/);
});

test("passageFor: many cited regions whose cores together overrun the budget all keep their bare cited lines", async () => {
  const { passageFor, PASSAGE_CAP_BYTES } = await import("../lib/ledger-judge.mjs");
  // 230-byte lines stay under the per-line clip, so only the budget decides what is cut.
  const line = (tag, k) => `${String(k).padStart(4)}| ${tag}_${String(k).padStart(2, "0")} ${"é".repeat(108)}`;
  const show = (tag, a, b) => Array.from({ length: b - a + 1 }, (_, i) => line(tag, a + i)).join("\n");
  const tags = Array.from({ length: 16 }, (_, k) => `R${String.fromCharCode(65 + k)}`);
  const current = tags.map((tag) => ({ path: `${tag}.ts`, from: 16, to: 46, rank: 0, text: show(tag, 16, 46), core: { from: 28, to: 34, text: show(tag, 28, 34), bare: { from: 31, to: 31, text: show(tag, 31, 31) } } }));
  const cores = current.reduce((n, c) => n + Buffer.byteLength(c.core.text), 0);
  assert.ok(cores > PASSAGE_CAP_BYTES, "the cores together do not fit");
  const p = passageFor(tags.map((t) => `${t}.ts:31`).join(" ") + " bug", "", { current });
  assert.ok(Buffer.byteLength(p) <= PASSAGE_CAP_BYTES, `${Buffer.byteLength(p)} bytes`);
  for (const tag of tags) assert.match(p, new RegExp(`  31\\| ${tag}_31 `), `${tag} keeps its cited line`);
  assert.match(p, /RA_28 /, "room left after every cited line still grows the first regions to their cores");
});

test("regions: a citation inside a rewritten hunk longer than a region keeps the cited lines of every fragment under the cut", () => {
  const b = repo();
  const old = Array.from({ length: 60 }, (_, k) => `line${k + 1}();`);
  commitAt(b, "file.ts", `${old.join("\n")}\n`);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] file.ts:30 the guard is inverted") });
  // 100 new lines for old 28-32: the region around them is split into 61-line fragments.
  const now = [...old.slice(0, 27), ...Array.from({ length: 100 }, (_, j) => `NEW_${j}(); // ${"é".repeat(100)}`), ...old.slice(32)];
  commitAt(b, "file.ts", `${now.join("\n")}\n`);
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /\[cut: /, "the passage is over the cap");
  assert.match(passage, / {2}28\| NEW_0\(\);/, passage);
  assert.match(passage, / {2}74\| NEW_46\(\);/, "the second fragment's first cited line survives the cut");
  assert.match(passage, /those lines were rewritten since, now lines 28-127 at HEAD/);
});

// 400 lines of ~235 bytes, cited at `lines` plus far-apart fillers, so every region falls back to its bare cited lines.
function nearbyCitations(lines) {
  const b = repo();
  const body = (tail) => Array.from({ length: 400 }, (_, k) => (k === 399 ? tail : `L${k + 1}_MARK(); // ${"é".repeat(110)}`)).join("\n");
  commitAt(b, "file.ts", `${body("end();")}\n`);
  const fillers = [80, 115, 150, 185, 220, 255, 290, 325, 360];
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", `1. [should] ${[...lines, ...fillers].map((l) => `file.ts:${l}`).join(" ")} the guard is inverted`) });
  commitAt(b, "file.ts", `${body("end(1);")}\n`);
  const no = judge(b, "no");
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  return readFileSync(`${no}.prompt`, "utf8");
}

test("regions: two nearby citations with overlapping windows each keep their own bare cited lines under the cut", () => {
  const passage = nearbyCitations([30, 40]);
  assert.match(passage, /\[cut: /, "the passage is over the cap");
  assert.match(passage, / {2}30\| L30_MARK\(\);/, passage);
  assert.match(passage, / {2}40\| L40_MARK\(\);/, "the second citation's own line survives the cut");
});

test("regions: a citation whose window sits inside another's at the file end keeps its own bare cited lines", () => {
  // Windows 377-400 and 382-400: 397 lies outside line 392's core (389-395).
  const passage = nearbyCitations([392, 397]);
  assert.match(passage, /\[cut: /, "the passage is over the cap");
  assert.match(passage, / 392\| L392_MARK\(\);/, passage);
  assert.match(passage, / 397\| L397_MARK\(\);/, "the contained citation's own line survives the cut");
});

test("regions: a file present at HEAD whose contents cannot be read is not reported as deleted", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] a.txt:1 off by one") });
  commitAt(b, "c.txt", "three\n");
  // Remove a.txt's blob from the object store: the tree still lists it, `git show` fails.
  const blob = git(b, "rev-parse", "HEAD:a.txt");
  unlinkSync(join(b.work, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, r.out);
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /File: a\.txt: present at HEAD, but its contents could not be retrieved/, passage);
  assert.doesNotMatch(passage, /not present at HEAD/);
});

test("regions: a file the tree at HEAD no longer has is still reported as not present", () => {
  const b = repo();
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] a.txt:1 off by one") });
  git(b, "rm", "-q", "a.txt");
  git(b, "commit", "-qm", "drop a.txt");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, r.out);
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.match(passage, /File: a\.txt: not present at HEAD/, passage);
  assert.doesNotMatch(passage, /could not be retrieved/);
});

test("regions: a cited file renamed since the finding is read under its new name, with the rename's diff", () => {
  const b = repo();
  const body = (k12) => Array.from({ length: 30 }, (_, k) => (k === 11 ? k12 : `line_${k + 1}();`)).join("\n");
  commitAt(b, "src/old.ts", `${body("if (!guard) run();")}\n`);
  review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "1. [should] src/old.ts:12 the guard is inverted") });
  git(b, "mv", "src/old.ts", "src/new.ts");
  writeFileSync(join(b.work, "src/new.ts"), `${body("if (!guard) runRenamed();")}\n`);
  git(b, "add", "src/new.ts");
  git(b, "commit", "-qm", "rename old.ts to new.ts");
  const no = judge(b, "no");
  const r = review(b, [], { LEDGER_REVIEW_BIN_CODEX: stub(b, "codex", "PASS"), LEDGER_JUDGE_BIN: no });
  assert.equal(calls(no), 1, r.out);
  const passage = readFileSync(`${no}.prompt`, "utf8");
  assert.doesNotMatch(passage, /not present at HEAD/, passage);
  assert.match(passage, /File: src\/new\.ts \(lines \d+-\d+ at HEAD\)/, passage);
  assert.match(passage, / {2}12\| if \(!guard\) runRenamed\(\);/, passage);
  const change = passage.slice(passage.indexOf("Change (unified diff):"));
  assert.match(change, /rename from src\/old\.ts\nrename to src\/new\.ts/, passage);
  assert.match(change, /^\+if \(!guard\) runRenamed\(\);$/m, passage);
  assert.doesNotMatch(passage, /Other files changed[\s\S]*src\/new\.ts/, "the destination is named evidence, not another file");
});
