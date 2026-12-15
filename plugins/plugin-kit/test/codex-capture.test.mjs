// codex-capture.test.mjs — the Codex capture's redaction (codex-capture/redact.mjs) and its
// analysis (codex-capture/analyze.mjs), checked with synthetic positive and negative controls.
// These test the capture's own logic; the Codex output it reads is captured by hand (README there).

import test from "node:test";
import assert from "node:assert/strict";
import { filesContaining, keepExecLines, makeRedactor, secretLeaves } from "./codex-capture/redact.mjs";
import { analyze, mcpBinding, transcriptCalls } from "./codex-capture/analyze.mjs";

const SID = "01a2-session-aaaa";
const TID = "01a2-turn-bbbb";

// --- Redaction (R10) -------------------------------------------------------------------------

test("redact: account ids, refresh tokens and any credential-named key are dropped at any depth", () => {
  const r = makeRedactor();
  const out = JSON.parse(r.json(JSON.stringify({ tokens: { account_id: "acct-1234567890", refresh_token: "rt-opaque-0123456789" }, nested: [{ accountId: "acct-x-123456" }], keep: "probe-shell-ok" })));
  assert.equal(out.tokens, "<redacted>");
  assert.equal(out.nested[0].accountId, "<redacted>");
  assert.equal(out.keep, "probe-shell-ok");
});

test("redact: the throwaway login's own values are removed wherever they appear, in JSON lines and plain text", () => {
  const auth = { tokens: { access_token: "opaque-access-abcdefgh", refresh_token: "opaque-refresh-ijklmnop", account_id: "acct-qrstuvwx" } };
  const r = makeRedactor({ secrets: secretLeaves(auth) });
  const jsonl = `{"type":"message","text":"saw opaque-refresh-ijklmnop here"}\n{"x":"acct-qrstuvwx"}`;
  const text = `stderr: Authorization failed for opaque-access-abcdefgh`;
  for (const out of [r.json(jsonl), r.text(text)]) {
    assert.deepEqual(filesContaining({ out }, secretLeaves(auth)), [], out);
  }
});

test("redact: JWTs, sk- keys, bearer values, emails and local paths are replaced; encrypted_content is dropped", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl";
  const r = makeRedactor({ paths: [["/private/tmp/cap.X/home", "<codex-home>"]] });
  const t = r.text(`${jwt} sk-abcdefghijklmnopqrst Bearer abcdefgh123 jo@realmail.com /tmp/cap.X/home/sessions`);
  assert.equal(t, "<redacted-jwt> <redacted-key> Bearer <redacted> user@example.com <codex-home>/sessions");
  assert.equal(JSON.parse(r.json('{"encrypted_content":"gAAAAopaque"}')).encrypted_content, "<redacted>");
});

test("keepExecLines keeps only Codex's hook result lines and the session id", () => {
  assert.equal(keepExecLines("header\nsession id: 01a2\nmodel text with a token\nhook: Stop Completed\n  hook: PreToolUse Blocked\n"), "session id: 01a2\nhook: Stop Completed\nhook: PreToolUse Blocked");
});

// --- Gate analysis (R11) ---------------------------------------------------------------------

test("gate 1: a transcript holding only the user prompt is not tool-call evidence; structured calls are", () => {
  const promptOnly = JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Run echo probe-shell-ok, call probe_echo, reply probe-main-done" }] } });
  assert.deepEqual(transcriptCalls(promptOnly), { shell: false, mcp: false, ctx: false, assistant: false, callTypes: [] });
  const calls = [
    promptOnly,
    JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"echo probe-shell-ok"}' } }),
    JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "mcp__probe__probe_echo", arguments: '{"text":"probe-mcp"}' } }),
    JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "probe-main-done" }] } }),
  ].join("\n");
  const t = transcriptCalls(calls);
  assert.equal(t.shell && t.mcp && t.assistant, true);
});

