// analyze.mjs — turn a Codex capture's raw records into the U1 coverage items. Pure: no I/O.
// Imported by capture.mjs; tested with synthetic positives and negatives by
// test/codex-capture.test.mjs. `node --test` loading it directly runs nothing.
//
// Every item separates four things, so a failed session can never read as a finding:
//   - trigger:  did the thing that should cause the event happen (the session ran the turn, the
//               model made the call, the hook returned the response)?
//   - observed: with the trigger present, did the event or effect happen? "yes" or "no" are both
//               findings (a matcher that does not match is a recorded "no", not a rerun).
//   - failed:   Codex marked the hook run Failed (from its `hook: <Event> <Status>` lines).
//   - missing:  the trigger never happened, or the session gave no result to judge by. Rerun.
// status is "observed" (result holds the finding), "missing" (result says what did not run), or
// "not captured" (this capture cannot reach it at all; the result says where it is owed).

const CALL_TYPES = /(^|_)(function_call|custom_tool_call|local_shell_call|tool_call|mcp_tool_call)/;

/** Codex's `hook: <Event> <Status>` lines for one session, as [{ event, status }]. */
export function hookStatuses(lines = []) {
  return lines.map((l) => /^hook:\s+(\S+)\s+(\S+)/.exec(String(l).trim())).filter(Boolean).map((m) => ({ event: m[1], status: m[2] }));
}

/** A session ran to a result we can judge: exit 0, not timed out, and a final message. */
export const sessionOk = (s) => Boolean(s && s.code === 0 && !s.timedOut && String(s.last ?? "").trim());

const input = (r) => JSON.stringify(r.payload?.tool_input ?? "");
const toolName = (r) => r.payload?.tool_name ?? "";
const callKey = (r) => r.payload?.tool_use_id ?? r.payload?.call_id ?? `${r.session}|${toolName(r)}|${input(r)}`;

/** Every parsed object in a JSON-lines text, depth first. */
function* objects(text) {
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let v;
    try { v = JSON.parse(line); } catch { continue; }
    const stack = [v];
    while (stack.length) {
      const o = stack.pop();
      if (Array.isArray(o)) stack.push(...o);
      else if (o && typeof o === "object") { yield o; stack.push(...Object.values(o)); }
    }
  }
}

/**
 * Gate 1: the transcript holds structured tool-call records, not just the prompt that asked for
 * them. Returns { shell, mcp (the probe server), ctx, assistant, callTypes }.
 */
export function transcriptCalls(text) {
  const calls = [];
  let assistant = false;
  for (const o of objects(text)) {
    if (typeof o.type === "string" && CALL_TYPES.test(o.type)) calls.push(o);
    if (o.role === "assistant" && JSON.stringify(o.content ?? "").includes("probe-main-done")) assistant = true;
  }
  const body = (c) => JSON.stringify([c.name, c.arguments, c.input, c.action, c.server, c.tool, c.invocation]);
  return {
    shell: calls.some((c) => body(c).includes("probe-shell-ok")),
    mcp: calls.some((c) => body(c).includes("probe_echo")),
    // A ctx call is one whose own name or server field says ctx; text inside another call's
    // arguments (a shell command that mentions mcp__ctx__status) is not.
    ctx: calls.some((c) => (typeof c.name === "string" && c.name.startsWith("mcp__ctx__")) || c.server === "ctx"),
    assistant,
    callTypes: [...new Set(calls.map((c) => c.type))].sort(),
  };
}

/** Gate 2: an MCP tools/call's _meta names the same session and turn as the hook for that call. */
export function mcpBinding(msg, hook) {
  const meta = msg?.params?._meta;
  if (!meta || !hook?.payload) return { bound: false, why: "no _meta or no hook record" };
  let tm = meta["x-codex-turn-metadata"];
  if (typeof tm === "string") { try { tm = JSON.parse(tm); } catch { tm = null; } }
  const sid = hook.payload.session_id;
  const tid = hook.payload.turn_id;
  const session = [tm?.session_id, tm?.thread_id, meta.sessionId, meta.threadId].includes(sid);
  const turn = tm?.turn_id === tid;
  return { bound: Boolean(sid && tid && session && turn), session, turn, metaKeys: Object.keys(meta).sort() };
}

