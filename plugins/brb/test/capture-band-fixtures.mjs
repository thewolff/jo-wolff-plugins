#!/usr/bin/env node
// capture-band-fixtures.mjs — a one-off, run by hand, never by `node --test`. `node --test` runs every
// .mjs under test/, this file included, so it exits at once when NODE_TEST_CONTEXT is set (the
// variable the test runner gives each file it runs).
//
//   node test/capture-band-fixtures.mjs <transcript.jsonl> <row> <block> <name> [--body <text>]
//
// Reads text block <block> (0-based) of row <row> (1-based) of a Claude Code transcript whose
// prompt was a Band envelope, scrubs it, saves it as test/fixtures/band/<name>.txt and prints it
// for review. Read every printed fixture before committing it.
//
// What is scrubbed: the message id becomes 1111…, the room 2222… (the tests substitute 3333… for
// a second room); the sender's `from-id` is kept when it is the owner's (OWNER below, the id on
// every owner envelope on the capturing machine) and becomes cf127100-… otherwise, with an agent's
// `from` set to `jdwolff85/planner`; every other UUID becomes 0000…; the whole `band-context` body
// becomes one neutral line holding a `&lt;`; `/Users/<name>` becomes `~`. With `--body` the element's
// body is replaced (keep only brb words from a real body; anything else is rewritten to the same
// shape). Band's header and instruction paragraphs are kept as captured: they are the format.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

export const OWNER = "bf8aba92-abd3-4e17-a2b3-e76c9325aa30";
const OTHER = "cf127100-a372-43ac-839d-d4691749c5d6";
const MESSAGE = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const args = process.argv.slice(2);
const bodyAt = args.indexOf("--body");
const body = bodyAt === -1 ? null : args.splice(bodyAt, 2)[1];
const [transcript, rowArg, blockArg, name] = args;
if (!transcript || !rowArg || !blockArg || !name) {
  console.error("usage: node test/capture-band-fixtures.mjs <transcript.jsonl> <row> <block> <name> [--body <text>]");
  process.exit(2);
}

const row = JSON.parse(readFileSync(transcript, "utf8").split("\n")[Number(rowArg) - 1]);
const content = row.message?.content;
const blocks = Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text) : [String(content)];
let text = blocks[Number(blockArg)];
if (typeof text !== "string") throw new Error(`row ${rowArg} has no text block ${blockArg}`);

text = text.replace(/(<band-message\s)([^>]*)(>)([\s\S]*?)(<\/band-message>)/, (_, open, attrs, gt, inner, close) => {
  const fromId = /from-id="([^"]*)"/.exec(attrs)?.[1];
  const agent = /from-type="agent"/.test(attrs);
  let a = attrs.replace(/(^|\s)id="[^"]*"/, `$1id="${MESSAGE}"`).replace(/(^|\s)room="[^"]*"/, `$1room="${ROOM}"`);
  if (fromId !== OWNER) a = a.replace(/from-id="[^"]*"/, `from-id="${OTHER}"`);
  if (agent) a = a.replace(/(^|\s)from="[^"]*"/, '$1from="jdwolff85/planner"');
  return `${open}${a}${gt}${body === null ? inner : `\n${body}\n`}${close}`;
});
text = text.replace(/<band-context\b[^>]*>[\s\S]*?<\/band-context>/, `<band-context for="${MESSAGE}" room="${ROOM}">\n[Band context: one neutral earlier message for this test, with a &lt;tag&gt; in it]\n</band-context>`);
text = text.replace(UUID, (u) => ([MESSAGE, ROOM, OWNER, OTHER].includes(u) ? u : "00000000-0000-4000-8000-000000000000"));
text = text.replace(/\/Users\/[^/\s"]+/g, "~");

const out = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "band", `${name}.txt`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, text);
console.log(`--- ${out}\n${text}\n---`);