test("gate 2: the session id as a substring of an unrelated field does not bind; structured equal ids do", () => {
  const hook = { payload: { session_id: SID, turn_id: TID } };
  const loose = { params: { _meta: { note: `seen ${SID} and ${TID}`, callId: "c1" } } };
  assert.equal(mcpBinding(loose, hook).bound, false);
  const wrongTurn = { params: { _meta: { "x-codex-turn-metadata": { session_id: SID, turn_id: "other" } } } };
  assert.equal(mcpBinding(wrongTurn, hook).bound, false);
  const bound = { params: { _meta: { sessionId: SID, "x-codex-turn-metadata": { session_id: SID, turn_id: TID } } } };
  assert.equal(mcpBinding(bound, hook).bound, true);
});

const rec = (session, event, extra = {}) => ({ file: `${session}-${event}-${extra.tag ?? "claude-root"}-${Math.random()}`, session, event, tag: "claude-root", payload: { session_id: SID, hook_event_name: event, ...(extra.payload ?? {}) }, ...extra });
const byId = (items, id) => items.find((i) => i.id === id);

test("gate 3: one human prompt with no injected continuation proves nothing; a continuation with one UserPromptSubmit does", () => {
  const prompt = "Reply with exactly: probe-stop-block-first";
  const sessions = [{ name: "stop-block", prompt, code: 0, last: "PROBE-STOP-CONTINUED", hookLines: ["hook: Stop Blocked"] }];
  const human = [rec("stop-block", "UserPromptSubmit", { payload: { prompt } })];
  assert.equal(byId(analyze({ records: [...human, rec("stop-block", "Stop")], sessions }), "gate3.injected-prompt-skips-UserPromptSubmit").status, "missing");
  const continued = [...human, rec("stop-block", "Stop", { responded: { id: "stop-block" } }), rec("stop-block", "Stop")];
  const g = byId(analyze({ records: continued, sessions }), "gate3.injected-prompt-skips-UserPromptSubmit");
  assert.equal(g.status, "observed");
  assert.match(g.result, /^yes/);
  const twice = [...continued, rec("stop-block", "UserPromptSubmit", { payload: { prompt: "Before you finish..." } })];
  assert.match(byId(analyze({ records: twice, sessions }), "gate3.injected-prompt-skips-UserPromptSubmit").result, /^no/);
});

// --- Output handling (R12) -------------------------------------------------------------------

test("outputs: a failed session, or a hook that never returned the response, is missing, never 'applied'", () => {
  const sessions = [{ name: "outputs", code: 1, last: "", hookLines: [] }, { name: "ups-block", code: 1, last: "", hookLines: [] }];
  const records = [rec("outputs", "PreToolUse", { tag: "m=*", responded: { id: "pre-deny" }, payload: { tool_name: "Bash", tool_input: { command: "echo probe-deny-me" } } })];
  const items = analyze({ records, sessions });
  for (const id of ["output.PreToolUse.deny", "output.UserPromptSubmit.block", "output.PreCompact.systemMessage", "output.SessionStart.additionalContext"]) {
    assert.equal(byId(items, id).status, "missing", id);
  }
});

