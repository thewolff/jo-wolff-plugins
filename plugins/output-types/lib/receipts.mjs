// receipts.mjs — the receipts check behind hooks/output-types-stop.mjs: every labelled statement
// in a finished message, whether each carries a receipt shape, the warning that names the ones
// that do not, and the optional judge pass over the ones that do. Pure except for the two log
// appends and the config read, each a named function, so the hook test can drive every branch.
//
// WHAT COUNTS AS A LABEL
//   `**CLAIM**` or `**CITE**` in markdown bold. A block label starts a line (after any list marker
//   or `>` quote marker: `- **CLAIM**`, `1. **CITE**`, `> **CLAIM**`), or is followed by a colon or
//   the end of its line wherever it sits (`Result **CLAIM**: …`). A parenthesised qualifier or a
//   trailing colon inside the bold is allowed (`**CLAIM (partial)**`, `**CITE:**`). A bold label
//   inside a sentence is an inline label ("The hook never blocks (**CLAIM**), …"), unless it is
//   only mentioned: joined to another label by and/or/a comma/a slash ("**CLAIM** and **CITE**
//   are the two labels"), quoted or in code, or followed by a word about it (label, labels,
//   means, is, are, and, or, needs, requires). Prose that mentions CLAIM unbolded is not a label,
//   and neither is anything inside a fenced code block: a fence (at any indentation) is masked
//   before labels are looked for, so a quoted example of the contract never warns about itself.
//
// WHAT THE STATEMENT IS
//   For an inline label: its enclosing sentence (from the previous `.`/`!`/`?` or the line's
//   start to the next one or the line's end) plus the following line, unless that line is blank
//   or holds a label of its own. For a block label: the text after the label up to the next
//   block label, a heading, a horizontal rule, an HTML
//   comment, a line that is only bold text (a section label), or a blank line, whichever comes
//   first, except that a blank line followed by a fence does not end it (a fenced command and
//   its output under the sentence is the receipt and belongs to the statement), and nothing
//   inside a fence ends it, blank lines in a command's output included. An unlabeled line
//   that follows the sentence with no break is part of it too, which only ever hides a missing
//   receipt, never invents one.
//
// WHAT COUNTS AS A RECEIPT SHAPE (the mechanical stage, deterministic)
//   CLAIM: an absolute `/`-rooted `file:line` or `file:line-line`, or "line N of /abs/path" /
//   "lines N-M of /abs/path" (a relative or `~/` path is not one); or a command and what it
//   gave, written as one of
//     - a fenced block holding the command and its output (two or more non-empty lines), or a
//       fenced command plus a result phrase (`→`, exit, returned, printed, output, pass, …);
//     - a command with `→ output` or `-> output` after it on the same line or opening the next
//       line, where the command is a bare `$ cmd` at the line start, or inline code that opens
//       with `$ ` or has a space inside (`npm run lint` → exit 0).
//   Inline code next to a result word is not a receipt, and neither is a symbol in code before
//   an arrow: "`resolveJudgeCommand` returns null" and "`handle()` -> null" name a symbol, they
//   do not show a command being run.
//   CITE: an `http(s)://` URL, or the words test/tested/ran/run with a command in code.
//   The shape is checked, not the content: a path that does not exist still passes here; that is
//   the judge stage's question, and the person's.
//
// THE JUDGE STAGE, OFF BY DEFAULT
//   When `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` has `"judge": true` and
//   lib/judge.mjs resolves a command (env OUTPUT_TYPES_JUDGE_BIN → `judgeCommand` in that same
//   file → the shared judge file → i-have-audhd's profile), each statement that passed the
//   mechanical stage is put to the judge once: does the receipt license what the sentence says.
//   `fail` and any answer that is neither pass nor fail join the same warning, with the judge's
//   reason when it gave one; a dispatch error
//   (timeout, non-zero, unparseable, could not start) is one line in skipped.log, naming the
//   source that supplied the command, and the check goes on. Every call's timeout is clamped to
//   what is left of the hook's deadline, so a slow judge never makes the hook late.
//
// BLOCK MODE, OFF BY DEFAULT
//   `"block": true` in the same config file (and OUTPUT_TYPES_BLOCK not `off`) makes the Stop hook
//   block once per turn on the final reply's mechanical findings, and the Band reply gate
//   (hooks/output-types-band-reply-gate.mjs) deny one failing reply per turn. This module owns the
//   switch and the three texts (renderBlock, renderBlockNotice, renderReplyDeny); lib/block.mjs
//   owns the turn key and the once-per-turn claim. Judge verdicts never block.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stateDir } from "./core.mjs";
import { isJudgeError, lookedIn, readSharedConfig, resolveJudgeCommand, runJudge } from "./judge.mjs";
import { DEFAULT_IGNORE_TOOLS } from "./transcript.mjs";

export const HOOK_FILE = "hooks/output-types-stop.mjs";
export const JUDGE_ENV_VAR = "OUTPUT_TYPES_JUDGE_BIN";
/** How many unreceipted lines the warning names before "+N more". */
export const WARNING_CAP = 5;
/** How long a statement is quoted in the warning. */
const QUOTE_CHARS = 80;

// ─── labels and statements ──────────────────────────────────────────────────────────────

const LABEL_RE = /\*\*(CLAIM|CITE)(?:[ \t]*\([^)\n]*\))?:?\*\*/g;
/** What may precede a label at the start of its line: indentation, list markers, quote markers. */
const LINE_LEAD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*$/;
/** A heading, an HTML comment, a horizontal rule, a line that is only bold text, or a blank line not followed by a fence (the receipt's usual place). */
const BLOCK_END = /\n#{1,6} |\n[ \t]*<!--|\n-{3,}[ \t]*(?=\n|$)|\n[ \t]*\*\*[^*\n]+\*\*:?[ \t]*(?=\n|$)|\n[ \t]*\n(?![ \t]*(?:`{3,}|~{3,}))/g;
/** A fenced block, opening fence at a line start (indentation allowed), to its closing fence or the end of the text (no `m` flag: `$` is the end of the text). */
const FENCE_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/g;

