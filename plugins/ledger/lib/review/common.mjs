// common.mjs — what every review adapter shares: the prompt, the binary lookup, the reviewer's
// environment and scratch folder, a child-process runner with a hard timeout, and the reply parser.
//
// Adapter shape (lib/review/<lab>.mjs):
//   export const lab = "<lab>";  export const defaultBin = "<binary>";
//   export const envKeys = [ … ];  (names or `PREFIX_*` patterns the lab's CLI needs, on top of BASE_ENV_KEYS)
//   export async function run({ diff, timeoutMs, env, config }) → { verdict, findings, items, model }
//   (verdict, findings and items as parseReply returns them)
// and throws on any failure (missing binary, non-zero exit, timeout, empty reply); the caller
// records a thrown error as an `unavailable` row.
//
// Containment: a reviewer reads the diff it is handed and nothing else. Every adapter runs its CLI
// with the lab's own tool-free switch (see each adapter), in a fresh empty scratch folder (so no
// repository-scoped agent, settings, hooks or instructions are discovered), with an environment
// built from an allowlist (reviewerEnv) instead of the caller's, and LEDGER_ENABLED=0 so the
// ledger's own hooks stay out of a nested session. The prompt's "do not run tools" line is not
// relied on.

import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export const SEVERITIES = Object.freeze(["blocking", "should", "nit"]);
export const RECEIPT_HEADING = "Pattern-check receipt (what exists, how it fails)";
export const RECEIPT_MAX = 32 * 1024;

export const PROMPT = [
  "You are reviewing a code change. The unified diff follows.",
  "Review it for bugs, security problems and broken contracts (APIs, schemas, callers the diff does not update).",
  "Do not run tools or change files; read the diff only.",
  "Reply with the findings as a numbered markdown list, one finding per item with the file and line, most serious first.",
  "Start every finding with its severity in square brackets: [blocking] must be fixed before merging, [should] ought to be fixed, [nit] optional polish.",
  `A section headed "${RECEIPT_HEADING}" may precede the diff: the author's receipt of what exists and how it fails. Check every "how it fails" row against the diff: a failure path the receipt states and the code does not have, or a silent failure path in the code the receipt does not name, is a finding tagged [blocking] fault-tolerance: at the start.`,
  'If you find nothing worth fixing, the first line of your reply is the single word PASS. After it, the only thing allowed is what you could not check, each on its own line starting with "Not checked:". Any other text is recorded as a finding.',
].join("\n");

/** The receipt section that precedes the diff the labs read: '' when there is no receipt. */
export function receiptSection(text) {
  if (!text) return "";
  let body = String(text);
  if (Buffer.byteLength(body) > RECEIPT_MAX) body = `${Buffer.from(body).subarray(0, RECEIPT_MAX).toString()}\n…[receipt cut at 32 KiB]`;
  return `## ${RECEIPT_HEADING}\n\n${body.trimEnd()}\n\n## Diff\n\n`;
}

/** The binary for `lab`: env LEDGER_REVIEW_BIN_<LAB> when set, else `fallback`. */
export function binFor(lab, fallback, env = process.env) {
  return env[`LEDGER_REVIEW_BIN_${lab.toUpperCase()}`] || fallback;
}

/** Variables every reviewer keeps: process basics, locale, XDG folders, proxies and CA bundles. */
export const BASE_ENV_KEYS = Object.freeze([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TERM", "TZ", "LANG", "LC_*",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
]);

/**
 * The reviewer's environment: only the variables in BASE_ENV_KEYS and `keys` (exact names, or
 * `PREFIX_*` for every name starting with PREFIX_), plus LEDGER_ENABLED=0.
 */
export function reviewerEnv(env, keys = []) {
  const patterns = [...BASE_ENV_KEYS, ...keys];
  const exact = new Set(patterns.filter((k) => !k.endsWith("*")));
  const prefixes = patterns.filter((k) => k.endsWith("*")).map((k) => k.slice(0, -1));
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    if (v !== undefined && (exact.has(k) || prefixes.some((p) => k.startsWith(p)))) out[k] = v;
  }
  out.LEDGER_ENABLED = "0";
  return out;
}