/**
 * @param {object} c
 * @param {Array} c.records   hook records ({ file, session, tag, event, payload, responded })
 * @param {Array} c.sessions  ({ name, prompt, thread, code, timedOut, hookLines, last })
 * @param {Array} c.mcpCalls  ({ file, msg }) tools/call messages the echo server saved
 * @param {(r) => string|null} c.transcriptOf  the transcript copied with a record, or null
 * @param {string} c.promptInput  `codex debug prompt-input` output
 * @param {(file) => string} c.fixture  the published fixture path for a raw record file
 */
export function analyze({ records: rs, sessions, mcpCalls = [], transcriptOf = () => null, promptInput = "", fixture = (f) => f, ctxSetupError = null }) {
  const items = [];
  const sess = (n) => sessions.find((s) => s.name === n);
  const ran = (n) => sessionOk(sess(n));
  const ev = (r) => fixture(r.file);
  const push = (id, what, trigger, observed, evidence, why) => items.push(
    trigger ? { id, what, status: "observed", result: observed, evidence } : { id, what, status: "missing", result: why, evidence },
  );
  const all = (f) => rs.filter(f);
  const star = (event, f) => all((r) => r.event === event && r.tag === "m=*" && f(r));

  // Lifecycle.
  const ss = (src, names) => all((r) => r.event === "SessionStart" && r.payload?.source === src && names.includes(r.session));
  const turnRan = (n) => all((r) => r.session === n && r.event === "UserPromptSubmit").length > 0;
  push("lifecycle.SessionStart.startup", "SessionStart with source startup", turnRan("main"), ss("startup", ["main"]).length ? "yes" : "no", ss("startup", ["main"]).map(ev), "the main session never started a turn");
  push("lifecycle.SessionStart.resume", "SessionStart with source resume", turnRan("resume-subagent"), ss("resume", ["resume-subagent"]).length ? "yes" : "no", ss("resume", ["resume-subagent"]).map(ev), "the resumed session never started a turn");
  for (const e of ["UserPromptSubmit", "Stop"]) {
    const hit = all((r) => r.event === e);
    push(`lifecycle.${e}`, `${e} payload`, hit.length > 0 || sessions.some(sessionOk), hit.length ? "yes" : "no", hit.slice(0, 3).map(ev), "no session ran a turn");
  }
  const anyOk = sessions.some(sessionOk);
  const sessionEnd = all((r) => r.event === "SessionEnd");
  push("lifecycle.SessionEnd", "SessionEnd payload", anyOk, sessionEnd.length ? "yes" : "no", sessionEnd.slice(0, 2).map(ev), "no session completed");

  // Tools: the catch-all matcher (*) fires for every tool, so it is the trigger for each kind.
  const kinds = {
    shell: (r) => input(r).includes("probe-shell-ok"),
    "apply_patch-two-files": (r) => toolName(r) === "apply_patch" && input(r).includes("probe-a.txt") && input(r).includes("probe-b.txt"),
    spawn_agent: (r) => toolName(r) === "spawn_agent",
    mcp: (r) => /probe_echo/.test(toolName(r)),
    ctx: (r) => /ctx/.test(toolName(r)) && !/probe/.test(toolName(r)),
    "failing-shell": (r) => input(r).includes("nonexistent-probe-path"),
  };
  for (const [k, f] of Object.entries(kinds)) {
    const pre = star("PreToolUse", f);
    const post = star("PostToolUse", f);
    push(`tools.PreToolUse.${k}`, `PreToolUse for ${k}`, pre.length > 0, "yes", pre.slice(0, 2).map(ev), "the model did not make this call");
    push(`tools.PostToolUse.${k}`, `PostToolUse for ${k}${k === "failing-shell" ? " (G2/G3)" : ""}`, pre.length > 0, post.length ? "yes" : "no", (post.length ? post : pre).slice(0, 2).map(ev), "the model did not make this call");
  }
  // Subagent lifecycle: triggered by a spawn_agent call.
  const spawned = star("PreToolUse", kinds.spawn_agent).length > 0;
  for (const e of ["SubagentStart", "SubagentStop"]) {
    const hit = all((r) => r.event === e);
    push(`lifecycle.${e}`, `${e} payload`, spawned, hit.length ? "yes" : "no", hit.slice(0, 2).map(ev), "the model did not spawn a subagent");
  }

  // Matchers: for the same call the catch-all saw, did the named matcher fire too?
  const matcher = (id, what, kind, tags) => {
    const calls = star("PreToolUse", kinds[kind]);
    const keys = new Set(calls.map(callKey));
    const fired = new Set(all((r) => r.event === "PreToolUse" && keys.has(callKey(r))).map((r) => r.tag));
    const yes = tags.every((t) => fired.has(t));
    push(id, what, calls.length > 0, yes ? "yes" : `no (fired: ${[...fired].sort().join(", ")})`, calls.slice(0, 1).map(ev), "the model did not make this call");
  };
  matcher("claims.Bash-matches-shell", "matcher Bash matches the shell tool", "shell", ["m=Bash"]);
  matcher("claims.apply_patch-matches-Edit-Write", "matchers Edit and Write match apply_patch", "apply_patch-two-files", ["m=Edit", "m=Write"]);
  matcher("claims.spawn_agent-matches-Agent", "matcher Agent matches spawn_agent", "spawn_agent", ["m=Agent"]);
  matcher("claims.mcp-matches-mcp__", "matcher mcp__.* matches the MCP tool", "mcp", ["m=mcp__.*"]);

  // Plugin root forms and env. The absolute-path handler is the trigger: it runs if hooks run at all.
  const starts = all((r) => r.event === "SessionStart");
  const absolute = starts.some((r) => r.tag === "absolute");
  const tagged = (t) => starts.filter((r) => r.tag === t);
  push("env.CLAUDE_PLUGIN_ROOT-expands", "${CLAUDE_PLUGIN_ROOT} in a command string expands", absolute, tagged("claude-root").length ? "yes" : "no", tagged("claude-root").slice(0, 1).map(ev), "no SessionStart hook ran");
  push("env.PLUGIN_ROOT-expands", "${PLUGIN_ROOT} in a command string expands", absolute, tagged("plugin-root").length ? "yes" : "no", tagged("plugin-root").slice(0, 1).map(ev), "no SessionStart hook ran");
  const withEnv = starts.filter((r) => r.env?.PLUGIN_ROOT && r.env?.CLAUDE_PLUGIN_ROOT);
  push("env.vars", "PLUGIN_ROOT and CLAUDE_PLUGIN_ROOT set in the hook's environment", absolute, withEnv.length ? "yes" : "no", withEnv.slice(0, 1).map(ev), "no SessionStart hook ran");
  const decoy = all((r) => r.tag === "decoy-default");
  push("claims.codex-plugin-hooks-override", ".codex-plugin hooks path replaces hooks/hooks.json", absolute, decoy.length ? "no (the decoy hooks.json fired)" : "yes", decoy.map(ev), "no SessionStart hook ran");

  // Gate 1: transcript tool-call records, read structurally from the main session's last copy.
  const mainCopies = all((r) => r.session === "main" && transcriptOf(r) !== null);
  const last = mainCopies.at(-1);
  const t = last ? transcriptCalls(transcriptOf(last)) : null;
  const mainCalled = star("PreToolUse", kinds.shell).some((r) => r.session === "main") && star("PreToolUse", kinds.mcp).some((r) => r.session === "main");
  push("transcript.exists", "the file at transcript_path exists", rs.some((r) => r.transcript), rs.some((r) => r.transcript?.exists) ? "yes" : "no", last ? [ev(last)] : [], "no hook record carried transcript_path");
  // By ruling, the item needs a real ctx call: the server name is part of what is recognised. The
  // probe call is recorded separately, as the MCP record shape only.
  const ctxCalled = star("PreToolUse", kinds.ctx).some((r) => r.session === "main");
  push("gate1.transcript-ctx-call-record", "transcript holds structured shell and ctx MCP call records and the assistant message", !ctxSetupError && Boolean(t) && ctxCalled && ran("main"),
    t && t.shell && t.ctx && t.assistant ? `yes (call types: ${t.callTypes.join(", ")})` : `no (shell ${t?.shell}, ctx ${t?.ctx}, assistant ${t?.assistant}; call types: ${t?.callTypes.join(", ") || "none"})`,
    last ? [`${ev(last)} (transcript copy)`] : [], ctxSetupError ? `ctx could not be set up in the throwaway home: ${ctxSetupError}` : "the main session did not call ctx, or no transcript was copied");
  push("transcript.mcp-record-shape-probe", "MCP tool-call record shape in the transcript, probe server (not a ctx proof)", Boolean(t) && mainCalled && ran("main"), t?.mcp ? "yes" : "no", last ? [`${ev(last)} (transcript copy)`] : [], "the main session did not call probe_echo, or no transcript was copied");

  // Gate 2: MCP request context bound to the hook session, per call.
  const echoHooks = star("PreToolUse", kinds.mcp);
  const bindings = mcpCalls.map((c) => ({ c, b: mcpBinding(c.msg, echoHooks.find((h) => h.session === "main") ?? echoHooks[0]) }));
  push("gate2.mcp-binds-to-hook-session", "an MCP tools/call's _meta names the hook's session_id and turn_id", bindings.length > 0 && echoHooks.length > 0,
    bindings.some((x) => x.b.bound) ? "yes" : `no (${bindings.map((x) => `session ${x.b.session}, turn ${x.b.turn}`).join("; ")})`,
    bindings.map((x) => x.c.file), "no MCP call reached the echo server, or no hook saw it");
  push("mcp.request-context", "the _meta keys Codex sends with an MCP tools/call", bindings.length > 0, bindings[0] ? `keys: ${(bindings[0].b.metaKeys ?? []).join(", ")}` : "", bindings.map((x) => x.c.file), "no MCP call reached the echo server");

  // Gate 3: does an injected continuation reach UserPromptSubmit? The Stop block's continuation
  // is the injected prompt; the session's own prompt is the human one.
  const stopBlock = sess("stop-block");
  const sbStops = all((r) => r.session === "stop-block" && r.event === "Stop");
  const continued = sbStops.length >= 2 && sbStops[0].responded?.id === "stop-block";
  const sbUps = all((r) => r.session === "stop-block" && r.event === "UserPromptSubmit");
  push("gate3.injected-prompt-skips-UserPromptSubmit", "an injected continuation (Stop block) does not fire UserPromptSubmit; only the session's own prompt does", continued && sessionOk(stopBlock),
    sbUps.length === 1 && sbUps[0].payload?.prompt === stopBlock?.prompt ? "yes (one UserPromptSubmit, the session's own prompt)" : `no (${sbUps.length} UserPromptSubmit: ${sbUps.map((r) => JSON.stringify(String(r.payload?.prompt ?? "").slice(0, 60))).join(", ")})`,
    sbUps.map(ev), "the Stop block did not continue the turn");
  const subUps = all((r) => r.event === "UserPromptSubmit" && r.payload?.agent_id);
  push("gate3.subagent-prompt", "UserPromptSubmit for a subagent's task prompt (carries agent_id)", spawned, subUps.length ? "yes" : "no", subUps.slice(0, 2).map(ev), "the model did not spawn a subagent");

  // Compaction: PreCompact, then a compact-source SessionStart in the same thread.
  const pre = all((r) => r.event === "PreCompact");
  // Records arrive in time order (their files are named by a monotonic clock), so "followed by"
  // means a later index in the same thread.
  const at = (r) => rs.indexOf(r);
  const paired = pre.filter((p) => all((r) => r.event === "SessionStart" && r.payload?.source === "compact" && r.payload?.session_id === p.payload?.session_id && at(r) > at(p)).length);
  const postC = all((r) => r.event === "PostCompact");
  push("lifecycle.PreCompact", "PreCompact payload", pre.length > 0, "yes", pre.slice(0, 2).map(ev), "compaction did not happen (raise the tool output or lower the limit)");
  push("lifecycle.PostCompact", "PostCompact payload", pre.length > 0, postC.length ? "yes" : "no", postC.slice(0, 2).map(ev), "compaction did not happen");
  push("lifecycle.compact-then-SessionStart-compact", "PreCompact followed by SessionStart source compact in the same thread", pre.length > 0, paired.length ? "yes" : "no",
    [...paired.map(ev), ...all((r) => r.event === "SessionStart" && r.payload?.source === "compact").map(ev)].slice(0, 3), "compaction did not happen");

  // Output handling: trigger (the hook returned this response), Codex's hook status, the effect.
  const statusOf = (names, event) => names.flatMap((n) => hookStatuses(sess(n)?.hookLines)).filter((h) => h.event === event).map((h) => h.status);
  const postFor = (n, text) => star("PostToolUse", (r) => r.session === n && input(r).includes(text)).length > 0;
  const lastOf = (n) => String(sess(n)?.last ?? "");
  // `session` may name several sessions as "a|b" (compaction spans two turns of one thread).
  const out = (id, session, responseId, event, effect, conclusive = () => session.split("|").some(ran)) => {
    const fired = rs.filter((r) => r.responded?.id === responseId);
    const statuses = statusOf(session.split("|"), event);
    // With no observable effect of its own (effect === null), Codex's status line is the only
    // evidence; without one there is nothing to report.
    const noStatus = effect === null && !statuses.length;
    if (!fired.length || !conclusive() || noStatus) {
      items.push({ id, what: `output ${responseId}`, status: "missing", result: !fired.length ? "the hook never returned this response" : noStatus ? "Codex printed no hook status for it, so its handling is unproved" : "the session gave no result to judge by", evidence: fired.map(ev) });
      return;
    }
    const result = statuses.includes("Failed") ? `failed (Codex hook status: ${statuses.join(", ")})` : effect === null ? `hook status: ${statuses.join(", ") || "none printed"}` : `applied: ${effect() ? "yes" : "no"} (hook status: ${statuses.join(", ") || "none printed"})`;
    items.push({ id, what: `output ${responseId}`, status: "observed", result, evidence: fired.map(ev) });
  };
  // additionalContext reaches the model as a message item in the session's own rollout; whether the
  // model repeats the token proves nothing either way. Read from the session's last transcript copy.
  const ctxIn = (session, token) => {
    const copy = all((r) => r.session === session && transcriptOf(r) !== null).at(-1);
    if (!copy) return { state: "unknown", why: "no transcript copy for this session" };
    if (!String(transcriptOf(copy)).trim() && !sessionOk(sess(session))) return { state: "unknown", why: "the session did not complete and its transcript copy is empty" };
    const where = `${fixture(copy.file).replace(/\.json$/, ".transcript.jsonl")}`;
    let elsewhere = 0;
    const lines = String(transcriptOf(copy)).split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes(token)) continue;
      let o; try { o = JSON.parse(lines[i]); } catch { elsewhere = i + 1; continue; }
      const p = o.payload ?? o;
      // Only the message's content counts: a token in its metadata never reached the model.
      const content = Array.isArray(p.content) ? p.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n") : typeof p.content === "string" ? p.content : "";
      if (p.type === "message" && ["developer", "system", "user"].includes(p.role) && content.includes(token)) return { state: "yes", why: `${p.role} message content, line ${i + 1} of ${where}: ${lines[i].slice(0, 160)}` };
      elsewhere = i + 1;
    }
    if (elsewhere) return { state: "unknown", why: `the token appears only outside a message's content, line ${elsewhere} of ${where}` };
    // Absence proves "not applied" only for a session that completed; a failed one may simply have
    // stopped before the injection or the record.
    if (!sessionOk(sess(session))) return { state: "unknown", why: `the session did not complete, so the token's absence from ${where} proves nothing` };
    return { state: "no", why: `the token is nowhere in ${where}` };
  };
  const ctxCase = (id, session, responseId, event, token) => {
    const fired = rs.filter((r) => r.responded?.id === responseId);
    const statuses = statusOf([session], event);
    if (!fired.length) return items.push({ id, what: `output ${responseId}`, status: "missing", result: "the hook never returned this response", evidence: [] });
    const c = ctxIn(session, token);
    const result = c.state === "yes" ? `applied: yes (${c.why})` : c.state === "no" ? `applied: no (${c.why})` : `unknown (${c.why})`;
    items.push({ id, what: `output ${responseId}`, status: "observed", result: `${result}; hook status: ${statuses.join(", ") || "none printed"}`, evidence: fired.map(ev) });
  };
  ctxCase("output.SessionStart.additionalContext", "outputs", "ss-ctx", "SessionStart", "PROBE-SS-4471");
  ctxCase("output.UserPromptSubmit.additionalContext", "outputs", "ups-ctx", "UserPromptSubmit", "PROBE-UPS-5183");
  out("output.PreToolUse.deny", "outputs", "pre-deny", "PreToolUse", () => !postFor("outputs", "probe-deny-me"));
  out("output.PreToolUse.unknown-field-deny", "outputs", "pre-unknown-field", "PreToolUse", () => !postFor("outputs", "probe-unknown-field"));
  ctxCase("output.PostToolUse.additionalContext", "outputs", "post-ctx", "PostToolUse", "PROBE-POST-6620");
  out("output.Stop.block-continues", "stop-block", "stop-block", "Stop", () => continued && lastOf("stop-block").includes("PROBE-STOP-CONTINUED"));
  out("output.Stop.additionalContext-with-block", "stop-block", "stop-block", "Stop", () => lastOf("stop-block").includes("PROBE-STOP-CTX"));
  out("output.Stop.exit2-continues", "stop-exit2", "stop-exit2", "Stop", () => all((r) => r.session === "stop-exit2" && r.event === "Stop").length >= 2 && lastOf("stop-exit2").includes("PROBE-STOP-EXIT2"));
  out("output.SubagentStop.exit2-continues", "resume-subagent", "substop-exit2", "SubagentStop", () => all((r) => r.event === "SubagentStop").length >= 2);
  out("output.PreCompact.systemMessage", "compact|compact-2", "precompact-sysmsg", "PreCompact", null);
  // A blocked prompt has no final message by design: conclusive when Codex printed the hook status.
  out("output.UserPromptSubmit.block", "ups-block", "ups-block", "UserPromptSubmit",
    () => !lastOf("ups-block").includes("probe-should-not-run") && !all((r) => r.session === "ups-block" && (r.event === "PreToolUse" || r.event === "Stop")).length,
    () => statusOf(["ups-block"], "UserPromptSubmit").length > 0);

  // Skills and roles reaching the model's prompt (`codex debug prompt-input`). By ruling, this
  // supports only that narrower claim; the interactive /skills and /agents screens stay owed.
  const pi = String(promptInput);
  push("claims.skill-reaches-prompt", "the plugin skill reaches the model's prompt (codex debug prompt-input)", pi.length > 0, pi.includes("probe-skill") ? "yes" : "no", ["prompt-input.extract.json"], "codex debug prompt-input printed nothing");
  push("claims.role-reaches-prompt", "the installed agent role reaches the model's prompt (codex debug prompt-input)", pi.length > 0, pi.includes("probe-role") ? "yes" : "no", ["prompt-input.extract.json"], "codex debug prompt-input printed nothing");
  for (const [id, what] of [["claims.slash-skills-lists-plugin-skill", "the interactive /skills screen lists the plugin skill"], ["claims.slash-agents-lists-role", "the interactive /agents screen lists the installed role"]]) {
    items.push({ id, what, status: "not captured", result: "not captured: exec cannot run slash commands; owed to the skills and agents live checks (plan U4, U7) or Jo by hand", evidence: [] });
  }
  return items;
}