const FENCE_LINE = /^[ \t]*(?:`{3,}|~{3,})/;

/**
 * `text` with the inside of every fenced block replaced by `x` of the same length (newlines and
 * the fence lines themselves kept), so offsets and line numbers hold, no label inside a fence is
 * seen, and a fence opener is still there for the block-end rule to look at. An empty line inside
 * a fence stays empty (it has nothing to replace without moving offsets); extractStatements skips
 * a block end that falls inside a fence instead.
 */
export function maskFences(text) {
  return text.replace(FENCE_RE, (block) =>
    block
      .split("\n")
      .map((l) => (FENCE_LINE.test(l) ? l : l.replace(/./g, "x")))
      .join("\n"),
  );
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** A label match leads a block statement when it starts its line (after list or quote markers) or is followed by a colon or its line's end. */
function isBlockLabel(masked, m) {
  const lineStart = masked.lastIndexOf("\n", m.index - 1) + 1;
  if (LINE_LEAD.test(masked.slice(lineStart, m.index))) return true;
  if (m[0].endsWith(":**")) return true;
  return /^[ \t]*(?::|\n|$)/.test(masked.slice(m.index + m[0].length));
}

/** The text between two labels that joins them into a list: `and`, `or`, a comma, a slash. */
const JOINER = /^[ \t]*(?:,[ \t]*(?:and|or)?|and|or|\/)[ \t]*$/i;
/** A word right after a label that makes the label the subject of the sentence, not its tag. */
const MENTION_AFTER = /^[ \t]*(?:labels?|labelled|means|is|are|and|or|needs?|requires)\b/i;
const QUOTE_BEFORE = /[`"'“‘]$/;
const QUOTE_AFTER = /^[`"'”’]/;

/**
 * A label inside a sentence is a mention, not a statement's tag, when it is joined to a neighbouring
 * label by and/or/comma/slash ("**CLAIM** and **CITE**"), quoted or in code, or followed by a word
 * that talks about it (label, means, is, needs, …). `all` is every label match, in order.
 */
function isMention(masked, all, i) {
  const m = all[i];
  const end = m.index + m[0].length;
  const prev = all[i - 1];
  const next = all[i + 1];
  if (prev && JOINER.test(masked.slice(prev.index + prev[0].length, m.index))) return true;
  if (next && JOINER.test(masked.slice(end, next.index))) return true;
  if (QUOTE_BEFORE.test(masked.slice(0, m.index)) || QUOTE_AFTER.test(masked.slice(end))) return true;
  return MENTION_AFTER.test(masked.slice(end));
}

const LINE_MARKERS = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*/;
const HAS_LABEL = new RegExp(LABEL_RE.source);

/**
 * An inline label's statement: its enclosing sentence (from the previous `.`/`!`/`?` or the line's
 * start to the next one or the line's end), plus the following line when it is not blank and holds
 * no label of its own, so a receipt written under the sentence still counts.
 */
function inlineStatement(text, masked, m) {
  const lineStart = masked.lastIndexOf("\n", m.index - 1) + 1;
  const nl = masked.indexOf("\n", m.index);
  const lineEnd = nl < 0 ? masked.length : nl;
  let start = lineStart;
  for (const e of masked.slice(lineStart, m.index).matchAll(/[.!?](?=\s)/g)) start = lineStart + e.index + 1;
  const after = m.index + m[0].length;
  const stop = masked.slice(after, lineEnd).search(/[.!?](?=\s|$)/);
  const end = stop < 0 ? lineEnd : after + stop + 1;
  let body = text.slice(start, end).replace(LINE_MARKERS, "").trim();
  if (lineEnd < masked.length) {
    const nextNl = masked.indexOf("\n", lineEnd + 1);
    const nextEnd = nextNl < 0 ? masked.length : nextNl;
    const following = masked.slice(lineEnd + 1, nextEnd);
    if (following.trim() && !HAS_LABEL.test(following)) body += "\n" + text.slice(lineEnd + 1, nextEnd);
  }
  return body;
}

/** The first block end in masked[start, next) that is not inside a fence span, as an index; `next` when none. */
function blockEnd(masked, start, next, fences) {
  const segment = masked.slice(start, next);
  BLOCK_END.lastIndex = 0;
  let m;
  while ((m = BLOCK_END.exec(segment))) {
    const at = start + m.index;
    const fence = fences.find(([a, b]) => at >= a && at < b);
    if (!fence) return at;
    BLOCK_END.lastIndex = Math.max(m.index + 1, fence[1] - start);
  }
  return next;
}

/**
 * Every labelled statement in `md`, in order: { label: "CLAIM"|"CITE", line, text }.
 * `text` is the statement with its receipt, as written (fences included). A block label's text
 * follows it; an inline label's text is its enclosing sentence and the line after it.
 */
export function extractStatements(md) {
  const text = String(md ?? "").replace(/\r\n/g, "\n");
  const masked = maskFences(text);
  const fences = [...text.matchAll(FENCE_RE)].map((f) => [f.index, f.index + f[0].length]);
  const all = [...masked.matchAll(LABEL_RE)];
  const kinds = all.map((m, i) => (isBlockLabel(masked, m) ? "block" : isMention(masked, all, i) ? null : "inline"));
  const blocks = all.filter((_, i) => kinds[i] === "block");
  const out = [];
  all.forEach((m, i) => {
    if (!kinds[i]) return;
    let body;
    if (kinds[i] === "inline") body = inlineStatement(text, masked, m);
    else {
      const start = m.index + m[0].length;
      const following = blocks[blocks.indexOf(m) + 1];
      let next = following ? following.index : text.length;
      // A next label after a lead-in starts its own statement at its line: what precedes it on
      // that line (a list marker, a lead-in) belongs to neither.
      if (following) {
        const lineStart = text.lastIndexOf("\n", next - 1) + 1;
        if (lineStart > start && masked.slice(lineStart, next).trim()) next = lineStart;
      }
      const end = blockEnd(masked, start, next, fences);
      body = text.slice(start, end).replace(/^[ \t]*[:—–-]?[ \t]*/, "").trim();
    }
    if (body) out.push({ label: m[1], line: lineOf(text, m.index), text: body });
  });
  return out;
}

// ─── the mechanical stage ───────────────────────────────────────────────────────────────

const ABS_FILE_LINE = /(?<![\w.~])\/(?:[\w.@+~\-]+\/)*[\w.@+~\-]+:\d+(?:[-–]\d+)?(?!\d)/;
/** "line N of /abs/path" or "lines N-M of /abs/path", the path optionally in backticks: the same receipt as `/abs/path:N`. */
const LINE_OF_FILE = /\blines?[ \t]+\d+(?:[ \t]*[-–][ \t]*\d+)?[ \t]+of[ \t]+`?\/(?:[\w.@+~\-]+\/)*[\w.@+~\-]+/i;
/** True when `text` carries an absolute file and line, in either form. */
const fileLineIn = (text) => ABS_FILE_LINE.test(text) || LINE_OF_FILE.test(text);
const CODE = /`[^`\n]+`|^[ \t]*(?:`{3,}|~{3,})/m;
const RESULT = /→|->|\bexit(?:ed|s)?\b|\bstatus\b|\breturn(?:ed|s)?\b|\bprint(?:ed|s)?\b|\boutput\b|\bresult(?:ed|s)?\b|\bpass(?:ed|es|ing)?\b|\bfail(?:ed|s|ing|ures?)?\b|\bgreen\b|\bok\b|\bshow(?:ed|s)?\b|\breport(?:ed|s)?\b|\bprinted\b/i;
/** A bare `$ cmd` after the line's indentation and list or quote markers. */
const DOLLAR_LEAD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*\$ \S/;
/** Inline code spans, paired left to right. */
const CODE_SPAN = /`([^`\n]+)`/g;
/** A line that opens with `→ output` or `-> output` (after indentation and list or quote markers). */
const ARROW_LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*`?(?:→|->)/;
const ARROW = /→|->/;
const URL = /\bhttps?:\/\/\S+/;
const TESTED = /\b(?:test(?:ed|s)?|ran|run)\b/i;