/** Run `fn(dir)` with a fresh empty folder, removed afterwards. */
export async function withScratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), "ledger-review-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The absolute path `bin` resolves to on env.PATH (or itself when absolute and executable); null when absent. */
export function which(bin, env = process.env) {
  const ok = (p) => {
    try {
      accessSync(p, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (isAbsolute(bin) || bin.includes("/")) return ok(bin) ? bin : null;
  for (const dir of String(env.PATH ?? "").split(delimiter)) {
    if (dir && ok(join(dir, bin))) return join(dir, bin);
  }
  return null;
}

/**
 * Run `bin args` in `cwd`, writing `input` to stdin; resolve { stdout, stderr } on exit 0, reject
 * on a spawn error, a non-zero exit (with the stderr tail) or `timeoutMs`. The child leads its own
 * process group, and a timeout kills the whole group, so a CLI's own children do not outlive it.
 * A timeout or non-zero exit rejects with `err.output`: each stream's byte count and its last
 * KEEP_BYTES bytes (keptOutput), and the message names both byte counts (0.4.14).
 */
export function runProcess(bin, args, { input = "", cwd, timeoutMs, env = process.env }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = "";
    let stderr = "";
    // Bytes received per stream, and a rolling tail one byte longer than what is kept, so the
    // byte before the cut says whether the cut fell inside a line.
    const seen = { stdout: { bytes: 0, tail: Buffer.alloc(0) }, stderr: { bytes: 0, tail: Buffer.alloc(0) } };
    const take = (name, d) => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d));
      seen[name].bytes += buf.length;
      const both = Buffer.concat([seen[name].tail, buf]);
      seen[name].tail = both.length > KEEP_BYTES + 1 ? both.subarray(both.length - KEEP_BYTES - 1) : both;
    };
    const failed = (message) => {
      const err = new Error(`${message}${countsNote(seen.stdout.bytes, seen.stderr.bytes)}`);
      err.output = keptOutput(seen);
      return err;
    };
    let done = false;
    const finish = (fn) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const killGroup = () => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      killGroup();
      child.stdout.destroy();
      child.stderr.destroy();
      finish(() => reject(failed(`timed out after ${Math.round(timeoutMs / 1000)}s`)));
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d;
      take("stdout", d);
    });
    child.stderr.on("data", (d) => {
      stderr += d;
      take("stderr", d);
    });
    child.on("error", (err) => finish(() => reject(err.code === "ENOENT" ? new Error(`${bin} not found`) : err)));
    child.on("close", (code, signal) =>
      finish(() => {
        if (code === 0) resolve({ stdout, stderr });
        else reject(failed(`${bin} exited ${code ?? signal}: ${tail(stderr || stdout)}`));
      }),
    );
    child.stdin.on("error", () => {
      /* the child closed stdin early; its exit code tells the story */
    });
    child.stdin.end(input);
  });
}

// ---- Kept output of a lab that timed out or exited non-zero (0.4.14) ----
//
// Stored on its cc_reviews row as `output`: per stream a header line, then exactly the number of
// characters the header states. Each header ends `, N chars follow`, so a reader slices by length
// and lab output that imitates a header cannot move where the next stream starts.

/** Bytes kept per stream: the last 8 KiB, so a row's `output` stays near 16 KiB. */
export const KEEP_BYTES = 8192;
/** Starts a kept tail whose cut fell inside a line; what remains of that line follows. */
export const LINE_CUT = "…[line cut]";
/** Lines per stream, and characters per line, shown under an unavailable lab. */
export const SHOW_LINES = 5;
export const SHOW_CHARS = 300;

const HEADER_RE = /^(stdout|stderr): (\d+) bytes, (all kept|last \d+ kept), (\d+) chars follow$/;

function countsNote(outBytes, errBytes) {
  return ` (${outBytes} bytes on stdout, ${errBytes} on stderr; tail kept, see review status)`;
}

/**
 * One stream's kept tail from `{ bytes, tail }`, where `tail` holds up to KEEP_BYTES + 1 final
 * bytes: nothing after the cut is dropped. A cut inside a multi-byte character drops only that
 * character's leftover continuation bytes; a cut inside a line starts the text with LINE_CUT.
 * @returns {{ bytes: number, kept: number, text: string }}
 */
function keptStream({ bytes, tail }) {
  if (bytes <= KEEP_BYTES) return { bytes, kept: bytes, text: tail.toString("utf8") };
  const before = tail.length > KEEP_BYTES ? tail[tail.length - KEEP_BYTES - 1] : 0x0a;
  let keep = tail.subarray(tail.length - KEEP_BYTES);
  let skip = 0;
  while (skip < 3 && skip < keep.length && (keep[skip] & 0xc0) === 0x80) skip++;
  keep = keep.subarray(skip);
  const cutInLine = skip > 0 || before !== 0x0a;
  return { bytes, kept: keep.length, text: `${cutInLine ? LINE_CUT : ""}${keep.toString("utf8")}` };
}

/** Both streams' kept tails, from runProcess's per-stream `{ bytes, tail }`. */
export function keptOutput(seen) {
  return { stdout: keptStream(seen.stdout), stderr: keptStream(seen.stderr) };
}

/** The stored text of a keptOutput: per stream a header line, then its text. */
export function renderKeptOutput(kept) {
  return ["stdout", "stderr"]
    .map((name) => {
      const k = kept[name];
      const how = k.kept === k.bytes ? "all kept" : `last ${k.kept} kept`;
      return `${name}: ${k.bytes} bytes, ${how}, ${k.text.length} chars follow\n${k.text}`;
    })
    .join("\n");
}