test("outputs: a completed session separates applied, not applied and Codex-failed", () => {
  const sessions = [{ name: "outputs", code: 0, last: "PROBE-UPS-5183\nprobe-outputs-done", hookLines: ["hook: PreToolUse Failed", "hook: UserPromptSubmit Completed"] }];
  const records = [
    rec("outputs", "UserPromptSubmit", { responded: { id: "ups-ctx" } }),
    rec("outputs", "SessionStart", { responded: { id: "ss-ctx" } }),
    rec("outputs", "PreToolUse", { tag: "m=*", responded: { id: "pre-deny" }, payload: { tool_name: "Bash", tool_input: { command: "echo probe-deny-me" } } }),
  ];
  const items = analyze({ records, sessions });
  // additionalContext is judged from the rollout (item 2); with no transcript copy it is unknown,
  // whatever the model's reply says.
  assert.match(byId(items, "output.UserPromptSubmit.additionalContext").result, /^unknown \(no transcript copy/);
  assert.match(byId(items, "output.SessionStart.additionalContext").result, /^unknown \(no transcript copy/);
  assert.match(byId(items, "output.PreToolUse.deny").result, /^failed/);
});

test("matchers: a named matcher that does not fire for a call the catch-all saw is a recorded no, not a rerun", () => {
  const call = { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "echo probe-shell-ok" } };
  const records = [rec("main", "PreToolUse", { tag: "m=*", payload: call }), rec("main", "PreToolUse", { tag: "m=Bash", payload: call })];
  const sessions = [{ name: "main", code: 0, last: "probe-main-done", hookLines: [] }];
  assert.equal(byId(analyze({ records, sessions }), "claims.Bash-matches-shell").result, "yes");
  const apply = { tool_name: "apply_patch", tool_use_id: "t2", tool_input: { command: "*** Add File: probe-a.txt\n*** Add File: probe-b.txt" } };
  const items = analyze({ records: [rec("main", "PreToolUse", { tag: "m=*", payload: apply }), rec("main", "PreToolUse", { tag: "m=Edit", payload: apply })], sessions });
  const m = byId(items, "claims.apply_patch-matches-Edit-Write");
  assert.equal(m.status, "observed");
  assert.match(m.result, /^no \(fired: m=\*, m=Edit\)/);
});

test("compaction: PreCompact counts as paired only with a compact SessionStart in the same thread", () => {
  const sessions = [{ name: "compact", code: 0, last: "probe-compact-1", hookLines: [] }];
  const other = rec("compact", "SessionStart", { payload: { source: "compact", session_id: "different-thread" } });
  const pre = rec("compact", "PreCompact");
  assert.equal(byId(analyze({ records: [pre, other], sessions }), "lifecycle.compact-then-SessionStart-compact").result, "no");
  const same = rec("compact", "SessionStart", { payload: { source: "compact", session_id: SID } });
  assert.equal(byId(analyze({ records: [pre, same], sessions }), "lifecycle.compact-then-SessionStart-compact").result, "yes");
});

test("scrubSecrets: every copy of the login's values is overwritten in place, byte for byte; the skipped file and other bytes are untouched", async () => {
  const { mkdtempSync, mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { scrubSecrets } = await import("./codex-capture/redact.mjs");
  const d = mkdtempSync(join(tmpdir(), "scrub-"));
  mkdirSync(join(d, "sessions"));
  const secret = "opaque-refresh-ijklmnop";
  writeFileSync(join(d, "sessions", "rollout.jsonl"), `{"a":"${secret}"}\n{"b":"keep"}\n`);
  writeFileSync(join(d, "state.sqlite"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(secret), Buffer.from([3])]));
  writeFileSync(join(d, "auth.json"), `{"t":"${secret}"}`);
  writeFileSync(join(d, "clean.txt"), "nothing here");
  const hit = scrubSecrets(d, [secret], [join(d, "auth.json")]).sort();
  assert.deepEqual(hit, [join(d, "sessions", "rollout.jsonl"), join(d, "state.sqlite")].sort());
  assert.equal(readFileSync(join(d, "sessions", "rollout.jsonl"), "utf8"), `{"a":"${"X".repeat(secret.length)}"}\n{"b":"keep"}\n`);
  assert.equal(readFileSync(join(d, "state.sqlite")).length, 4 + secret.length);
  assert.match(readFileSync(join(d, "auth.json"), "utf8"), /opaque-refresh/);
  assert.deepEqual(scrubSecrets(d, [secret], [join(d, "auth.json")]), []);
});

test("gate 1 (ruling): a probe_echo call record alone does not satisfy the ctx transcript item; a ctx call record does", () => {
  const shell = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"echo probe-shell-ok"}' } });
  const probe = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "mcp__probe__probe_echo", arguments: "{}" } });
  const ctx = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "mcp__ctx__status", arguments: "{}" } });
  const done = JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "probe-main-done" }] } });
  const probeOnly = transcriptCalls([shell, probe, done].join("\n"));
  assert.equal(probeOnly.ctx, false);
  assert.equal(probeOnly.mcp, true);
  assert.equal(transcriptCalls([shell, probe, ctx, done].join("\n")).ctx, true);
});