/** The fenced blocks in `text`: { lines } with the non-empty lines between the fences. */
function fencesIn(text) {
  return [...text.matchAll(FENCE_RE)].map((m) => ({ lines: m[0].replace(/^\n/, "").split("\n").slice(1, -1).filter((l) => l.trim()) }));
}

/**
 * The command on `line`, or null when there is none: { end, bare }. A command is a bare `$ cmd` at
 * the line's start (`bare`: the whole rest of the line is the command, its arguments included), or
 * an inline code span that opens with `$ ` or has a space inside (`npm run lint`), ending at the
 * span's close; a span without one (`handle()`, `resolveJudgeCommand`) names a symbol, not a command run.
 */
function commandOn(line) {
  const bare = DOLLAR_LEAD.exec(line);
  if (bare) return { start: bare[0].length - 3, end: bare[0].length, bare: true };
  for (const m of line.matchAll(CODE_SPAN)) {
    if (/^\$ \S/.test(m[1]) || /\S[ \t]+\S/.test(m[1])) return { start: m.index, end: m.index + m[0].length, bare: false };
  }
  return null;
}

/**
 * `s` with the inside of every code span, then of every double-quoted string (straight or curly),
 * replaced by `x` of the same length, the delimiters kept. An output word, an arrow, a colon or a
 * sentence end inside quoted text is then not seen, and OUTPUT_ITEM still finds each quoted item.
 */
function maskQuoted(s) {
  const inner = (m) => m[0] + "x".repeat(m.length - 2) + m.at(-1);
  return s.replace(CODE_SPAN, inner).replace(/"[^"\n]+"|“[^”\n]+”/g, inner);
}

/** `masked` up to its first sentence end (`.`, `!` or `?` before whitespace or the end): the command's own sentence. */
function ownSentence(masked) {
  const stop = masked.search(/[.!?](?=\s|$)/);
  return stop < 0 ? masked : masked.slice(0, stop);
}

/** `masked` after its last sentence end: the part of the command's own sentence that comes before it. */
function sentenceTail(masked) {
  let start = 0;
  for (const m of masked.matchAll(/[.!?](?=\s)/g)) start = m.index + 1;
  return masked.slice(start);
}

/** True when `re` matches the command's sentence `rest` with no modal or expectation word before the match. */
function observed(rest, re) {
  const m = re.exec(rest);
  return m !== null && !MODAL.test(rest.slice(0, m.index));
}

/**
 * True when a line holds a command followed by its output: `→`/`->` after it on the same line or
 * opening the next one; an output word later in the command's sentence with the output quoted in
 * code or in double quotes after it, words allowed between (`` `npm test` printed the count, `tests 134` ``);
 * "printed nothing", "exited N" or, right after an observation word, "no output" or "exit code N"
 * in the command's sentence; or a next line whose `Output:` or `Result:` value opens with quoted
 * output or a (signed) number; or output as a bulleted list (`- x`, `* x`) on the next line, after
 * an output word and a closing colon in the command's sentence or after a bare `Output:`/`Result:` line.
 * An output word with unquoted output is not enough. Everything on the command's line is read with
 * code spans and quoted strings masked (maskQuoted) and cut to the command's own sentence, so a word
 * inside quoted text or in another sentence never counts. One guard covers every branch: the
 * command's sentence is a description, not a result, when it has a modal or an expectation (MODAL)
 * or an attribution (ATTRIBUTED) before the command, an attribution after it, or, for output on the
 * same line, a modal before that output; for output on the next line, a modal anywhere after the
 * command ("`npm test` should return:" then "Output: `ok`"). A bare `$ cmd` line is the command to
 * its end: its own arguments are never read as a result or as a modal, so only an arrow outside
 * quotes or the next line can give its output.
 */
function commandPair(text) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const cmd = commandOn(lines[i]);
    if (!cmd) continue;
    const next = i + 1 < lines.length ? lines[i + 1] : null;
    const before = sentenceTail(maskQuoted(lines[i].slice(0, cmd.start)));
    if (MODAL.test(before) || ATTRIBUTED.test(before)) continue;
    const masked = cmd.bare ? "" : maskQuoted(lines[i].slice(cmd.end));
    const rest = ownSentence(masked);
    if (ATTRIBUTED.test(rest)) continue;
    if (cmd.bare) {
      if (ARROW.test(maskQuoted(lines[i].slice(cmd.end)))) return true;
    } else {
      if ([ARROW, LATER_OUTPUT, NO_OUTPUT].some((re) => observed(rest, re))) return true;
    }
    // Output on the next line: nothing in the command's sentence may make it an expectation.
    if (MODAL.test(rest) || next === null) continue;
    if (ARROW_LINE.test(next) || OUTPUT_LINE.test(next)) return true;
    // A bulleted list on the next line, after an output word and a closing colon ending the
    // command's line in its own sentence, or after a bare `Output:`/`Result:` line.
    if (!cmd.bare && rest === masked && LIST_OUTPUT_LEAD.test(rest) && LIST_ITEM.test(next)) return true;
    if (i + 2 < lines.length && OUTPUT_LIST_LINE.test(next) && LIST_ITEM.test(lines[i + 2])) return true;
  }
  return false;
}

export const NEEDS = Object.freeze({
  CLAIM: "needs an absolute file:line, or the command and its result",
  CITE: "needs the URL fetched, or the test run with its command",
});

