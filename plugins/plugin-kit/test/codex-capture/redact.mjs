// redact.mjs — what the Codex capture keeps, and the proof that nothing secret was kept.
// Pure functions (and scrubSecrets, the one that writes), imported by capture.mjs and tested by
// test/codex-capture.test.mjs. `node --test` loading it directly runs nothing.

import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Keys whose values are never kept, at any depth: credentials, account identity, opaque blobs. */
// rate_limits (credit balance, entitlement, usage, reset times), plan_type and user ids describe
// the account, not Codex: Jo's first capture leaked all three.
export const SENSITIVE_KEY = /(token|secret|password|passwd|authorization|cookie|credential|api[_-]?key|account[_-]?id|accountid|user[_-]?id|userid|email|encrypted_content|signature|rate_limits|plan_type|credits|balance|entitlement)/i;

const OPAQUE = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<redacted-jwt>"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "<redacted-key>"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <redacted>"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => (m.endsWith("@example.com") ? m : "user@example.com")],
  // ChatGPT user ids, encrypted message blobs, and any home path, including one Codex's
  // truncation marker cut short (/Users/so…), which the exact-path replacement cannot match.
  [/\buser-[A-Za-z0-9]{12,}/g, "user-<redacted>"],
  // Known token prefixes (Linear, GitHub, Slack), wherever they appear.
  [/\b(lin_api_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[abprs]-)[A-Za-z0-9_-]{16,}/g, "<redacted-key>"],
  [/gAAAA[A-Za-z0-9_=-]{20,}/g, "<redacted-encrypted>"],
  [/\/Users\/(?!example\b)[A-Za-z0-9._-]+/g, "/Users/example"],
];

/**
 * A redactor for one capture. `paths` maps local paths to placeholders (longest first, with and
 * without /private). `secrets` are literal strings that must never survive (the throwaway login's
 * own values); each is replaced wherever it appears.
 */
export function makeRedactor({ paths = [], secrets = [] } = {}) {
  const pairs = paths.filter(([a]) => a).flatMap(([a, b]) => [[a, b], [a.replace(/^\/private/, ""), b]])
    .sort((x, y) => y[0].length - x[0].length);
  const lits = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 8))].sort((x, y) => y.length - x.length);
  const text = (t) => {
    let s = redactEmbedded(String(t));
    for (const lit of lits) s = s.split(lit).join("<redacted-secret>");
    for (const [a, b] of pairs) s = s.split(a).join(b);
    for (const [re, rep] of OPAQUE) s = s.replace(re, rep);
    return s;
  };
  // An environment variable name with a long unbroken run is a credential pasted where a name
  // belongs (Jo's first capture held one); ordinary names are kept as evidence of the hook's env.
  // Same rule as credentialName in record.mjs: a token prefix in any segment, or a 20+ alphanumeric
  // run holding a digit or changing letter case between more than a third of its neighbours. One-case
  // words and CamelCase names are kept.
  const dense = (r) => [...r].slice(1).filter((c, i) => (c >= "a") !== (r[i] >= "a")).length > (r.length - 1) / 3;
  const envName = (n) => (typeof n === "string" && (/(lin_api_|gh[pousr]_|github_pat_|xox[abprs]-)/i.test(n)
    || (n.match(/[A-Za-z0-9]{20,}/g) ?? []).some((r) => /\d/.test(r) || dense(r))) ? "<redacted>" : n);
  const value = (v, key = "") => {
    if (key === "envNames" && Array.isArray(v)) return v.map((n) => text(envName(n)));
    if (key && SENSITIVE_KEY.test(key) && v !== null && v !== undefined && v !== "") return "<redacted>";
    if (typeof v === "string") {
      // A string that is itself JSON (an MCP tool's text result) is redacted as structure.
      const trimmed = v.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try { return JSON.stringify(value(JSON.parse(trimmed))); } catch { /* not JSON; fall through */ }
      }
      return text(v);
    }
    if (Array.isArray(v)) return v.map((x) => value(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), value(x, k)]));
    return v;
  };
  /** A JSON document, or JSON lines: each parsed value is redacted by key, then re-serialized. */
  const json = (raw) => {
    const s = String(raw);
    try { return JSON.stringify(value(JSON.parse(s)), null, 2); } catch { /* not one JSON value */ }
    return s.split("\n").map((line) => {
      if (!line.trim()) return line;
      try { return JSON.stringify(value(JSON.parse(line))); } catch { return text(line); }
    }).join("\n");
  };
  return { text, value, json };
}

