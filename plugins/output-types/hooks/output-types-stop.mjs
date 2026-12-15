#!/usr/bin/env node
// hooks/output-types-stop.mjs — the output-types plugin's Stop hook: the receipts check. Runs
// under lib/hook-runner.mjs: exit 0 always; a fault is one errors.log line and a systemMessage,
// never a deny or a block.
//
// What it does: reads the finished assistant message (OMP puts it in the payload as
// last_assistant_message; Claude Code requires reading the transcript), finds every `**CLAIM**`
// and `**CITE**` statement, and warns, in one systemMessage, about each one that carries no
// receipt shape (lib/receipts.mjs says what counts): the first 5 named by line, the rest
// counted. Nothing labelled, no transcript, or OUTPUT_TYPES_CHECK=off → no output at all.
//
// Block mode is opt-in. By default it never blocks: `decision: "block"` on Stop re-prompts the
// model and contends with other Stop hooks, and the contract this enforces is the reader's to
// weigh, so the warning is for the person. With `"block": true` in the config file below (and
// OUTPUT_TYPES_BLOCK not `off`), the person has made that choice: a Stop (never a SubagentStop)
// whose final reply has an unreceipted label, or is a zero-label reply long enough on its own,
// gets `{ decision: "block", reason, systemMessage }` once per turn. No block, the warning
// instead, when stop_hook_active is true, when there is no stable turn key (prompt_id, else the
// transcript's turn opener uuid; lib/block.mjs), or when this turn's `stop` claim already exists.
// A claim or blocks.log line that cannot be written fails open: an errors.log line and a systemMessage starting
// `output-types Stop failed open: could not record the block`. A block skips the judge stage;
// judge verdicts never block.
//
// The judge stage runs only when `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` has
// `"judge": true` and a judge command resolves (lib/judge.mjs: OUTPUT_TYPES_JUDGE_BIN →
// judgeCommand in that file → ~/.config/judge/config.json → i-have-audhd's profile): one call per
// statement that passed the mechanical stage, asking whether the receipt licenses the sentence.
// A fail or an unreadable verdict joins the same warning; a dispatch error is one line in
// ${XDG_STATE_HOME:-~/.local/state}/output-types/skipped.log and the check goes on. Judge on but
// no command resolved (none configured, or the shared judge file malformed) is one skipped.log
// line naming which.
//
// How it fails: stdin not JSON, a thrown error, or no answer at the deadline → the runner logs it
// to ${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log and allows. The deadline is the
// runner's 4 s on the mechanical path; with the judge on it is JUDGE_DEADLINE_MS (55 s, inside the
// 60 s hooks.json timeout), and every judge call is clamped to what is left of it, counted from
// the runner's own start (HOOK_RUNNER_STARTED_AT_MS, set before stdin is read), so a stdin that
// arrives late eats the judge's budget, not the warning's, and a judge that hangs is killed by its
// own timer before the runner's fires. Should the runner's fire first anyway, it kills the judge's
// process group as it exits (lib/judge.mjs registers it). A transcript that is missing,
// unreadable, or has no assistant text is "nothing to check" and returns null.
//
// handle() runs on a worker thread: it returns a plain object or null, never writes stdout or
// exits, and passes env to the judge's spawn explicitly.

import { DEADLINE_MS, invokedDirectly, logError, runHook } from "../lib/hook-runner.mjs";
import { blocksLogPath, claimTurn, recordBlock, sessionKey, turnKey } from "../lib/block.mjs";
import {
  HOOK_FILE,
  blockEnabled,
  commandsNamed,
  extractStatements,
  hasFileLine,
  judgeEnabled,
  judgeFor,
  judgeStage,
  logSkipped,
  missingReceipt,
  nameOf,
  noJudgeReason,
  receiptCalls,
  RECORD_MAX_CALLS,
  RECORD_MAX_CHARS,
  renderBlock,
  renderBlockNotice,
  renderRecordParts,
  renderWarning,
  renderZeroLabel,
  skippedLogPath,
  urlsNamed,
  zeroLabelConfig,
} from "../lib/receipts.mjs";
import { bandReplies, handbackMessage, lastAssistantText, readSession, toolCallsOf, turnToolCalls } from "../lib/transcript.mjs";
import { codexRunOptions, harnessOf, toolHistory } from "../lib/harness.mjs";

