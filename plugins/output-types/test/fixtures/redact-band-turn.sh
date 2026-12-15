#!/usr/bin/env bash
# test/fixtures/redact-band-turn.sh - make the two Band fixtures from one real turn of a Claude Code
# transcript in which the agent answered a Band room with `mcp__jam__jam_reply_to_message`. Run by
# hand, never by `node --test` (repo AGENTS.md, item 4). It is a .sh on purpose: `node --test`
# runs every .mjs under test/, and this reads real transcripts.
#
#   bash plugins/output-types/test/fixtures/redact-band-turn.sh <transcript.jsonl> <first entry> <last entry>
#
# <first entry> is the index (0-based, counting non-empty lines) of the turn's opening user entry;
# <last entry> is the index of the last entry to keep (the final assistant text). The 0.4.0
# fixtures were made from one turn of a Band router session; BAND-FIXTURES.md names it.
#
# What it writes, beside this script:
#   cc-band-reply.jsonl              the turn, structure kept, every value that could say anything replaced
#   cc-band-pretooluse-payload.json  a PreToolUse payload DERIVED from that turn's reply call plus the
#                                    key set of delegation's captured MCP PreToolUse payload
#
# The redaction keeps: entry order, every key name (except keys that are ids, mapped like ids),
# numbers, booleans and nulls, the enum-like values of `type`, `role`, `subtype` and a few other
# fixed-vocabulary keys (each must look like a token, or it is replaced too), and tool names on
# tool_use parts. It replaces: every uuid and toolu_/msg_/req_ id (consistently, so links between
# entries survive), every timestamp (a fixed base plus one second per new value), cwd (`/work`),
# and every other string. Three strings are inserted on purpose, not captured: the opener's text,
# the reply's `text` (an unreceipted **CLAIM**, which the tests need) and the final assistant text.
#
# Then it checks its own output and exits 3, writing nothing it was unsure of, when any string or
# key of 6 or more characters from the source turn (other than the kept vocabulary) appears in the
# output, or when `/Users/` or the user's login name does. Check the files by eye before committing.
#
# How it fails: a missing source, a bad range, or no reply call in the range → usage or the reason
# on stderr, exit 1, nothing written.

set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
if [ $# -ne 3 ]; then
  echo "usage: redact-band-turn.sh <transcript.jsonl> <first entry> <last entry>" >&2
  exit 1
fi
SRC="$1" FIRST="$2" LAST="$3" OUT="$HERE" LOGIN="$(id -un)" node --input-type=module - <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { SRC, FIRST, LAST, OUT, LOGIN } = process.env;
const die = (msg, code = 1) => {
  process.stderr.write(`redact-band-turn: ${msg}\n`);
  process.exit(code);
};
let lines;
try {
  lines = readFileSync(SRC, "utf8").split("\n").filter((l) => l.trim());
} catch (err) {
  die(`cannot read ${SRC}: ${err.message}`);
}
const first = Number(FIRST);
const last = Number(LAST);
if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last >= lines.length) die(`bad range ${FIRST}..${LAST} (the file has ${lines.length} entries)`);
const source = lines.slice(first, last + 1).map((l) => JSON.parse(l));

const REPLY_TOOL = "mcp__jam__jam_reply_to_message";
const INSERTED = {
  opener: "Band room message (redacted stand-in): does the handler return early on a missing id?",
  reply: "Checked the handler.\n\n**CLAIM** the handler returns early on a missing id.",
  final: "Replied in the room.",
};
const ENUM_KEYS = new Set(["type", "role", "subtype", "level", "operation", "stop_reason", "userType", "entrypoint", "permissionMode", "promptSource", "turnOrigin", "renderedRole", "querySource", "thinkingDisplay"]);
const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED = /^(toolu|msg|req|srvtoolu)_[A-Za-z0-9]+$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;

const kept = new Set();
const ids = new Map();
let uuidN = 0;
let prefN = 0;
const idOf = (s) => {
  if (!ids.has(s)) {
    if (UUID.test(s)) ids.set(s, `00000000-0000-4000-8000-${String(++uuidN).padStart(12, "0")}`);
    else ids.set(s, `${PREFIXED.exec(s)?.[1] ?? "id"}_redacted${String(++prefN).padStart(3, "0")}`);
  }
  return ids.get(s);
};
const times = new Map();
const timeOf = (s) => {
  if (!times.has(s)) times.set(s, new Date(Date.UTC(2026, 0, 1) + times.size * 1000).toISOString());
  return times.get(s);
};
let other = 0;
const isId = (s) => UUID.test(s) || PREFIXED.test(s);

function redact(value, key, parent) {
  if (typeof value === "string") {
    if (isId(value)) return idOf(value);
    if (ISO.test(value)) return timeOf(value);
    if (key === "cwd") return "/work";
    if (key === "message_id") return idOf(value);
    if (ENUM_KEYS.has(key) && TOKEN.test(value)) {
      kept.add(value);
      return value;
    }
    if (key === "name" && parent?.type === "tool_use" && /^[A-Za-z0-9_]+$/.test(value)) {
      kept.add(value);
      return value;
    }
    return `redacted-${++other}`;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, key, parent));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[isId(k) ? idOf(k) : k] = redact(v, k, value);
    return out;
  }
  return value;
}