test("ruling: ctx that could not be set up is missing with the error's own words; slash-command listings are 'not captured', never captured", () => {
  const sessions = [{ name: "main", code: 0, last: "probe-main-done", hookLines: [] }];
  const items = analyze({ records: [], sessions, ctxSetupError: "ctx: command not found", promptInput: "probe-skill probe-role" });
  const g = byId(items, "gate1.transcript-ctx-call-record");
  assert.equal(g.status, "missing");
  assert.match(g.result, /ctx: command not found/);
  for (const id of ["claims.slash-skills-lists-plugin-skill", "claims.slash-agents-lists-role"]) {
    assert.equal(byId(items, id).status, "not captured", id);
    assert.match(byId(items, id).result, /exec cannot run slash commands/);
  }
  assert.equal(byId(items, "claims.skill-reaches-prompt").result, "yes");
});

test("compaction: a compact SessionStart before the PreCompact does not pair; PreCompact with no Codex status line is missing", () => {
  const sessions = [{ name: "compact", code: 0, last: "probe-compact-1", hookLines: [] }];
  const start = rec("compact", "SessionStart", { payload: { source: "compact", session_id: SID } });
  const pre = rec("compact", "PreCompact", { responded: { id: "precompact-sysmsg" } });
  const items = analyze({ records: [start, pre], sessions });
  assert.equal(byId(items, "lifecycle.compact-then-SessionStart-compact").result, "no");
  assert.equal(byId(items, "output.PreCompact.systemMessage").status, "missing");
  assert.match(byId(items, "output.PreCompact.systemMessage").result, /no hook status/);
  const withStatus = analyze({ records: [pre, start], sessions: [{ ...sessions[0], hookLines: ["hook: PreCompact Completed"] }] });
  assert.equal(byId(withStatus, "output.PreCompact.systemMessage").result, "hook status: Completed");
  assert.equal(byId(withStatus, "lifecycle.compact-then-SessionStart-compact").result, "yes");
});

test("digests: a login value is found in text by its SHA-256 digest alone; other text is not", async () => {
  const { containsDigest, digestsOf } = await import("./codex-capture/redact.mjs");
  const d = digestsOf(["opaque-refresh-ijklmnop", "short"]);
  assert.equal(d.length, 1);
  assert.equal(JSON.stringify(d).includes("opaque"), false);
  assert.equal(containsDigest("log line ... opaque-refresh-ijklmnop ... end", d), true);
  assert.equal(containsDigest("log line with nothing", d), false);
});

test("scrubSecrets: a link inside the folder to a file outside it is neither followed nor written", async () => {
  const { mkdtempSync, readFileSync, symlinkSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { scrubSecrets } = await import("./codex-capture/redact.mjs");
  const inside = mkdtempSync(join(tmpdir(), "scrub-in-"));
  const outside = join(mkdtempSync(join(tmpdir(), "scrub-out-")), "o.txt");
  writeFileSync(outside, "opaque-refresh-ijklmnop");
  symlinkSync(outside, join(inside, "link"));
  assert.deepEqual(scrubSecrets(inside, ["opaque-refresh-ijklmnop"]), []);
  assert.equal(readFileSync(outside, "utf8"), "opaque-refresh-ijklmnop");
});

test("gate 1 (gap 2): a shell call that merely mentions ctx is not a ctx call; only an mcp__ctx__ name or a ctx server field is", () => {
  const mention = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: '{"cmd":"echo mcp__ctx__status \\"ctx\\""}' } });
  assert.equal(transcriptCalls(mention).ctx, false);
  const byName = JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "mcp__ctx__status", arguments: "{}" } });
  const byServer = JSON.stringify({ type: "event_msg", payload: { type: "mcp_tool_call", server: "ctx", tool: "status" } });
  assert.equal(transcriptCalls(byName).ctx, true);
  assert.equal(transcriptCalls(byServer).ctx, true);
});