export const JUDGE_DEADLINE_MS = 55_000;

/**
 * The finished assistant text: the payload's last_assistant_message, else the transcript's last
 * assistant text entry; "" when neither. The transcript is read through lib/transcript.mjs, so only
 * its last TAIL_BYTES are touched, with sidechain entries dropped as on Stop.
 */
export function extractText(payload) {
  if (!payload || typeof payload !== "object") return "";
  const direct = payload.last_assistant_message;
  if (typeof direct === "string" && direct.trim()) return direct;
  const session = readSession(typeof payload.transcript_path === "string" ? payload.transcript_path : "", { skipSidechain: true });
  return session ? lastAssistantText(session.entries) : "";
}

const isOff = (env) => String(env.OUTPUT_TYPES_CHECK || "").toLowerCase() === "off";

/** The runner's start (HOOK_RUNNER_STARTED_AT_MS) when it is a time not in the future, else now. */
function runnerStart(env) {
  const now = Date.now();
  const t = Number(env.HOOK_RUNNER_STARTED_AT_MS);
  return Number.isFinite(t) && t > 0 && t <= now ? t : now;
}

export const SUBAGENT_HOOK_FILE = "hooks/output-types-subagent-stop.mjs";

/**
 * Where this event's report and evidence live.
 *   Stop:         { event: "Stop", transcript: input.transcript_path, skipSidechain: true, who: null }
 *   SubagentStop: { event: "SubagentStop", transcript: input.agent_transcript_path, skipSidechain: false,
 *                   who: { agentType: String(input.agent_type ?? "") } }
 * `hook` is the file skipped.log lines name.
 */
export function sourceFor(input) {
  const str = (v) => (typeof v === "string" ? v : "");
  if (input?.hook_event_name === "SubagentStop") {
    return { event: "SubagentStop", transcript: str(input.agent_transcript_path), skipSidechain: false, who: { agentType: String(input.agent_type ?? "") }, hook: SUBAGENT_HOOK_FILE };
  }
  return { event: "Stop", transcript: str(input?.transcript_path), skipSidechain: true, who: null, hook: HOOK_FILE };
}

/**
 * The report to check on SubagentStop: the delivered SubagentHandback message when the agent
 * transcript has one after the turn start (last_assistant_message is then only the closing text);
 * else input.last_assistant_message; else the last assistant text in the agent transcript; "" when none.
 */
export function extractReport(input, session) {
  const handback = session ? handbackMessage(session) : "";
  if (handback) return handback;
  const direct = input?.last_assistant_message;
  if (typeof direct === "string" && direct.trim()) return direct;
  return session ? lastAssistantText(session.entries) : "";
}

const resolve = (session) => (typeof session === "function" ? session() : session);

/**
 * Codex: the session turnToolCalls and withRecords read, built from output-types' Codex tool log
 * (lib/harness.mjs; hooks/codex-tool-log.mjs records it) in place of the transcript, which on
 * Codex holds no tool_use rows (plan U5, v6). Each recorded call is an assistant tool_use plus a
 * user tool_result carrying its response; the calls of turn `turnId` follow one synthetic turn
 * opener, so the current turn is exactly that turn's calls. `whole` is true: the log is the whole
 * session. Null when there is no log.
 */
export function codexSession(sessionId, turnId, env = process.env) {
  const calls = toolHistory("output-types", sessionId, { env });
  if (calls === null) return null;
  const entries = [];
  const add = (c) => {
    const input = c.tool_input && typeof c.tool_input === "object" ? c.tool_input : {};
    entries.push({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: c.tool_use_id, name: c.tool_name, input }] } });
    entries.push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: c.tool_use_id, content: c.response_text, is_error: false }] } });
  };
  for (const c of calls) if (c.turn_id !== turnId) add(c);
  entries.push({ type: "user", message: { role: "user", content: "(turn)" } });
  for (const c of calls) if (c.turn_id === turnId) add(c);
  return { entries, whole: true };
}