/**
 * The streams of a stored `output`, read by the lengths its headers state; null when the text is
 * not in that form. Each stream is `{ header, bytes, text }`, `header` without its length.
 */
export function parseKeptOutput(output) {
  const text = String(output ?? "");
  const streams = {};
  let at = 0;
  for (const name of ["stdout", "stderr"]) {
    const end = text.indexOf("\n", at);
    const m = HEADER_RE.exec(end < 0 ? text.slice(at) : text.slice(at, end));
    if (!m || m[1] !== name || end < 0) return null;
    const length = Number(m[4]);
    const body = text.slice(end + 1, end + 1 + length);
    if (body.length !== length) return null;
    streams[name] = { header: `${name}: ${m[2]} bytes, ${m[3]}`, bytes: Number(m[2]), text: body };
    at = end + 1 + length;
    if (name === "stdout") {
      if (text[at] !== "\n") return null;
      at += 1;
    }
  }
  return at === text.length ? streams : null;
}

/**
 * The lines shown under an unavailable lab: per stream its header, then its own last SHOW_LINES
 * lines, each cut to SHOW_CHARS characters; a stream with no bytes shows its header only. A
 * stored text not in the kept form shows as its own last lines.
 * @returns {string[]}
 */
export function keptOutputLines(output) {
  const lastLines = (t) => {
    const lines = String(t).split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines.slice(-SHOW_LINES).map((l) => (l.length > SHOW_CHARS ? `${l.slice(0, SHOW_CHARS)}…` : l));
  };
  const streams = parseKeptOutput(output);
  if (!streams) return output ? lastLines(output) : [];
  return ["stdout", "stderr"].flatMap((name) => {
    const s = streams[name];
    return [s.header, ...(s.bytes ? lastLines(s.text).map((l) => `  ${l}`) : [])];
  });
}

function tail(text) {
  const t = String(text).replace(/\s+/g, " ").trim();
  return t.length > 300 ? `…${t.slice(-300)}` : t || "(no output)";
}

const PASS_LINE = /^\**\s*pass\s*\**\.?$/i;
const NOT_CHECKED_LINE = /^(?:[-*+]\s+|\d+[.)]\s+)?\**\s*not checked\s*\**\s*:/i;

/**
 * The reply as a verdict. The single word PASS → pass, no items. PASS on the first non-blank line
 * and only lines starting "Not checked:" after it (any case, optional list marker or bold) →
 * pass-with-nits, the reply kept, and one nit holding those lines. Otherwise each numbered list
 * item is one finding, its severity from a leading `[blocking]`, `[should]` or `[nit]` (any case,
 * optionally bold), untagged → should; a reply with no numbered item is one untagged finding.
 * Only nits → `pass-with-nits`; any blocking or should → `findings`.
 * @returns {{ verdict: "pass"|"pass-with-nits"|"findings", findings: string|null, items: Array<{severity, text}> }}
 */
export function parseReply(text) {
  const t = String(text ?? "").trim();
  if (!t) throw new Error("empty reply");
  const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
  if (PASS_LINE.test(lines[0])) {
    const rest = lines.slice(1);
    if (!rest.length) return { verdict: "pass", findings: null, items: [] };
    if (rest.every((l) => NOT_CHECKED_LINE.test(l))) return { verdict: "pass-with-nits", findings: t, items: [{ severity: "nit", text: rest.join("\n") }] };
  }
  const items = parseItems(t);
  const verdict = items.every((i) => i.severity === "nit") ? "pass-with-nits" : "findings";
  return { verdict, findings: t, items };
}

/** The numbered items of `text` with their severity (see parseReply); continuation lines join their item. */
export function parseItems(text) {
  const items = [];
  for (const line of String(text).split("\n")) {
    const m = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (m) items.push(m[1]);
    else if (items.length && line.trim()) items[items.length - 1] += `\n${line.trim()}`;
  }
  if (!items.length) items.push(String(text).trim());
  return items.map((raw) => {
    const tag = /^\s*\**\s*\[(blocking|should|nit)\]\s*\**\s*/i.exec(raw);
    if (!tag) return { severity: "should", text: raw.trim() };
    const rest = raw.slice(tag[0].length).trim();
    const kind = /^fault-tolerance:\s*/i.exec(rest);
    return kind ? { severity: tag[1].toLowerCase(), kind: "fault-tolerance", text: rest.slice(kind[0].length).trim() } : { severity: tag[1].toLowerCase(), text: rest };
  });
}

/** { blocking, should, nit } counts for a list of items, leaving out items marked `resolved`. */
export function severityCounts(items) {
  const c = { blocking: 0, should: 0, nit: 0 };
  for (const i of items ?? []) if (!i.resolved) c[i.severity] = (c[i.severity] ?? 0) + 1;
  return c;
}