test("capture run (gap 3): --out reached through a linked ancestor outside the worktree is refused (exit 2); the same path without the link is not refused", async () => {
  const { cpSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, chmodSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const here = dirname(new URL(import.meta.url).pathname);
  const make = (linked) => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "capout-")));
    spawnSync("git", ["init", "-q", repo]);
    const test = join(repo, "plugins", "plugin-kit", "test");
    mkdirSync(test, { recursive: true });
    cpSync(join(here, "codex-capture"), join(test, "codex-capture"), { recursive: true });
    if (linked) { const outside = mkdtempSync(join(tmpdir(), "capout-elsewhere-")); symlinkSync(outside, join(test, "fixtures")); }
    else mkdirSync(join(test, "fixtures"));
    const bin = join(repo, "codex-stub");
    writeFileSync(bin, '#!/bin/sh\n[ "$1" = "--version" ] && echo "codex-cli 0.175.0" && exit 0\nexit 9\n'); chmodSync(bin, 0o755);
    const home = mkdtempSync(join(tmpdir(), "capout-home-"));
    return spawnSync(process.execPath, [join(test, "codex-capture", "capture.mjs"), "run", "--out", join(test, "fixtures", "codex-0.175.0-run2")],
      { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", CODEX_HOME: home, REAL_CODEX_HOME: join(home, "no-real"), CAPTURE_CODEX_BIN: bin } });
  };
  const linked = make(true);
  assert.equal(linked.status, 2, linked.stderr);
  assert.match(linked.stderr, /refusing to write anywhere else/);
  const plain = make(false);
  assert.notEqual(plain.status, 2, plain.stderr);
});

