#!/usr/bin/env node
// record.mjs — the probe plugin's only hook command, run by Codex during a capture (capture.mjs
// copies it into the probe plugin it generates). A one-off, never run by `node --test`: it exits at
// once when NODE_TEST_CONTEXT is set.
//
//   node <plugin root>/hooks/record.mjs <tag>
//
// Saves one JSON record per call to <out>/records/: the tag (which handler fired: its matcher and
// how its command named the plugin root), the argv it got (so a `${CLAUDE_PLUGIN_ROOT}` that did
// not expand shows as itself), the plugin-root environment variables, the names of every other
// environment variable, the raw stdin and its parse. When the payload names a transcript_path
// that exists, a copy of that file as it stood is saved beside the record. Then it prints the
// output the responses file assigns to this event and tag, if any, and exits with that response's
// code. probe.json, beside this plugin's hooks folder, names <out> and the responses file.

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const tag = process.argv[2] ?? "untagged";
const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)));
let probe = {};
try {
  probe = JSON.parse(readFileSync(join(pluginRoot, "probe.json"), "utf8"));
} catch {
  // No probe.json: record nothing and allow. capture.mjs reports the missing records.
  process.exit(0);
}

function readStdin(ms) {
  return new Promise((resolve) => {
    const chunks = [];
    const done = () => resolve(Buffer.concat(chunks).toString("utf8"));
    const timer = setTimeout(done, ms);
    process.stdin.on("data", (c) => chunks.push(c));
    process.stdin.on("end", () => { clearTimeout(timer); done(); });
    process.stdin.on("error", () => { clearTimeout(timer); done(); });
  });
}

const raw = await readStdin(3000);
let parsed = null;
try { parsed = JSON.parse(raw); } catch { /* kept as raw */ }
const event = parsed?.hook_event_name ?? "unknown";
const records = join(probe.out, "records");
mkdirSync(records, { recursive: true });
const stamp = `${process.hrtime.bigint()}-${process.pid}`;
const base = join(records, `${stamp}-${event}-${tag.replace(/[^A-Za-z0-9_.-]/g, "_")}`);

let transcript = null;
const tp = parsed?.transcript_path;
if (typeof tp === "string" && tp) {
  transcript = { path: tp, exists: existsSync(tp) };
  if (transcript.exists) {
    try { copyFileSync(tp, `${base}.transcript`); transcript.copied = `${base}.transcript`; } catch (e) { transcript.copyError = e.message; }
  }
}

// A credential pasted where an environment variable name belongs: a known token prefix in any
// segment, or a 20+ character alphanumeric run holding a digit, or one whose letter case changes
// between more than a third of its neighbouring characters (random text changes about half the
// time; CamelCase words like MSBuildEnableWorkloadResolver about a quarter). An all-letter one-case
// word (ENABLE_INTERNATIONALIZATION) is a name. The same rule is in redact.mjs; this file is copied
// alone into the probe plugin, so it cannot import it.
function credentialName(n) {
  const dense = (r) => [...r].slice(1).filter((c, i) => (c >= "a") !== (r[i] >= "a")).length > (r.length - 1) / 3;
  return /(lin_api_|gh[pousr]_|github_pat_|xox[abprs]-)/i.test(n)
    || (n.match(/[A-Za-z0-9]{20,}/g) ?? []).some((r) => /\d/.test(r) || dense(r));
}

const env = {};
for (const k of ["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT", "CODEX_HOME", "CODEX_THREAD_ID", "CODEX_SESSION_ID"]) if (k in process.env) env[k] = process.env[k];

// The response for this call. probe.json names a responses file that capture.mjs rewrites between
// sessions, so it is read live. Each entry is keyed "<event>:<tag>" or "<event>" and holds one
// response or a list; `match` limits a response to calls whose raw stdin contains that text, and
// `once` to the first such call.
let responses = {};
try { responses = probe.responsesFile ? JSON.parse(readFileSync(probe.responsesFile, "utf8")) : {}; } catch { responses = {}; }
const candidates = [responses[`${event}:${tag}`], responses[event]].flat().filter(Boolean);
const spec = candidates.find((s) => !s.match || raw.includes(s.match)) ?? null;
let response = null;
if (spec) {
  const flag = join(probe.out, `once-${spec.id ?? `${event}-${tag}`}`.replace(/[^A-Za-z0-9_.-]/g, "_"));
  if (spec.once && existsSync(flag)) response = null;
  else {
    response = spec;
    if (spec.once) writeFileSync(flag, "");
  }
}

let session = null;
try { session = readFileSync(join(probe.out, "current-session"), "utf8").trim() || null; } catch { /* none */ }

writeFileSync(`${base}.json`, JSON.stringify({
  session, tag, event, argv: process.argv.slice(1), cwd: process.cwd(), pluginRoot, env,
  envNames: Object.keys(process.env).sort().map((n) => (credentialName(n) ? "<redacted>" : n)), stdin: raw, payload: parsed, transcript,
  responded: response ? { id: response.id ?? null, stdout: response.stdout ?? null, exitCode: response.exitCode ?? 0, stderr: response.stderr ?? null } : null,
}, null, 2));
appendFileSync(join(probe.out, "calls.log"), `${stamp} ${event} ${tag}\n`);

if (response) {
  if (response.stdout !== undefined) process.stdout.write(typeof response.stdout === "string" ? response.stdout : JSON.stringify(response.stdout));
  if (response.stderr) process.stderr.write(response.stderr);
  process.exit(response.exitCode ?? 0);
}
process.exit(0);