/** null when the statement carries a receipt shape for its label; otherwise what it needs. */
export function missingReceipt({ label, text }) {
  if (label === "CLAIM") {
    if (fileLineIn(text)) return null;
    const fences = fencesIn(text);
    if (fences.some((f) => f.lines.length >= 2)) return null;
    if (fences.length && RESULT.test(text)) return null;
    if (commandPair(text)) return null;
    return NEEDS.CLAIM;
  }
  if (URL.test(text)) return null;
  if (TESTED.test(text) && CODE.test(text)) return null;
  return NEEDS.CITE;
}

/**
 * `line N **LABEL** "first words…"`: how a statement is named in the warning. A non-null `source`
 * (by default the statement's own, set for a Band reply: `jam_reply_to_message #1`) is put first,
 * so a statement from the final reply is named exactly as in 0.3.3.
 */
export function nameOf(s, source = s?.source ?? null) {
  const flat = s.text.replace(/\s+/g, " ").trim();
  const quote = flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS - 1)}…` : flat;
  return `${source ? `${source} ` : ""}line ${s.line} **${s.label}** "${quote}"`;
}

/** The named finding lines: the first `cap`, then `+N more`. */
function findingLines(findings, cap = WARNING_CAP) {
  const shown = findings.slice(0, cap).map((f) => `  ${nameOf(f.statement)}: ${f.why}`);
  if (findings.length > cap) shown.push(`  +${findings.length - cap} more`);
  return shown;
}

/**
 * The one systemMessage, or null when there is nothing to say. `findings` is
 * [{ statement, why }] in message order; the first WARNING_CAP are named, the rest counted.
 */
export function renderWarning(findings, cap = WARNING_CAP) {
  if (!findings.length) return null;
  const n = findings.length;
  return `output-types: ${n} labelled statement${n === 1 ? "" : "s"} without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).\n${findingLines(findings, cap).join("\n")}`;
}

// ─── config and logs ────────────────────────────────────────────────────────────────────

/** `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json`. */
export function configPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME : join(env.HOME || homedir(), ".config");
  return join(base, "output-types", "config.json");
}

/** The config object, or {} when the file is absent, unreadable, not JSON, or not an object. */
export function readConfig(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(configPath(env), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** True only when the config says `"judge": true` (the boolean, not a string). */
export function judgeEnabled(env = process.env) {
  return readConfig(env).judge === true;
}

export function skippedLogPath(env = process.env) {
  return join(stateDir(env), "skipped.log");
}

/** Append `<iso> <hook> <text>` to skipped.log (hook defaults to HOOK_FILE); never throws. Returns the path, or null. */
export function logSkipped(text, env = process.env, now = new Date(), hook = HOOK_FILE) {
  try {
    mkdirSync(stateDir(env), { recursive: true });
    const path = skippedLogPath(env);
    appendFileSync(path, `${now.toISOString()} ${hook || HOOK_FILE} ${String(text).replace(/\s+/g, " ").trim()}\n`);
    return path;
  } catch {
    return null;
  }
}

// ─── the judge stage ────────────────────────────────────────────────────────────────────

function pluginKey(env) {
  const config = readConfig(env);
  return {
    envVar: JUDGE_ENV_VAR,
    command: typeof config.judgeCommand === "string" ? config.judgeCommand : null,
    timeoutMs: config.judgeTimeoutMs,
    source: `judgeCommand in ${configPath(env)}`,
  };
}

/** The judge command for this plugin, as lib/judge.mjs resolves it, or null. */
export function judgeFor(env = process.env) {
  return resolveJudgeCommand({ pluginKey: pluginKey(env), env });
}

/** Why judgeFor gave null, as one skipped.log line: the malformed shared file, or where it looked. */
export function noJudgeReason(env = process.env) {
  const { malformed } = readSharedConfig({ env });
  if (malformed) return `judge not run: the shared judge file is malformed (${malformed}), so the legacy profile was not consulted`;
  return `judge not run: judge is on but no command is configured; looked in: ${lookedIn({ pluginKey: pluginKey(env), env }).join(", ")}`;
}

/**
 * The sentence that introduces a session record in the judge prompt. jev-judge's shape.ts holds the
 * same string as OT_RECORD_INTRO, and its test fails when the two differ.
 */
export const RECORD_INTRO =
  "Session record for this receipt (the tool calls the statement names, as the session transcript " +
  "holds them, output bounded; it is what the command printed or the page returned, not the agent's account of it):";

/**
 * The judge prompt for one statement. `s.record`, when it is a non-empty string, is added as a
 * block between the statement and the question: `<<<RECORD\n<record>\nRECORD <length>>>>`, the
 * length (record.length) in the closer so a parser reads the block from the end without trusting
 * any marker inside it. With no record the prompt is byte-identical to 0.3.2.
 */
export function judgePrompt(s) {
  const record = typeof s.record === "string" && s.record ? s.record : "";
  return (
    "You are checking one labelled statement from an agent's report against this contract: a label " +
    "(CLAIM for a fact checked in the session, CITE for a fact from an outside source) is earned only " +
    "by the receipt attached to the statement, and a receipt licenses only what it literally shows.\n\n" +
    `Label: ${s.label}\nStatement, with its receipt, verbatim:\n<<<\n${s.text}\n>>>\n\n` +
    (record ? `${RECORD_INTRO}\n<<<RECORD\n${record}\nRECORD ${record.length}>>>\n\n` : "") +
    "Does the receipt license what the sentence says? Every factual part of the statement must be " +
    "something the receipt itself would show: a file:line that would contain it, a command whose shown " +
    "output states it, a URL or a test that says it. A part that reaches past the receipt (an inference, " +
    "a consequence, a comparison, a category jump from what was read to what it means) is a fail.\n\n" +
    'Reply with one JSON object and nothing else: {"verdict": "pass" | "fail", "reason": "<one sentence>"}'
  );
}

/**
 * One judge call per statement, in order, each clamped to what is left of `budgetMs` counted from
 * `startedAt`. Returns the findings ([{ statement, why }]) for fail and unverified answers; a
 * dispatch error is one skipped.log line and no finding; a line that could not be written is pushed
 * onto `unlogged` instead, for the caller to surface. Never throws.
 */
export async function judgeStage(statements, judge, { env = process.env, startedAt = Date.now(), budgetMs, marginMs = 2_000, run = runJudge, hook = HOOK_FILE, unlogged = [] } = {}) {
  const skip = (text) => {
    if (!logSkipped(text, env, new Date(), hook)) unlogged.push(text);
  };
  const findings = [];
  for (const s of statements) {
    const remaining = budgetMs - (Date.now() - startedAt) - marginMs;
    if (remaining <= 0) {
      skip(`${nameOf(s)} judge skipped: no time left in the hook's budget (source=${judge.source})`);
      continue;
    }
    const timeoutMs = Math.min(judge.timeoutMs, remaining);
    let answer;
    try {
      answer = await run(judgePrompt(s), { command: judge.command, timeoutMs, mode: "json", env });
    } catch (err) {
      answer = { error: "spawn-failed", detail: err?.message ?? String(err) };
    }
    if (isJudgeError(answer)) {
      const tail = String(answer.stderr ?? "").replace(/\s+/g, " ").trim().slice(-300);
      skip(`${nameOf(s)} judge ${answer.error}: ${answer.detail}${tail ? ` stderr=${JSON.stringify(tail)}` : ""} (source=${judge.source})`);
      continue;
    }
    const verdict = answer && typeof answer.verdict === "string" ? answer.verdict.toLowerCase() : "";
    const reason = answer && typeof answer.reason === "string" ? answer.reason.replace(/\s+/g, " ").trim() : "";
    if (verdict === "pass") continue;
    if (verdict === "fail") findings.push({ statement: s, why: `the judge says the receipt does not license it${reason ? `: ${reason}` : ""}` });
    else findings.push({ statement: s, why: `the judge's answer was neither pass nor fail (unverified)${reason ? `: ${reason}` : ""}` });
  }
  return findings;
}