test("probe hooks (second capture, item 1): every generated handler command, run by zsh, records; glob characters in a tag are quoted", async () => {
  const { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const here = dirname(new URL(import.meta.url).pathname);
  const base = realpathSync(mkdtempSync(join(tmpdir(), "probe-hooks-")));
  const home = join(base, "home");
  spawnSync("mkdir", [home]);
  const bin = join(base, "codex-stub");
  writeFileSync(bin, '#!/bin/sh\n[ "$1" = "--version" ] && echo "codex-cli 0.175.0" && exit 0\n[ "$1" = "exec" ] && exit 9\nexit 0\n');
  chmodSync(bin, 0o755);
  // smoke runs the real setup (plugin, hooks file), then fails at the stubbed session: setup is what is under test.
  spawnSync(process.execPath, [join(here, "codex-capture", "capture.mjs"), "smoke"], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", CODEX_HOME: home, REAL_CODEX_HOME: join(base, "no-real"), CAPTURE_CODEX_BIN: bin } });
  const plugin = join(home, "capture-work", "market", "probe");
  const hooks = JSON.parse(readFileSync(join(plugin, "hooks", "probe.codex.json"), "utf8")).hooks;
  const glob = hooks.PreToolUse.map((g) => g.hooks[0].command).filter((c) => /m=\*|m=mcp__\.\*/.test(c));
  assert.equal(glob.length, 2, "the m=* and m=mcp__.* handlers exist");
  for (const command of glob) {
    const r = spawnSync("zsh", ["-c", command], { input: '{"hook_event_name":"PreToolUse","tool_name":"mcp__probe__probe_echo"}', encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", CLAUDE_PLUGIN_ROOT: plugin } });
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
  }
  const tags = readdirSync(join(home, "capture-work", "raw", "records")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(home, "capture-work", "raw", "records", f), "utf8")).tag).sort();
  assert.deepEqual(tags, ["m=*", "m=mcp__.*"]);
});

test("outputs (second capture, item 2): additionalContext is judged from the rollout, not from the model's reply", () => {
  const sessions = [{ name: "outputs", code: 0, last: "probe-outputs-done", hookLines: ["hook: SessionStart Completed", "hook: UserPromptSubmit Completed", "hook: PostToolUse Completed"] }];
  const dev = (t) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: t }] } });
  const other = (t) => JSON.stringify({ type: "event_msg", payload: { type: "hook_completed", output: t } });
  const stop = rec("outputs", "Stop", { file: "outputs-stop" });
  const records = [rec("outputs", "SessionStart", { responded: { id: "ss-ctx" } }), rec("outputs", "UserPromptSubmit", { responded: { id: "ups-ctx" } }), rec("outputs", "PostToolUse", { responded: { id: "post-ctx" } }), stop];
  const transcript = [dev("PROBE-SS-4471"), other("PROBE-UPS-5183")].join("\n");
  const items = analyze({ records, sessions, transcriptOf: (r) => (r === stop ? transcript : null), fixture: (f) => (f === "outputs-stop" ? "records/outputs/018-Stop.json" : f) });
  assert.match(byId(items, "output.SessionStart.additionalContext").result, /^applied: yes \(developer message content, line 1 of records\/outputs\/018-Stop\.transcript\.jsonl: /);
  assert.match(byId(items, "output.UserPromptSubmit.additionalContext").result, /^unknown/);
  assert.match(byId(items, "output.PostToolUse.additionalContext").result, /^applied: no/);
});

test("redact (second capture): every kind of account data the first run leaked is removed at capture time", () => {
  const r = makeRedactor();
  const line = JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: 5 }, rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1796950000 }, credits: { has_credits: true, unlimited: false, balance: "42" }, plan_type: "example-plan" } } })
    + "\n" + JSON.stringify({ type: "session_meta", payload: { account_scoped: true, creator_user_id: "user-Qm7tWz2KcR9dLx4NbV8sHp3J", creator_account_id: "acct-1", plan_type: "example-plan" } })
    + "\n" + JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "spawn_agent", arguments: '{"message":"gAAAAABsyntheticExampleBlobOnly0000000000xx"}' } })
    + "\n" + JSON.stringify({ type: "response_item", payload: { output: "operation not permitted: /Users/so…4731 tokens truncated" } });
  const out = r.json(line);
  for (const leak of ["used_percent", "window_minutes", "resets_at", "has_credits", "\"42\"", "example-plan", "user-Qm7tWz2KcR9dLx4NbV8sHp3J", "acct-1", "gAAAAAB", "/Users/so"]) assert.equal(out.includes(leak), false, `${leak} survived: ${out}`);
  assert.equal(out.includes("total_token_usage"), true, "Codex's own token counts are kept");
});

// --- Follow-up review, cycle 1 (manager ruling): four controls ---------------------------------

test("follow-up 1: renderCoverage redacts every cell, so a quoted line cannot carry an email or home path into coverage.md", async () => {
  const { renderCoverage } = await import("./codex-capture/analyze.mjs");
  const items = [{ id: "output.SessionStart.additionalContext", what: "w", status: "observed", result: 'applied: yes (developer message: {"text":"PROBE-SS-1 someone@realmail.test"})', evidence: ["records/x.json"] }];
  const md = renderCoverage(items, { version: "codex-cli 0.175.0", redact: makeRedactor().text });
  assert.equal(md.includes("someone@realmail.test"), false, md);
  assert.equal(md.includes("PROBE-SS-1"), true);
});