/**
 * Sensitive keys inside JSON that sits in a longer text (serialized, possibly escaped as \"key\"):
 * each one's whole value, a string, number, literal or a nested object or list, becomes "<redacted>".
 */
export function redactEmbedded(s) {
  const keyRe = /(\\*")([A-Za-z_][A-Za-z0-9_]*)\1\s*:\s*/g;
  let out = "";
  let last = 0;
  for (let m = keyRe.exec(s); m; m = keyRe.exec(s)) {
    if (!SENSITIVE_KEY.test(m[2])) continue;
    const q = m[1];
    const start = m.index + m[0].length;
    const end = valueEnd(s, start, q);
    if (end <= start) continue;
    out += s.slice(last, start) + `${q}<redacted>${q}`;
    last = end;
    keyRe.lastIndex = end;
  }
  return out + s.slice(last);
}

/** The index just past the JSON value starting at `i`, where strings are delimited by `q`. */
function valueEnd(s, i, q) {
  if (s.startsWith(q, i)) {
    for (let j = i + q.length; j < s.length; j++) {
      if (s.startsWith(q, j) && s[j - 1] !== "\\") return j + q.length;
    }
    return s.length;
  }
  if (s[i] === "{" || s[i] === "[") {
    let depth = 0;
    let inStr = false;
    for (let j = i; j < s.length; j++) {
      if (s.startsWith(q, j) && (q.length > 1 || s[j - 1] !== "\\")) { inStr = !inStr; j += q.length - 1; continue; }
      if (inStr) continue;
      if (s[j] === "{" || s[j] === "[") depth++;
      else if (s[j] === "}" || s[j] === "]") { depth--; if (depth === 0) return j + 1; }
    }
    return s.length;
  }
  const lit = /^(-?[0-9][0-9.eE+-]*|true|false|null)/.exec(s.slice(i));
  return lit ? i + lit[0].length : i;
}

/** Every string leaf of a parsed auth.json (or any JSON) at least 8 characters long. */
export function secretLeaves(obj) {
  const out = [];
  const walk = (v) => {
    if (typeof v === "string") { if (v.length >= 8) out.push(v); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(obj);
  return out;
}

/** The names of the files (from { name: text }) that contain any of `needles`. */
export function filesContaining(files, needles) {
  const ns = needles.filter((n) => typeof n === "string" && n.length >= 8);
  return Object.entries(files).filter(([, t]) => ns.some((n) => t.includes(n))).map(([name]) => name);
}

/**
 * Overwrite, in place and byte for byte, every occurrence of each secret in every regular file
 * under `dir` (links are not followed), except the paths in `skip`. Each occurrence becomes the
 * same number of "X" bytes, so a database file keeps its size. Nothing is deleted.
 * Returns the files that held a secret. The one function here that touches the disk; the
 * capture's `dispose` step calls it, and its test runs it on a scratch folder.
 */
export function scrubSecrets(dir, secrets, skip = [], { write = true, failures = null } = {}) {
  const ns = [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 8))].map((s) => Buffer.from(s));
  const hit = [];
  const base = realpathSync(dir);
  const walk = (d) => {
    const names = write ? guardedList(d, d.slice(base.length + 1), failures) : (() => {
      try { return readdirSync(d); } catch (e) { if (!failures) throw e; failures.push(`${d.slice(base.length + 1) || "."}/ (${e.code ?? e.message})`); return null; }
    })();
    if (names === null) return;
    for (const name of names) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      // Links are never followed, and a file whose real path is outside `dir` is never written.
      else if (st.isFile() && !skip.includes(p) && realpathSync(p).startsWith(`${base}/`)) {
        const scrub = (buf) => {
          let changed = false;
          for (const n of ns) {
            for (let i = buf.indexOf(n); i !== -1; i = buf.indexOf(n, i + n.length)) { buf.fill(0x58, i, i + n.length); changed = true; }
          }
          return changed ? buf : null;
        };
        if (!write) {
          // Checking only: an unreadable file is a failure to report, never a pass.
          let buf = null;
          try { buf = readFileSync(p); } catch (e) { if (!failures) throw e; failures.push(`${p.slice(base.length + 1)} (${e.code ?? e.message})`); }
          if (buf && scrub(buf)) hit.push(p);
        } else if (failures) {
          if (guardedOverwrite(p, p.slice(base.length + 1), scrub, failures)) hit.push(p);
        } else {
          const buf = scrub(readFileSync(p));
          if (buf) { writeFileSync(p, buf); hit.push(p); }
        }
      }
    }
  };
  if (ns.length) walk(dir);
  return hit;
}