// ─── the zero-label rule ────────────────────────────────────────────────────────────────
//
// A long report from a turn that did real tool work, with no labelled statement at all, is flagged
// in one line to the person. Thresholds and the ignore list live flat in the same config file as
// the judge keys: zeroLabelMinChars (Stop only), zeroLabelMinToolCalls, zeroLabelIgnoreTools.

export const ZERO_LABEL_ENV = "OUTPUT_TYPES_ZERO_LABEL";
export const ZERO_LABEL_DEFAULTS = Object.freeze({ minChars: 600, minToolCalls: 3 });

const positiveInt = (v, fallback) => (Number.isInteger(v) && v > 0 ? v : fallback);

/**
 * { off, minChars, minToolCalls, ignore }: off when ZERO_LABEL_ENV is "off" in any case; a threshold
 * that is not a positive integer falls back to its default; ignore is zeroLabelIgnoreTools when it is
 * an array of strings, else DEFAULT_IGNORE_TOOLS.
 */
export function zeroLabelConfig(env = process.env) {
  const config = readConfig(env);
  const ignore = Array.isArray(config.zeroLabelIgnoreTools) && config.zeroLabelIgnoreTools.every((t) => typeof t === "string") ? [...config.zeroLabelIgnoreTools] : [...DEFAULT_IGNORE_TOOLS];
  return {
    off: String(env[ZERO_LABEL_ENV] || "").toLowerCase() === "off",
    minChars: positiveInt(config.zeroLabelMinChars, ZERO_LABEL_DEFAULTS.minChars),
    minToolCalls: positiveInt(config.zeroLabelMinToolCalls, ZERO_LABEL_DEFAULTS.minToolCalls),
    ignore,
  };
}

/** `N tool calls`, or `at least N tool calls` when the turn's start was not in the window. */
const toolCallCount = (count, boundaryFound = true) => `${boundaryFound ? "" : "at least "}${count} tool call${count === 1 ? "" : "s"}`;

/**
 * The one-line warning. `who` is null on Stop, or { agentType } on SubagentStop. `boundaryFound`
 * false means the count is a lower bound ("at least").
 */
export function renderZeroLabel({ count, boundaryFound = true, who = null }) {
  const n = toolCallCount(count, boundaryFound);
  if (who) return `output-types: the ${who.agentType} subagent ran ${n}, 0 labelled statements in its report. Treat its findings as unverified until checked.`;
  return `output-types: ${n} this turn, 0 labelled statements. Label what you checked, or say nothing was checked.`;
}

// ─── block mode (opt-in) ────────────────────────────────────────────────────────────────
//
// `"block": true` in the config file turns the Stop warning into one block per turn and adds the
// Band reply gate's one deny per turn (lib/block.mjs keeps the once-per-turn claims). BLOCK_ENV=off
// turns both off for one session and leaves every warning on. The texts below are what the agent
// and the person read; each names what to fix and the two off switches.

export const BLOCK_ENV = "OUTPUT_TYPES_BLOCK";

/** True only when the config says `"block": true` (the boolean) and BLOCK_ENV is not "off" in any case. */
export function blockEnabled(env = process.env) {
  if (String(env[BLOCK_ENV] || "").toLowerCase() === "off") return false;
  return readConfig(env).block === true;
}

/** The finding line for a zero-label finding: `  5 tool calls this turn, 0 labelled statements in a 1,240-character reply.` */
function zeroLine({ count, boundaryFound = true, chars }) {
  return `  ${toolCallCount(count, boundaryFound)} this turn, 0 labelled statements in a ${Number(chars).toLocaleString("en-US")}-character reply.`;
}

const RECEIPTS = "(CLAIM: an absolute file:line, or the command and what it printed; CITE: the URL you fetched, or the test you ran with its command)";

/**
 * The Stop block's `reason`, read by the agent. `findings` are the final reply's unreceipted
 * statements ([{ statement, why }]); `zero` is { count, boundaryFound, chars } when the finding is
 * the zero-label rule instead.
 */
export function renderBlock({ findings = [], zero = null, env = process.env } = {}) {
  const lines = ["output-types blocked this reply once: it breaks the labelling contract."];
  if (zero) {
    lines.push(zeroLine(zero));
    lines.push(`Fix it now: label what you checked, each with its receipt ${RECEIPTS}, or say in one line that nothing was checked. Then finish the reply again.`);
  } else {
    lines.push(...findingLines(findings));
    lines.push(`Fix it now: give each statement named above its receipt ${RECEIPTS}, or remove the label, because unlabeled means unreceipted. Then finish the reply again.`);
  }
  lines.push(`This turn is not blocked a second time. The person can turn blocking off with \`"block": false\` in ${configPath(env)}, or for one session with \`${BLOCK_ENV}=off\`; the warnings stay on.`);
  return lines.join("\n");
}

/** The person's one line on a Stop block. */
export function renderBlockNotice({ findings = [], zero = null, env = process.env } = {}) {
  const n = findings.length;
  const what = zero ? `0 labels after ${toolCallCount(zero.count, zero.boundaryFound)}` : `${n} labelled statement${n === 1 ? "" : "s"} without a receipt`;
  return `output-types: bounced this reply once (${what}); the agent was asked to fix it. Off: "block": false in ${configPath(env)}.`;
}