test("follow-up 2: account fields inside serialized JSON text (an MCP result) are redacted, plain and escaped", () => {
  const r = makeRedactor();
  const inner = JSON.stringify({ rate_limits: { credits: { balance: "4242" } }, plan_type: "synthetic-plan", keep: "ok" });
  const msg = JSON.stringify({ result: { content: [{ type: "text", text: inner }, { type: "text", text: `prefix ${inner} suffix` }] } });
  const out = r.json(msg);
  for (const leak of ["4242", "synthetic-plan"]) assert.equal(out.includes(leak), false, `${leak} survived: ${out}`);
  assert.equal(out.includes("ok"), true);
  const escaped = r.text('log: {\\"plan_type\\":\\"synthetic-plan\\",\\"rate_limits\\":{\\"credits\\":{\\"balance\\":\\"4242\\"}},\\"keep\\":1}');
  for (const leak of ["4242", "synthetic-plan"]) assert.equal(escaped.includes(leak), false, `${leak} survived escaped: ${escaped}`);
});

test("follow-up 3: a nonce only in a message's metadata is not 'applied'; one in its content is", () => {
  const sessions = [{ name: "outputs", code: 0, last: "done", hookLines: [] }];
  const stop = rec("outputs", "Stop", { file: "s" });
  const meta = JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "unrelated" }], internal_chat_message_metadata_passthrough: { note: "PROBE-SS-4471" } } });
  const records = [rec("outputs", "SessionStart", { responded: { id: "ss-ctx" } }), stop];
  const res = (t) => byId(analyze({ records, sessions, transcriptOf: (r) => (r === stop ? t : null) }), "output.SessionStart.additionalContext").result;
  assert.match(res(meta), /^unknown/);
  const content = JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "PROBE-SS-4471" }] } });
  assert.match(res(content), /^applied: yes/);
});

test("follow-up 4: an empty transcript from a failed session is unknown, never 'not applied'", () => {
  const stop = rec("outputs", "Stop", { file: "s" });
  const records = [rec("outputs", "SessionStart", { responded: { id: "ss-ctx" } }), stop];
  const failed = [{ name: "outputs", code: 1, last: "", hookLines: [] }];
  assert.match(byId(analyze({ records, sessions: failed, transcriptOf: (r) => (r === stop ? "" : null) }), "output.SessionStart.additionalContext").result, /^unknown/);
  const ok = [{ name: "outputs", code: 0, last: "done", hookLines: [] }];
  const withMsgs = JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "other" }] } });
  assert.match(byId(analyze({ records, sessions: ok, transcriptOf: (r) => (r === stop ? withMsgs : null) }), "output.SessionStart.additionalContext").result, /^applied: no/);
});

test("redact (envNames): a credential-shaped environment variable name is removed; ordinary names and call ids stay", () => {
  const r = makeRedactor();
  const fake = "lin_api_" + "Synthetic0Synthetic1Synthetic2Synthet3x4";
  const out = r.json(JSON.stringify({ envNames: ["PATH", "LINEAR_API_KEY", "CODEX_HOME", fake, "STARSHIP_SESSION_KEY"], payload: { call_id: "call_72ad2ef64c3640eeb5090f72ccba5890" } }));
  assert.equal(out.includes(fake), false, out);
  for (const keep of ["PATH", "LINEAR_API_KEY", "CODEX_HOME", "STARSHIP_SESSION_KEY", "call_72ad2ef64c3640eeb5090f72ccba5890"]) assert.equal(out.includes(keep), true, `${keep} lost`);
  // A known token prefix is removed wherever it appears in text.
  assert.equal(r.text(`export ${fake}`).includes(fake), false);
  assert.equal(r.text("ghp_" + "Z".repeat(36)).includes("ghp_ZZZZ"), false);
});

