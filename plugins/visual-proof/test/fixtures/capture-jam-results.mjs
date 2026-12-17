#!/usr/bin/env node
// test/fixtures/capture-jam-results.mjs — captures the tool results of real Band room replies
// (mcp__jam__jam_reply_to_message) from Claude Code transcripts into jam-reply-results.json, the
// fixture lib/verdict.mjs replyDelivered is tested against. Run by hand, never by `node --test`:
//
//   node test/fixtures/capture-jam-results.mjs <transcript.jsonl>... > test/fixtures/jam-reply-results.json
//
// Keeps one example of each distinct result text, with every uuid replaced by a fixed stand-in and
// any text after the first line dropped (a hook's refusal quotes the reply), and a short hex id in quotes made 00000000. Keeps the result's
// is_error flag and the transcript's toolUseResult shape (a string on every capture so far).

import { readFileSync } from "node:fs";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const shapes = new Map();
for (const file of process.argv.slice(2)) {
  const entries = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const ids = new Set();
  for (const e of entries) for (const c of Array.isArray(e.message?.content) ? e.message.content : []) if (c?.type === "tool_use" && c.name === "mcp__jam__jam_reply_to_message") ids.add(c.id);
  for (const e of entries) {
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c?.type !== "tool_result" || !ids.has(c.tool_use_id)) continue;
      const text = (typeof c.content === "string" ? c.content : JSON.stringify(c.content)).split("\n")[0].replace(UUID, "00000000-0000-4000-8000-000000000000").replace(/"[0-9a-f]{6,}"/g, "\"00000000\"");
      const key = `${c.is_error === true}|${text.replace(/\d+/g, "N")}`;
      if (!shapes.has(key)) shapes.set(key, { is_error: c.is_error === true, content: text, toolUseResultType: typeof e.toolUseResult });
    }
  }
}
process.stdout.write(`${JSON.stringify({ $comment: "Captured by test/fixtures/capture-jam-results.mjs from real Band router transcripts (Claude Code); uuids replaced, text after the first line dropped.", results: [...shapes.values()] }, null, 2)}\n`);