/** The Band reply gate's deny reason, read by the agent before the reply is posted. */
export function renderReplyDeny({ findings = [], zero = null, env = process.env } = {}) {
  return [
    "output-types refused this Band reply before it was posted: it breaks the labelling contract.",
    ...(zero ? [zeroLine(zero)] : findingLines(findings)),
    "Rewrite the reply text: give each statement named above its receipt, or remove the label (unlabeled means unreceipted); for a reply with no labels after tool work, label what you checked or say in one line that nothing was checked. Then call jam_reply_to_message again with the same message_id. The next reply this turn is not refused.",
    `The person can turn this off with \`"block": false\` in ${configPath(env)}, or for one session with \`${BLOCK_ENV}=off\`.`,
  ].join("\n");
}

// ─── the session record for the judge ──────────────────────────────────────────────────
//
// A command or URL receipt is only checkable against what the tool returned. The hook finds the
// Bash or WebFetch call a statement names in the transcript and hands the judge that call's result
// as a session record, rendered in the receipts audit's own case-receipt format (its evidence.ts
// HEADER), so the judge reads it the way it was tuned to. Only completed calls are rendered.

/** The header the audit's parser splits on; a body line that would read as one gets a leading space. */
const RECORD_HEADER_LIKE = /^\[(?:\/|shell command — |fetched \S+ — )/;
const SHELL_HEAD_LINES = 40;
const SHELL_TAIL_LINES = 20;
const SHELL_LINE_CHARS = 1200;
const SHELL_MAX_CHARS = 4000;
const SHELL_MAX_COMMAND = 2000;
const FETCH_MAX_CHARS = 6000;
export const RECORD_MAX_CHARS = 24_000;
/** How many tool calls one statement's record holds. */
export const RECORD_MAX_CALLS = 4;

/**
 * The commands a statement names, as candidates to match against Bash calls: inline code spans that
 * open with "$ " or have whitespace inside, bare "$ cmd" lines, and "$ " lines inside fences (else a
 * fence's first non-empty line). "$ " is stripped, anything from the first " → " or " -> " on is cut,
 * whitespace is trimmed. A one-word candidate is kept only when it is explicit: introduced by "$ ",
 * or the first line of a shell-tagged fence (sh, bash, zsh, shell, console, shellsession); any other
 * candidate with no whitespace is dropped (a bare `word` in inline code is too ambiguous). An inline
 * span that quotes output is not a candidate: one right after an output word or arrow (OUTPUT_LEAD),
 * or one listed right after an output span (LIST_JOIN) that has no output word of its own after it.
 * Deduplicated, in order.
 */
export function commandsNamed(text) {
  return commandCandidates(text).map((c) => c.command);
}

/** commandsNamed with each candidate's `explicit` flag: true when "$ " or a shell-tagged fence introduced it. */
function commandCandidates(text) {
  const src = String(text ?? "").replace(/\r\n?/g, "\n");
  const raw = []; // [candidate, explicit]
  const outside = src.replace(FENCE_RE, (block) => {
    const [open, ...lines] = block.replace(/^\n/, "").split("\n");
    if (lines.length && /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(lines.at(-1))) lines.pop();
    const dollar = lines.filter((l) => /^[ \t]*\$ \S/.test(l));
    if (dollar.length) raw.push(...dollar.map((l) => [l, true]));
    else {
      const first = lines.find((l) => l.trim());
      if (first) raw.push([first, SHELL_FENCE.test(open)]);
    }
    return "\n";
  });
  const inline = []; // [position, candidate, explicit]
  let at = 0;
  for (const line of outside.split("\n")) {
    if (DOLLAR_LEAD.test(line)) inline.push([at, line.replace(/^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*/, ""), true]);
    at += line.length + 1;
  }
  // Inline code spans, each read as a command or as quoted output (see OUTPUT_LEAD).
  const spans = [...outside.matchAll(CODE_SPAN)];
  let prevOutput = false;
  spans.forEach((m, i) => {
    const before = outside.slice(i ? spans[i - 1].index + spans[i - 1][0].length : 0, m.index);
    const after = outside.slice(m.index + m[0].length, i + 1 < spans.length ? spans[i + 1].index : outside.length);
    const explicit = /^\$ \S/.test(m[1]);
    const output = !explicit && (OUTPUT_LEAD.test(before) || (prevOutput && LIST_JOIN.test(before) && !OUTPUT_MARK.test(after)));
    prevOutput = output;
    if (output) return;
    if (explicit) inline.push([m.index, m[1], true]);
    else if (/\S[ \t]+\S/.test(m[1])) inline.push([m.index, m[1], false]);
  });
  inline.sort((a, b) => a[0] - b[0]);
  raw.push(...inline.map(([, c, e]) => [c, e]));
  const out = [];
  for (const [r, explicit] of raw) {
    const c = r
      .trim()
      .replace(/^\$ /, "")
      .split(/ (?:→|->) /)[0]
      .trim();
    const seen = out.find((o) => o.command === c);
    if (seen) seen.explicit ||= explicit;
    else if (c && (explicit || /\s/.test(c))) out.push({ command: c, explicit });
  }
  return out;
}

/**
 * Words that put quoted output after them: "`npm test` printed `tests 134`", "`npm test` → `3 passed`".
 * A span whose preceding text (back to the previous span) ends in one of these is output, not a command.
 */
const OUTPUT_WORDS = String.raw`→|->|=>|\b(?:printed|prints|returned|returns|gave|gives|shows|showed|output|outputs|says|said|reads|listed|lists|reported|reports|exited[ \t]+with|exits[ \t]+with)\b`;
const OUTPUT_LEAD = new RegExp(String.raw`(?:${OUTPUT_WORDS})[ \t]*:?[ \t]*$`, "i");
/** The text after a span holds an output marker: that span is a command with its own output. */
const OUTPUT_MARK = new RegExp(OUTPUT_WORDS, "i");
/**
 * What joins one output span to the next in a list: "`tests 134`, `pass 134`", "`a`, and `b`",
 * "`a` with `b`". Never "then" or ";", after which the next span is read as a command again.
 */
const LIST_JOIN = /^\s*,?\s*(?:(?:and|or|plus|with)\s+)?$/i;
/**
 * commandPair only: the output words above, less "reads" and the noun "output" (which a sentence
 * uses to describe a command, not report it: "`npm test` reads the config:", "mentions output:
 * `x`"), plus three seen in real receipts ("ends with `x`", "finished with no conflicts … `x`",
 * "answered `x`"; "has" is in LATER_OUTPUT, right before its output). OUTPUT_WORDS itself is
 * unchanged, so the command reading in commandCandidates is too.
 */
const PAIR_OUTPUT_WORDS = String.raw`→|->|=>|\b(?:printed|prints|returned|returns|gave|gives|shows|showed|outputs|says|said|listed|lists|reported|reports|exited[ \t]+with|exits[ \t]+with|ends[ \t]+with|finished[ \t]+with|answered)\b`;
/** Quoted output: a code span, or a non-empty double-quoted string (straight or curly quotes). */
const OUTPUT_ITEM = String.raw`(?:\x60[^\x60\n]+\x60|"[^"\n]+"|“[^”\n]+”)`;
/**
 * In the command's masked sentence (commandPair): an output word, then (with any words between)
 * quoted output; or "has" with the quoted output right after it ("`cat f` has `x`", never
 * "`npm test` has a `--watch` flag"). Masking keeps an output word inside a span or quote from counting.
 */
const LATER_OUTPUT = new RegExp(String.raw`(?:${PAIR_OUTPUT_WORDS})[^\n]*?${OUTPUT_ITEM}|\bhas[ \t]+${OUTPUT_ITEM}`, "i");
/**
 * Words that make the command's sentence a description rather than a result (commandPair): a modal
 * or an expectation before the result ("should have printed nothing", "expects `ok`"), or an
 * attribution anywhere in it ("exited 0 according to `README.md`").
 */
const MODAL = /\b(?:should|would|could|must|might|may|will|expects?|expected|supposed[ \t]+to)\b/i;
const ATTRIBUTED = /\baccording[ \t]+to\b/i;
/**
 * In the command's masked sentence (commandPair): a report that it printed nothing or of its exit
 * code. "printed nothing", "prints nothing" and "exited N" carry their own observation verb and count
 * anywhere in the sentence. The bare nouns "no output" and "exit code N" count only at the sentence's
 * start or right after an observation word ("gave no output", "failed with exit code 2"), so a
 * described expectation ("expects exit code 0 according to `README.md`") is not a result.
 */
const OBSERVED = String.raw`(?:printed|prints|gave|gives|returned|returns|produced|produces|had|(?:exited|exits|failed|fails|finished|ended|passed|succeeded|completed)[ \t]+with)`;
const NO_OUTPUT = new RegExp(
  String.raw`\b(?:printed|prints)[ \t]+nothing\b|\bexited[ \t]+(?:with[ \t]+(?:exit[ \t]+)?(?:code|status)[ \t]+)?\d+\b|(?:^[\s,:;]*|\b${OBSERVED}[ \t]+(?:an?[ \t]+)?)(?:no[ \t]+output\b|exit[ \t]+code[ \t]+\d+\b)`,
  "i",
);
/**
 * A line opening `Output:` or `Result:` (after list or quote markers) whose value opens with quoted
 * output or a number, signed or not ("Output: `ok`", "Output: 46", "Result: -1"). A digit or a quote
 * later in prose ("Output: unavailable after 3 retries", "Result: not captured; see `step 2`") is not output.
 */
const OUTPUT_LINE = new RegExp(String.raw`^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*(?:\*\*)?(?:output|result)(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*(?:${OUTPUT_ITEM}|[+\-−]?\d)`, "i");
/** In the command's masked sentence: an output word, then the line ends in a colon, introducing a bulleted list (commandPair). */
const LIST_OUTPUT_LEAD = new RegExp(String.raw`(?:${PAIR_OUTPUT_WORDS})[^\n]*:[ \t]*$`, "i");
/** A line that is only `Output:` or `Result:` (after list or quote markers), introducing a bulleted list. */
const OUTPUT_LIST_LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*(?:\*\*)?(?:output|result)(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*$/i;
/** A markdown list item with content: `- x` or `* x`, indentation allowed. */
const LIST_ITEM = /^[ \t]*[-*][ \t]+\S/;

/** A fence opener whose info string names a shell. */
const SHELL_FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*(?:sh|bash|zsh|shell|console|shellsession)\b/i;

/**
 * Whether the Bash command `haystack` ran `cmd`: commandIn, and for a one-word `cmd` also as a whole
 * word (bounded by whitespace, a shell operator or a paren), so `$ ls` never matches `echo false`.
 */
function ranCommand(cmd, haystack) {
  if (!commandIn(cmd, haystack)) return false;
  if (/\s|…|\.\.\./.test(cmd)) return true;
  const word = cmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s;&|()])${word}(?=$|[\\s;&|()])`).test(String(haystack ?? ""));
}

/**
 * The http(s) URLs in a statement, trailing punctuation, quotes, brackets and backticks stripped.
 * A trailing `)` is stripped only while the URL has more `)` than `(`, so a balanced one
 * (`.../Function_(mathematics)`) stays. Deduplicated.
 */
export function urlsNamed(text) {
  const out = [];
  const count = (s, ch) => s.split(ch).length - 1;
  for (const m of String(text ?? "").matchAll(/\bhttps?:\/\/[^\s<>"'`]+/g)) {
    let u = m[0].replace(/[.,;:!?\]}>'"`*_]+$/, "");
    while (u.endsWith(")") && count(u, ")") > count(u, "(")) u = u.slice(0, -1).replace(/[.,;:!?\]}>'"`*_]+$/, "");
    if (u.length > "https://".length && !out.includes(u)) out.push(u);
  }
  return out;
}