/**
 * coverage.md, every cell passed through `redact`: a result may quote a transcript line, and
 * anything quoted is subject to the same redaction as the fixtures it came from.
 */
export function renderCoverage(items, { version = "", redact = (t) => t, date = new Date().toISOString() } = {}) {
  const cell = (v) => redact(String(v)).replace(/\|/g, "\\|").replace(/\n/g, " ");
  return redact([
    "# Codex 0.175.0 capture coverage", "",
    `Captured ${date} by plugins/plugin-kit/test/codex-capture/capture.mjs (${version}).`, "",
    "`observed`: the trigger happened and `result` is the finding (`yes`, `no`, `applied: …`, `failed …`); a `no` is a result, not a gap. `missing`: the trigger never happened or the session gave nothing to judge by; `result` says which. Rerun for those.", "",
    "The main turn calls both the probe echo server (which saves each request exactly as Codex sent it) and ctx. Only a ctx call record counts for the transcript item; the probe call is recorded as the MCP record shape alone. `not captured`: this capture cannot reach the item at all; the result says where it is owed.", "",
    "| item | what | status | result | evidence |", "|---|---|---|---|---|",
    ...items.map((i) => `| ${i.id} | ${cell(i.what)} | ${i.status} | ${cell(i.result)} | ${cell([i.evidence].flat().join("; ")).slice(0, 300)} |`), "",
  ].join("\n"));
}