const content = (e) => e?.message?.content;
const redacted = source.map((e) => redact(e, null, null));

// The inserted strings, by position: the opener's text parts, the reply call's text, the last assistant text part.
const opener = redacted[0];
if (opener?.type !== "user") die(`entry ${first} is not a user entry`);
if (typeof content(opener) === "string") opener.message.content = INSERTED.opener;
else for (const p of content(opener) ?? []) if (p?.type === "text") p.text = INSERTED.opener;
let reply = null;
for (const e of redacted) for (const p of Array.isArray(content(e)) ? content(e) : []) if (p?.type === "tool_use" && p.name === REPLY_TOOL) reply ??= p;
if (!reply) die(`no ${REPLY_TOOL} call between entries ${first} and ${last}`);
if (typeof reply.input?.text !== "string") die("the reply call has no string input.text");
reply.input.text = INSERTED.reply;
let finalPart = null;
for (const e of redacted) if (e?.type === "assistant") for (const p of Array.isArray(content(e)) ? content(e) : []) if (p?.type === "text") finalPart = p;
if (finalPart) finalPart.text = INSERTED.final;

const replyEntry = redacted.find((e) => Array.isArray(content(e)) && content(e).includes(reply));
const promptId = redacted.find((e) => e?.type === "user" && typeof e.promptId === "string")?.promptId ?? null;
const sessionId = replyEntry?.sessionId ?? "00000000-0000-4000-8000-0000000000ff";
const payload = {
  $comment: "DERIVED, not captured. tool_name, tool_input (message_id, text), tool_use_id, prompt_id, session_id and cwd come from the redacted Band turn in cc-band-reply.jsonl; the top-level key set and the stand-ins for effort, permission_mode, scratchpad_dir and mcp_server come from delegation's captured MCP PreToolUse payload (plugins/delegation/test/fixtures/start-session.json). Inferred, not observed: that a Band session's PreToolUse payload has this key set and carries prompt_id. See BAND-FIXTURES.md.",
  cwd: "/work",
  effort: { level: "high" },
  hook_event_name: "PreToolUse",
  mcp_server: {},
  permission_mode: "auto",
  prompt_id: promptId,
  scratchpad_dir: "/tmp/fixture-scratchpad",
  session_id: sessionId,
  tool_input: { message_id: reply.input.message_id, text: reply.input.text },
  tool_name: REPLY_TOOL,
  tool_use_id: reply.id,
  transcript_path: `/home/user/.claude/projects/-work/${sessionId}.jsonl`,
};

const jsonl = redacted.map((e) => JSON.stringify(e)).join("\n") + "\n";
const payloadText = JSON.stringify(payload, null, 2) + "\n";

// The leak check: every original string and key of 6+ characters that was not kept verbatim.
const originals = new Set();
const collect = (v) => {
  if (typeof v === "string") {
    if (v.length >= 6 && !kept.has(v)) originals.add(v);
    for (const w of v.split(/[^A-Za-z0-9_@./-]+/)) if (w.length >= 10 && !kept.has(w)) originals.add(w);
  } else if (Array.isArray(v)) v.forEach(collect);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (k.length >= 6 && isId(k)) originals.add(k);
    collect(x);
  }
};
source.forEach(collect);
const both = jsonl + payloadText;
// A long word that is also a key name (the structure kept on purpose) or in the inserted text is not a leak.
const allowed = new Set([...both.matchAll(/"([^"\\]+)":/g)].map((m) => m[1]));
for (const t of Object.values(INSERTED)) for (const w of t.split(/[^A-Za-z0-9_@./-]+/)) allowed.add(w);
// So is a piece of a kept value (`jam_reply_to_message` inside the kept tool name).
const keptText = [...kept, ...allowed].join("\n");
const leaks = [...originals].filter((s) => !allowed.has(s) && !keptText.includes(s) && both.includes(s));
for (const marker of ["/Users/", LOGIN].filter((m) => m && m.length >= 3)) if (both.includes(marker)) leaks.push(`marker ${marker}`);
if (leaks.length && process.env.REDACT_DEBUG === "1") process.stderr.write(leaks.map((l) => JSON.stringify(l.slice(0, 40))).join("\n") + "\n");
if (leaks.length) die(`refusing to write: ${leaks.length} source string(s) survive the redaction (first: ${JSON.stringify(leaks[0].slice(0, 40))})`, 3);

writeFileSync(join(OUT, "cc-band-reply.jsonl"), jsonl);
writeFileSync(join(OUT, "cc-band-pretooluse-payload.json"), payloadText);
process.stdout.write(`wrote cc-band-reply.jsonl (${redacted.length} entries) and cc-band-pretooluse-payload.json; ${originals.size} source strings checked, 0 survive\n`);
NODE