test("record.mjs: a credential-shaped environment variable name never reaches the raw record", async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const here = dirname(new URL(import.meta.url).pathname);
  const base = mkdtempSync(join(tmpdir(), "rec-env-"));
  mkdirSync(join(base, "hooks"));
  copyFileSync(join(here, "codex-capture", "record.mjs"), join(base, "hooks", "record.mjs"));
  writeFileSync(join(base, "probe.json"), JSON.stringify({ out: join(base, "out") }));
  const fake = "lin_api_" + "Synthetic0Synthetic1Synthetic2Synthet3x4";
  spawnSync(process.execPath, [join(base, "hooks", "record.mjs"), "t"], { input: '{"hook_event_name":"Stop"}', encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", [fake]: "1" } });
  const recs = readdirSync(join(base, "out", "records")).filter((f) => f.endsWith(".json"));
  const text = readFileSync(join(base, "out", "records", recs[0]), "utf8");
  assert.equal(text.includes(fake), false);
  assert.equal(JSON.parse(text).envNames.includes("PATH"), true);
});

test("credential-shaped env names (task #7 item 1): a segmented token-prefixed name is removed, an all-letter long name is kept, in record.mjs and the redactor", async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const here = dirname(new URL(import.meta.url).pathname);
  const slack = "xoxb-1111-2222-SyntheticAbc";
  const word = "ENABLE_INTERNATIONALIZATION";
  // record.mjs, as a spawned hook
  const base = mkdtempSync(join(tmpdir(), "rec-env2-"));
  mkdirSync(join(base, "hooks"));
  copyFileSync(join(here, "codex-capture", "record.mjs"), join(base, "hooks", "record.mjs"));
  writeFileSync(join(base, "probe.json"), JSON.stringify({ out: join(base, "out") }));
  spawnSync(process.execPath, [join(base, "hooks", "record.mjs"), "t"], { input: '{"hook_event_name":"Stop"}', encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", [slack]: "1", [word]: "1" } });
  const f = readdirSync(join(base, "out", "records")).find((n) => n.endsWith(".json"));
  const names = JSON.parse(readFileSync(join(base, "out", "records", f), "utf8")).envNames;
  assert.equal(names.includes(slack), false, "segmented Slack-shaped name survived in record.mjs");
  assert.equal(names.includes(word), true, "ordinary long name was masked by record.mjs");
  // the redactor, on a published envNames list
  const out = JSON.parse(makeRedactor().json(JSON.stringify({ envNames: ["PATH", slack, word] })));
  assert.deepEqual(out.envNames, ["PATH", "<redacted>", word]);
});

test("credential-shaped env names (R18): a CamelCase setting name is kept; a dense mixed-case run without digits is removed", async () => {
  const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const here = dirname(new URL(import.meta.url).pathname);
  const camel = "MSBuildEnableWorkloadResolver";
  const dense = "qWeRtYuIoPaSdFgHjKlZxCvB";
  const base = mkdtempSync(join(tmpdir(), "rec-env3-"));
  mkdirSync(join(base, "hooks"));
  copyFileSync(join(here, "codex-capture", "record.mjs"), join(base, "hooks", "record.mjs"));
  writeFileSync(join(base, "probe.json"), JSON.stringify({ out: join(base, "out") }));
  spawnSync(process.execPath, [join(base, "hooks", "record.mjs"), "t"], { input: '{"hook_event_name":"Stop"}', encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: "", [camel]: "1", [dense]: "1" } });
  const f = readdirSync(join(base, "out", "records")).find((n) => n.endsWith(".json"));
  const names = JSON.parse(readFileSync(join(base, "out", "records", f), "utf8")).envNames;
  assert.equal(names.includes(camel), true, "CamelCase setting name masked by record.mjs");
  assert.equal(names.includes(dense), false, "dense mixed-case run survived in record.mjs");
  const out = JSON.parse(makeRedactor().json(JSON.stringify({ envNames: [camel, dense] })));
  assert.deepEqual(out.envNames, [camel, "<redacted>"]);
});
