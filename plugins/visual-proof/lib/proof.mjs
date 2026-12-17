// proof.mjs — the `Visual proof:` lines of a message, and whether each one counts.
//
//   proofLines(text)                      every line of its own, outside code fences, that starts
//                                         `Visual proof:` (after optional indent, a list marker or
//                                         bold), parsed: { kind: "path", path, what } |
//                                         { kind: "none", reason } | { kind: "bad", why }
//   checkProof(text, { lastEdit, home })  { found, accepted, rejected }: accepted lines settle the
//                                         edits checked against them; rejected ones carry why
//   mediaKind(bytes)                      "png" "jpeg" "gif" "webp" "heic" "mp4" "mov" "webm" or null
//
// The forms: `Visual proof: <absolute path> — <what it shows>` and `Visual proof: none — <reason>`.
// The dash may be an em dash, an en dash, `-` or `--` with spaces around it; the path may sit in
// backticks or quotes, start with `file://`, or with `~/` (taken from HOME). `none` needs a reason.
// A path counts when the file exists, is a regular file, its leading bytes are one of the media
// kinds above, and its mtime is at or after the time of `lastEdit` (the last unsettled visible
// edit). Never throws: a file that cannot be read is a rejected line with that reason.

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const LINE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?visual proof:(?:\*\*|__)?\s*(.*?)\s*$/i;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const DASH = /\s+(?:—|–|--|-)\s+/;
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
const NOT_LISTED_BRANDS = new Set(["avif", "avis"]);
const OLD_MOV_ATOMS = new Set(["moov", "mdat", "wide", "free", "skip", "pnot"]);

/** The media kind of a file's leading bytes, or null when it is not an image or video this accepts. */
export function mediaKind(b) {
  if (!b || b.length < 4) return null;
  const ascii = (from, to) => Buffer.from(b.subarray(from, to)).toString("latin1");
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  if (b.length >= 12 && ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (HEIC_BRANDS.has(brand)) return "heic";
    if (NOT_LISTED_BRANDS.has(brand)) return null;
    return brand === "qt  " ? "mov" : "mp4";
  }
  if (b.length >= 8 && OLD_MOV_ATOMS.has(ascii(4, 8))) return "mov";
  return null;
}

const unwrap = (s) => {
  let t = s.trim();
  for (let i = 0; i < 2; i++) {
    const m = /^(`+|["'<])(.*)(\1|>)$/.exec(t);
    if (m && (m[1] !== "<" || m[3] === ">")) t = m[2].trim();
  }
  return t.replace(/^file:\/\//, "");
};

/** Every `Visual proof:` line outside code fences, parsed. */
export function proofLines(text) {
  if (typeof text !== "string") return [];
  const out = [];
  let fence = null;
  for (const raw of text.split(/\r?\n/)) {
    const f = FENCE.exec(raw);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && raw.trim() === f[1]) fence = null;
      continue;
    }
    if (fence) continue;
    const m = LINE.exec(raw);
    if (!m) continue;
    const body = m[1];
    const line = raw.trim();
    const none = /^(?:`)?none(?:`)?\b\s*(.*)$/i.exec(body);
    if (none) {
      const reason = none[1].replace(/^(?:—|–|--|-|:)\s*/, "").trim();
      out.push(reason ? { line, kind: "none", reason } : { line, kind: "bad", why: "`Visual proof: none` needs a reason after the dash" });
      continue;
    }
    const d = DASH.exec(body);
    const pathPart = unwrap(d ? body.slice(0, d.index) : body);
    const what = d ? body.slice(d.index + d[0].length).trim() : "";
    if (!pathPart) out.push({ line, kind: "bad", why: "the line names no file" });
    else out.push({ line, kind: "path", path: pathPart, what });
  }
  return out;
}

function head(path, n = 16) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/** Why the file at `path` does not count against `lastEdit`, or null when it does. */
export function fileProblem(path, lastEdit, { home } = {}) {
  let p = path;
  if (p === "~" || p.startsWith("~/")) {
    if (!home) return `\`${path}\` starts with ~ and HOME is not set`;
    p = join(home, p.slice(1));
  }
  if (!isAbsolute(p)) return `\`${path}\` is not an absolute path`;
  let st;
  try {
    st = statSync(p);
  } catch (err) {
    return err?.code === "ENOENT" ? `\`${p}\` does not exist` : `\`${p}\` cannot be read (${err?.code ?? err?.message ?? err})`;
  }
  if (!st.isFile()) return `\`${p}\` is not a regular file`;
  let bytes;
  try {
    bytes = head(p);
  } catch (err) {
    return `\`${p}\` cannot be read (${err?.code ?? err?.message ?? err})`;
  }
  if (!mediaKind(bytes)) return `\`${p}\` is not an image or video`;
  if (lastEdit && st.mtimeMs < lastEdit.ms) return `\`${p}\` is older than \`${lastEdit.path}\`, edited at ${new Date(lastEdit.ms).toISOString()}`;
  return null;
}

/**
 * Check every proof line of `text` against `lastEdit` ({ path, ms }). Returns { found, accepted,
 * rejected }: accepted lines are { line, kind, path?, reason? }, rejected are { line, why }.
 */
export function checkProof(text, { lastEdit = null, home } = {}) {
  const lines = proofLines(text);
  const accepted = [];
  const rejected = [];
  for (const l of lines) {
    if (l.kind === "bad") rejected.push({ line: l.line, why: l.why });
    else if (l.kind === "none") accepted.push(l);
    else {
      let why;
      try {
        why = fileProblem(l.path, lastEdit, { home });
      } catch (err) {
        why = `\`${l.path}\` cannot be checked (${err?.message ?? err})`;
      }
      if (why) rejected.push({ line: l.line, why });
      else accepted.push(l);
    }
  }
  return { found: lines.length > 0, accepted, rejected };
}