/**
 * The zero-label rule: { systemMessage } or null. Null unless the rule is not off; on Stop,
 * text.trim().length >= minChars (SubagentStop has no character floor: a subagent's report stands in
 * for its work); a transcript was readable; and the current turn's tool-call count, with the ignore
 * list applied, is >= minToolCalls. On SubagentStop it is also null when agent_type is "" (Claude
 * Code's internal agents). `session` is a session or a function that reads one, called only when
 * the cheaper checks pass.
 */
export function zeroLabel(text, session, { env = process.env, who = null } = {}) {
  const zero = zeroLabelCount(text, session, { env, who });
  return zero ? { systemMessage: renderZeroLabel({ count: zero.count, boundaryFound: zero.boundaryFound, who }) } : null;
}

/** The zero-label rule's numbers, { count, boundaryFound, minChars }, when it fires (as zeroLabel); else null. */
export function zeroLabelCount(text, session, { env = process.env, who = null } = {}) {
  const config = zeroLabelConfig(env);
  if (config.off) return null;
  if (who && !who.agentType) return null;
  if (!who && String(text ?? "").trim().length < config.minChars) return null;
  const s = resolve(session);
  if (!s) return null;
  const { count, boundaryFound } = turnToolCalls(s, { ignore: config.ignore });
  if (count < config.minToolCalls) return null;
  return { count, boundaryFound, minChars: config.minChars };
}

/**
 * Block mode's one bounce per turn, asked only when the final reply has a blocking finding:
 *   { block }   the Stop output to return (the `stop` claim was created and blocks.log written);
 *   { failed }  the claim or the blocks.log line could not be written: a failed-open line for the
 *               systemMessage (a claim already made stays, so the turn is not blocked later);
 *   {}          no block: stop_hook_active, no turn key, or this turn was already blocked.
 * `what` is { findings } or { zero: { count, boundaryFound, chars } }.
 */
export function blockGate(input, session, what, { env = process.env } = {}) {
  if (input?.stop_hook_active === true) return {};
  const key = turnKey(input, session);
  if (!key) return {};
  const sk = sessionKey(input);
  const claim = claimTurn(env, { sessionKey: sk, turnKey: key, kind: "stop" });
  if (claim === "spent") return {};
  if (claim !== "claimed") {
    const failed = `output-types Stop failed open: could not record the block (${claim.error}), so this stop was allowed`;
    logError("output-types", "Stop", failed, env);
    return { failed };
  }
  const n = what.findings?.length ?? 0;
  if (!recordBlock(env, `Stop blocked session=${sk} turn=${key} findings=${n} zeroLabel=${Boolean(what.zero)}`)) {
    // An unrecorded block is not given (AGENTS.md item 6). The claim stays, so this turn is not blocked later either.
    const failed = `output-types Stop failed open: could not record the block in blocks.log (${blocksLogPath(env)}), so this stop was allowed`;
    logError("output-types", "Stop", failed, env);
    return { failed };
  }
  return { block: { decision: "block", reason: renderBlock({ ...what, env }), systemMessage: renderBlockNotice({ ...what, env }) } };
}

/** A call as a skipped.log line names it: its command, whitespace folded and cut at 200 characters, or its URL. */
const callName = (call) => {
  const what = String(call.name === "WebFetch" ? call.input?.url : call.input?.command).replace(/\s+/g, " ").trim();
  return `\`${what.length > 200 ? `${what.slice(0, 200)}…` : what}\``;
};

/**
 * The receipted statements to put to the judge, each with its session record: a statement that names
 * a command or URL gets the matching completed Bash or WebFetch calls from the transcript window
 * (the whole window: a receipt may come from earlier in the session). Not judged, one skipped.log
 * line each and nothing for the person: the newest matching call has no captured result; or the
 * statement names a command or a URL, nothing matched (or no transcript was readable), and it has
 * no absolute file:line either; or some of its commands or URLs matched, others did not, and it has
 * no absolute file:line (the log line names each one that matched nothing); or the record's cap of
 * RECORD_MAX_CALLS calls or RECORD_MAX_CHARS characters left a matched call out, and it has no
 * absolute file:line (the log line names each call left out and the cap). With a file:line the
 * statement is judged and the record's last lines say what was left out.
 * A skipped.log line that could not be written is pushed onto `unlogged` instead, for the caller to surface.
 */