/** The receipts audit's commandIn (mechanical.ts): every fragment of `cmd`, split at "…" or "...", is in `haystack`, whitespace folded. */
export function commandIn(cmd, haystack) {
  const c = String(haystack ?? "").replace(/\s+/g, " ");
  const frags = String(cmd ?? "")
    .split(/\s*(?:…|\.\.\.)\s*/)
    .map((f) => f.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return frags.length > 0 && frags.every((f) => c.includes(f));
}

/**
 * A URL's identity for matching: scheme and host lowercased, a #fragment dropped, and nothing else
 * touched (path and query case, http versus https, a www. prefix and a trailing slash all count).
 */
export function urlKey(url) {
  const u = String(url ?? "").trim().replace(/#.*$/, "");
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(u);
  return m ? m[1].toLowerCase() + m[2].toLowerCase() + m[3] : u;
}

/**
 * The tool calls a statement's receipt names: for each command, the newest Bash call whose
 * input.command contains it (commandIn); for each URL, the newest WebFetch call whose requested or
 * final URL has the same urlKey. Deduplicated by id, at most `max`.
 *   wanted: how many candidates the statement had (0: nothing to look up).
 *   matched: the completed calls, in transcript order.
 *   pending: the tool name of each candidate whose newest matching call has no captured result; an
 *            older completed run is never put in its place.
 *   missing: each command or URL candidate no call matched at all, in order, also when others matched.
 *            A candidate whose text is in a matched call's command or captured output (commandIn) is
 *            not missing, unless "$ " or a shell fence made it explicit: it is quoted output, or a URL the command fetched, and its evidence is in
 *            the record.
 *   dropped: the matched calls past `max`, newest last; the caller treats them like missing, so a
 *            statement is never judged on part of its calls without saying so.
 */
export function receiptCalls(statement, calls, { max = RECORD_MAX_CALLS } = {}) {
  const text = statement?.text ?? "";
  const named = commandCandidates(text);
  const cmds = named.map((c) => c.command);
  const explicit = new Set(named.filter((c) => c.explicit).map((c) => c.command));
  const urls = urlsNamed(text);
  const list = Array.isArray(calls) ? calls : [];
  const found = [];
  const pending = [];
  const missing = [];
  const take = (call, candidate) => {
    if (!call) missing.push(candidate);
    else if (!call.result) pending.push(call.name);
    else if (!found.includes(call)) found.push(call);
  };
  for (const cmd of cmds) take(list.findLast((c) => c.name === "Bash" && ranCommand(cmd, c.input?.command)), cmd);
  for (const url of urls) {
    const key = urlKey(url);
    take(list.findLast((c) => c.name === "WebFetch" && (urlKey(c.input?.url) === key || (c.result?.finalUrl && urlKey(c.result.finalUrl) === key))), url);
  }
  found.sort((a, b) => a.at - b.at);
  // An explicit "$ " command is always a command, never quoted output.
  const covered = (candidate) => !explicit.has(candidate) && found.some((c) => commandIn(candidate, c.input?.command) || commandIn(candidate, c.result?.text));
  return {
    wanted: cmds.length + urls.length,
    matched: found.slice(0, max),
    pending,
    missing: missing.filter((m) => !covered(m)),
    dropped: found.slice(max),
  };
}

/** success, error or interrupted, or null when the call has no result (never rendered). */
export function callStatus(call) {
  const r = call?.result;
  if (!r) return null;
  if (r.interrupted) return "interrupted";
  // A WebFetch of a 4xx or 5xx page is not an is_error result; its HTTP status says it failed.
  if (Number.isInteger(r.httpStatus) && r.httpStatus >= 400) return "error";
  return r.isError ? "error" : "success";
}

const normalizeNewlines = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
const escapeHeaders = (body) =>
  body
    .split("\n")
    .map((l) => (RECORD_HEADER_LIKE.test(l) ? ` ${l}` : l))
    .join("\n");

/** Head and tail of a shell run's output, each line capped, the middle marked as omitted (the audit's boundedOutput). */
function boundedOutput(out) {
  const lines = out.split("\n").map((l) => l.slice(0, SHELL_LINE_CHARS));
  const omitted = lines.length - SHELL_HEAD_LINES - SHELL_TAIL_LINES;
  const kept = omitted > 0 ? [...lines.slice(0, SHELL_HEAD_LINES), `… ${omitted} lines omitted …`, ...lines.slice(-SHELL_TAIL_LINES)] : lines;
  const joined = kept.join("\n");
  if (joined.length <= SHELL_MAX_CHARS) return joined;
  const head = Math.floor(SHELL_MAX_CHARS * 0.6);
  const tail = SHELL_MAX_CHARS - head;
  return `${joined.slice(0, head)}\n… ${joined.length - head - tail} chars omitted …\n${joined.slice(-tail)}`;
}

function shellBlock(call, status) {
  const folded = String(call.input?.command ?? "").replace(/\s+/g, " ").trim();
  const command = folded.length > SHELL_MAX_COMMAND ? `${folded.slice(0, SHELL_MAX_COMMAND)}…` : folded;
  const code = typeof call.result.exitCode === "number" ? String(call.result.exitCode) : "unknown";
  const out = boundedOutput(normalizeNewlines(call.result.text).trim());
  return `[shell command — ${status}]\n${escapeHeaders(`$ ${command}\nstatus: ${status}\nexit code: ${code}${out ? `\n${out}` : ""}`)}`;
}

function fetchBlock(call, status) {
  const requested = String(call.input?.url ?? "").replace(/\s+/g, "");
  const final = call.result.finalUrl ? String(call.result.finalUrl).replace(/\s+/g, "") : requested;
  const text = normalizeNewlines(call.result.text).trim().slice(0, FETCH_MAX_CHARS);
  return `[fetched ${requested || final} — the tool's result as the agent saw it, bounded by output-types]\n${escapeHeaders(`requested: ${requested}\nfinal: ${final}\nstatus: ${status}${text ? `\n${text}` : ""}`)}`;
}

/**
 * The session record for one statement: each matched call as one case-receipt block, joined by a
 * blank line; whole trailing blocks are dropped past RECORD_MAX_CHARS, and a last line says how many.
 * A call without a result, or of another tool, is not rendered. "" when nothing is rendered.
 */
export function renderRecord(matched, opts) {
  return renderRecordParts(matched, opts).text;
}

/**
 * renderRecord's text plus `omitted`, the rendered calls the character cap cut. `capped` (how many
 * calls receiptCalls dropped past its call cap) adds a last line saying so, after the character one.
 */
export function renderRecordParts(matched, { capped = 0 } = {}) {
  const blocks = [];
  for (const call of matched ?? []) {
    const status = callStatus(call);
    if (!status) continue;
    if (call.name === "Bash") blocks.push([call, shellBlock(call, status)]);
    else if (call.name === "WebFetch") blocks.push([call, fetchBlock(call, status)]);
  }
  const kept = [];
  let used = 0;
  for (const [, b] of blocks) {
    const add = (kept.length ? 2 : 0) + b.length;
    if (used + add > RECORD_MAX_CHARS - 160) break;
    kept.push(b);
    used += add;
  }
  const omitted = blocks.slice(kept.length).map(([call]) => call);
  const plural = (n) => `${n} more tool call${n === 1 ? "" : "s"}`;
  if (!blocks.length) return { text: "", omitted };
  if (omitted.length) kept.push(`[omitted: ${plural(omitted.length)} past the record's ${RECORD_MAX_CHARS} characters]`);
  if (capped) kept.push(`[omitted: ${plural(capped)} past the record's ${RECORD_MAX_CALLS} calls]`);
  return { text: kept.join("\n\n"), omitted };
}

/** True when a statement carries an absolute file:line, which the judge can read from disk without a record. */
export function hasFileLine(statement) {
  return fileLineIn(statement?.text ?? "");
}