/** Only the lines of a codex exec stdout/stderr the capture needs: hook results and the session id. */
export function keepExecLines(text) {
  return String(text).split("\n").filter((l) => /^\s*hook: /.test(l) || /session id:/i.test(l)).map((l) => l.trim()).join("\n");
}

/** SHA-256 digests (with each value's length) of the login's values: safe to hand on. */
export const digestsOf = (secrets) => [...new Set(secrets.filter((s) => typeof s === "string" && s.length >= 8))]
  .map((s) => ({ len: Buffer.byteLength(s), sha256: createHash("sha256").update(s).digest("hex") }));

/**
 * The one guarded write every cleanup step uses (R26, manager's ruling): `change(buffer)` returns the
 * new bytes, or null to leave the file alone. A file its owner cannot read or write is made so first
 * (the caller has checked it is inside the throwaway home). Any error is pushed to `failures` as
 * "<rel> (<code>)" and the caller carries on; returns whether the file was written.
 */
export function guardedOverwrite(path, rel, change, failures) {
  try {
    const st = lstatSync(path);
    if ((st.mode & 0o600) !== 0o600) chmodSync(path, st.mode | 0o600);
    const next = change(readFileSync(path));
    if (next === null) return false;
    writeFileSync(path, next);
    return true;
  } catch (e) {
    failures.push(`${rel} (${e.code ?? e.message})`);
    return false;
  }
}

/**
 * The guard for directories: the names in `dir`, after making it owner-readable, -writable and
 * -searchable (u+rwx) if it was not (the caller has checked it is inside the throwaway home). A
 * directory that still cannot be listed is pushed to `failures` as "<rel>/ (<code>)" and null is
 * returned, so the walk goes on with its siblings; without `failures` the error is thrown.
 */
export function guardedList(dir, rel, failures) {
  try {
    const st = lstatSync(dir);
    if ((st.mode & 0o700) !== 0o700) chmodSync(dir, st.mode | 0o700);
    return readdirSync(dir);
  } catch (e) {
    if (!failures) throw e;
    failures.push(`${rel || "."}/ (${e.code ?? e.message})`);
    return null;
  }
}

/** Whether `text` contains any value whose digest is listed, checking every window of each length. */
export function containsDigest(text, digests) {
  const buf = Buffer.from(String(text));
  for (const { len, sha256 } of digests) {
    for (let i = 0; i + len <= buf.length; i++) {
      if (createHash("sha256").update(buf.subarray(i, i + len)).digest("hex") === sha256) return true;
    }
  }
  return false;
}