export function withRecords(receipted, session, { env = process.env, hook = HOOK_FILE, unlogged = [] } = {}) {
  const out = [];
  let calls;
  const skip = (s, why) => {
    const line = `${nameOf(s)} judge not run: ${why}`;
    if (!logSkipped(line, env, new Date(), hook)) unlogged.push(line);
  };
  for (const s of receipted) {
    if (!commandsNamed(s.text).length && !urlsNamed(s.text).length) {
      out.push(s);
      continue;
    }
    const unmatched = (why) => (hasFileLine(s) ? out.push(s) : skip(s, why));
    if (calls === undefined) {
      const ses = resolve(session);
      calls = ses ? toolCallsOf(ses.entries) : null;
    }
    if (!calls) {
      unmatched("no transcript was readable to match its command or URL against");
      continue;
    }
    const { matched, pending, missing, dropped } = receiptCalls(s, calls);
    if (pending.length) {
      skip(s, `evidence unavailable: newest matching ${pending[0]} call has no captured result`);
      continue;
    }
    const { text: record, omitted } = renderRecordParts(matched, { capped: dropped.length });
    // Some candidates matched and some did not, or a cap left matched calls out of the record: the
    // same rule as nothing matching (judged only on a file:line), so a partial record never stands
    // in for the whole receipt.
    const gaps = [];
    if (missing.length) gaps.push(`no Bash or WebFetch call in the last 16 MiB of the transcript matches ${missing.map((m) => `\`${m}\``).join(", ")} (it may have run in a subagent or an earlier session)`);
    if (dropped.length) gaps.push(`the record holds at most ${RECORD_MAX_CALLS} tool calls and left out ${dropped.map(callName).join(", ")}`);
    if (omitted.length) gaps.push(`the record holds at most ${RECORD_MAX_CHARS} characters and left out ${omitted.map(callName).join(", ")}`);
    if (record && gaps.length) {
      if (hasFileLine(s)) out.push({ ...s, record });
      else skip(s, `the session record is incomplete: ${gaps.join("; ")}`);
    } else if (record) out.push({ ...s, record });
    else unmatched("no Bash or WebFetch call in the last 16 MiB of the transcript matches its command or URL (it may have run in a subagent or an earlier session)");
  }
  return out;
}

/**
 * @param {object} input  the Stop or SubagentStop payload
 * @returns {Promise<object|null>}  { systemMessage } naming the unreceipted statements, or the zero-label line, or null
 */
export async function handle(input, { env = process.env, startedAt = runnerStart(env), budgetMs = null, run } = {}) {
  if (isOff(env)) return null;
  const src = sourceFor(input);
  // One bounded read, on demand: a short labelled reply that carries its own text costs nothing.
  // On Codex the tool calls come from the Codex tool log, never Codex's transcript (codexSession).
  const codex = harnessOf(env) === "codex";
  let raw;
  const readRaw = () => {
    if (raw !== undefined) return raw;
    if (codex) return (raw = typeof input?.session_id === "string" ? codexSession(input.session_id, input.turn_id, env) : null);
    return (raw = src.transcript ? readSession(src.transcript, { skipSidechain: false }) : null);
  };
  const session = () => {
    const r = readRaw();
    return r && src.skipSidechain ? { entries: r.entries.filter((e) => e.isSidechain !== true), whole: r.whole } : r;
  };
  let text;
  if (src.event === "SubagentStop") text = extractReport(input, session());
  else {
    const direct = input?.last_assistant_message;
    // The fallback report comes from the Stop-filtered session: a trailing sidechain entry is not the parent's reply.
    text = typeof direct === "string" && direct.trim() ? direct : session() ? lastAssistantText(session().entries) : "";
  }
  // On Stop, this turn's posted Band replies are checked too (under Band the report lives there).
  // They were posted already, so their findings only ever warn. No Band call → exactly 0.3.3.
  const band = src.event === "Stop" && session() ? bandReplies(session()) : [];
  if (!text && !band.length) return null;
  const finalStatements = text ? extractStatements(text) : [];
  const statements = [...finalStatements, ...band.flatMap((b, i) => extractStatements(b.text).map((s) => ({ ...s, source: `${b.tool} #${b.n}`, part: i + 1 })))];
  // Block mode applies on Stop only, to the final reply's mechanical findings (lib/block.mjs).
  const blocking = src.event === "Stop" && blockEnabled(env);
  const failedOpen = [];
  // The final reply's own zero-label condition, judged on its own labels and length, whatever the
  // posted Band replies carry: an unlabeled long final reply after tool work blocks even when a
  // Band reply has labels. Warn mode below is unchanged (it looks at every part together).
  if (blocking && !finalStatements.length) {
    const own = zeroLabelCount(text, session, { env, who: src.who });
    if (own) {
      const gate = blockGate(input, session, { zero: { count: own.count, boundaryFound: own.boundaryFound, chars: text.trim().length } }, { env });
      if (gate.block) return gate.block;
      if (gate.failed) failedOpen.push(gate.failed);
    }
  }
  if (!statements.length) {
    const combined = [text, ...band.map((b) => b.text)].filter(Boolean).join("\n\n");
    const zero = zeroLabelCount(combined, session, { env, who: src.who });
    if (!zero) return null;
    const warning = renderZeroLabel({ count: zero.count, boundaryFound: zero.boundaryFound, who: src.who });
    // Any block was decided above on the final reply alone: Band text pushing it over only warns.
    return { systemMessage: [...failedOpen, warning].join("\n") };
  }
  const findings = [];
  const receipted = [];
  const unlogged = [];
  for (const s of statements) {
    const why = missingReceipt(s);
    if (why) findings.push({ statement: s, why });
    else receipted.push(s);
  }
  const finalFindings = findings.filter((f) => !f.statement.source);
  if (blocking && finalFindings.length) {
    // Before the judge: a block is decided on the final reply's mechanical findings alone, on the 4 s path.
    const gate = blockGate(input, session, { findings: finalFindings }, { env });
    if (gate.block) return gate.block;
    if (gate.failed) failedOpen.push(gate.failed);
  }
  if (receipted.length && judgeEnabled(env)) {
    const judge = judgeFor(env);
    // Under the runner the budget is the runner's own deadline (HOOK_RUNNER_DEADLINE_MS);
    // OUTPUT_TYPES_STOP_DEADLINE_MS is for tests: the runner's deadline and the judge budget follow it together.
    const budget = budgetMs ?? (Number(env.HOOK_RUNNER_DEADLINE_MS) || Number(env.OUTPUT_TYPES_STOP_DEADLINE_MS) || JUDGE_DEADLINE_MS);
    if (judge) {
      const toJudge = withRecords(receipted, session, { env, hook: src.hook, unlogged });
      findings.push(...(await judgeStage(toJudge, judge, { env, startedAt, budgetMs: budget, run, hook: src.hook, unlogged })));
    } else {
      const reason = noJudgeReason(env);
      if (!logSkipped(reason, env, new Date(), src.hook)) unlogged.push(reason);
    }
  }
  findings.sort((a, b) => (a.statement.part ?? 0) - (b.statement.part ?? 0) || a.statement.line - b.statement.line);
  // A skip that skipped.log could not hold is the runner's failed-open case: one errors.log line
  // (which may fail too, in the same directory) and a systemMessage carrying the reasons themselves.
  const failed = unlogged.length ? `skipped.log could not be written (${skippedLogPath(env)}); ${unlogged.length} skip line${unlogged.length === 1 ? "" : "s"} not recorded: ${unlogged.join("; ")}` : null;
  if (failed) logError("output-types", src.event, failed, env);
  const message = [...failedOpen, failed && `output-types ${src.event} failed open: ${failed}`, renderWarning(findings)].filter(Boolean).join("\n");
  return message ? { systemMessage: message } : null;
}

if (invokedDirectly(import.meta.url)) {
  // The deadline is chosen before stdin is read: a config read is cheap, and the runner's timer
  // must be running before anything that can hang.
  const deadlineMs = Number(process.env.OUTPUT_TYPES_STOP_DEADLINE_MS) || (judgeEnabled(process.env) ? JUDGE_DEADLINE_MS : DEADLINE_MS);
  runHook("Stop", import.meta.url, { plugin: "output-types", quiet: false, deadlineMs, ...codexRunOptions("Stop") });
}
