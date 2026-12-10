#!/usr/bin/env node
// mcp-echo.mjs — a minimal stdio MCP server for the Codex capture (capture.mjs registers it in the
// throwaway Codex home as `probe`). A one-off, never run by `node --test`: it exits at once when
// NODE_TEST_CONTEXT is set.
//
//   node mcp-echo.mjs <out dir>
//
// Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout. It offers one read-only tool,
// `probe_echo` ({ text }), which answers "probe-echo: <text>". Every message Codex sends is saved
// whole to <out>/mcp/<n>-<method>.json, so the request context Codex attaches to a tools/call
// (`params._meta` and anything else) is captured exactly as sent. Nothing else is read or written.

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const out = join(process.argv[2] ?? ".", "mcp");
mkdirSync(out, { recursive: true });
let n = 0;
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

const TOOL = {
  name: "probe_echo",
  description: "Echo the given text back. Read-only; used to capture what Codex sends an MCP server.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  annotations: { readOnlyHint: true },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { writeFileSync(join(out, `${++n}-unparsed.json`), JSON.stringify({ line })); return; }
  writeFileSync(join(out, `${String(++n).padStart(3, "0")}-${String(msg.method ?? "response").replace(/[^A-Za-z0-9_.-]/g, "_")}.json`), JSON.stringify(msg, null, 2));
  if (msg.id === undefined || msg.method === undefined) return; // a notification or a response
  switch (msg.method) {
    case "initialize":
      return send({ jsonrpc: "2.0", id: msg.id, result: {
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "probe", version: "0.0.1" },
      } });
    case "tools/list":
      return send({ jsonrpc: "2.0", id: msg.id, result: { tools: [TOOL] } });
    case "tools/call": {
      const text = String(msg.params?.arguments?.text ?? "");
      return send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `probe-echo: ${text}` }] } });
    }
    case "ping":
      return send({ jsonrpc: "2.0", id: msg.id, result: {} });
    default:
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
  }
});
