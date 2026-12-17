// visible.mjs — which paths a tool call changed that a person can see.
//
//   visibleEdits(payload, { readFile, gitShow, tmpRoots, home }) → absolute paths, in call order
//
// The paths come from lib/harness.mjs filesTouched for Edit, Write, MultiEdit and apply_patch
// (relative apply_patch paths are taken from payload.cwd), and for Bash only from the targets of
// `>`, `>>`, `tee`, `sed -i` and `perl -i` (bashTargets). A `cd <dir>` earlier in the same command
// moves the base for relative targets. A target holding a variable or a command substitution is
// skipped: its path is not known.
//
// A path is visible (isVisiblePath) when it is not excluded and:
//   - its extension is .tsx .jsx .vue .svelte .astro .css .scss .html .svg .storyboard .xib, or it
//     is .xml under res/layout, res/drawable or res/values (a qualifier such as values-night counts);
//   - it is .swift or .kt and a UI marker (`import SwiftUI`, `import UIKit`, `some View`,
//     `@Composable`) is in the file on disk now (first 256 KiB), in the tool's own input for that
//     file (old and new strings, written content, its patch section, the shell command), or in the
//     committed version (`git show HEAD:<path>`, 1 s limit, 2 s for the whole call), asked for only
//     when the first two miss. A native file created and deleted without a commit is not seen.
// Excluded: a path segment node_modules, test, tests, __tests__, androidTest, fixtures, evals, dist, build or
// .git (counted from cwd when the path is inside it); a name holding .test. .spec. .stories. or
// .min.; anything under payload.scratchpad_dir; anything under a temp root (the system temp
// directory and /tmp) unless it is inside payload.cwd. /private/tmp and /private/var are the same
// places as /tmp and /var.
//
// Never throws on a payload of any shape: anything it cannot read gives no paths.

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { filesTouched, shellCommand } from "./harness.mjs";

export const READ_MAX_BYTES = 256 * 1024;
export const GIT_TIMEOUT_MS = 1_000;
export const GIT_BUDGET_MS = 2_000;
const ALWAYS = new Set([".tsx", ".jsx", ".vue", ".svelte", ".astro", ".css", ".scss", ".html", ".svg", ".storyboard", ".xib"]);
const NATIVE = new Set([".swift", ".kt"]);
const ANDROID_RES = /(?:^|\/)res\/(?:layout|drawable|values)(?:-[^/]+)?\//;
const UI_MARKER = /import\s+SwiftUI\b|import\s+UIKit\b|\bsome\s+View\b|@Composable\b/;
const EXCLUDED_DIRS = new Set(["node_modules", "test", "tests", "__tests__", "androidTest", "fixtures", "evals", "dist", "build", ".git"]);
const EXCLUDED_NAME = /\.(?:test|spec|stories|min)\./;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The path with macOS's /private prefix on /tmp and /var removed, so both spellings compare equal. */
export function canon(p) {
  return p.replace(/^\/private\/(tmp|var)(?=\/|$)/, "/$1");
}

const under = (path, dir) => {
  if (typeof dir !== "string" || !dir) return false;
  const a = canon(resolve(path));
  const d = canon(resolve(dir));
  return a === d || a.startsWith(d.endsWith("/") ? d : `${d}/`);
};

/** The first 256 KiB of a regular file as text, or null. */
export function readHead(path, max = READ_MAX_BYTES) {
  let fd;
  try {
    if (!statSync(path).isFile()) return null;
    fd = openSync(path, "r");
    const buf = Buffer.alloc(max);
    const n = readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The committed text of `path` (`git show HEAD:./<path>` from its nearest existing folder), or
 * null when git is missing, the folder is in no repository, the path is not committed, or git
 * takes longer than `timeoutMs`.
 */
export function gitShowHead(path, { timeoutMs = GIT_TIMEOUT_MS } = {}) {
  try {
    let dir = dirname(path);
    while (!existsSync(dir) && dir !== dirname(dir)) dir = dirname(dir);
    const rel = relative(dir, path);
    const r = spawnSync("git", ["-C", dir, "show", `HEAD:./${rel}`], { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    return !r.error && r.status === 0 && typeof r.stdout === "string" ? r.stdout.slice(0, READ_MAX_BYTES) : null;
  } catch {
    return null;
  }
}

/** Whether `path` is excluded whatever its type. */
function excluded(path, { cwd, scratchpad, tmpRoots }) {
  if (under(path, scratchpad)) return true;
  const inCwd = under(path, cwd);
  if (!inCwd && (tmpRoots ?? []).some((t) => under(path, t))) return true;
  if (EXCLUDED_NAME.test(basename(path))) return true;
  const shown = inCwd ? relative(canon(resolve(cwd)), canon(resolve(path))) : path;
  return shown.split("/").some((seg) => EXCLUDED_DIRS.has(seg));
}

/**
 * Whether `path` is a visible file. ctx: { cwd, scratchpad, tmpRoots, inputText, readFile,
 * gitShow, budget } — readFile and gitShow are asked only for .swift and .kt, in that order, and
 * only when the input text has no marker.
 */
export function isVisiblePath(path, ctx = {}) {
  if (typeof path !== "string" || !path) return false;
  if (excluded(path, ctx)) return false;
  const ext = extname(path).toLowerCase();
  if (ALWAYS.has(ext)) return true;
  if (ext === ".xml") return ANDROID_RES.test(path);
  if (!NATIVE.has(ext)) return false;
  if (typeof ctx.inputText === "string" && UI_MARKER.test(ctx.inputText)) return true;
  const disk = (ctx.readFile ?? readHead)(path);
  if (typeof disk === "string" && UI_MARKER.test(disk)) return true;
  const budget = ctx.budget ?? { left: GIT_BUDGET_MS };
  if (budget.left <= 0) return false;
  const started = Date.now();
  const committed = (ctx.gitShow ?? gitShowHead)(path, { timeoutMs: Math.min(GIT_TIMEOUT_MS, budget.left) });
  budget.left -= Date.now() - started;
  return typeof committed === "string" && UI_MARKER.test(committed);
}

const PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/;

/** Each file of an apply_patch text → the text of its own section (a move shares its update's). */
export function patchSections(patch) {
  const out = new Map();
  if (typeof patch !== "string") return out;
  let current = [];
  let names = [];
  const flush = () => {
    const text = current.join("\n");
    for (const n of names) out.set(n, (out.get(n) ? `${out.get(n)}\n` : "") + text);
  };
  for (const raw of patch.split("\n")) {
    const line = raw.trimEnd();
    const m = PATCH_HEADER.exec(line);
    if (m && m[1] !== "Move to") {
      flush();
      current = [];
      names = [m[2]];
      continue;
    }
    if (m) names.push(m[2]);
    else if (line === "*** End Patch") {
      flush();
      current = [];
      names = [];
      continue;
    }
    current.push(line);
  }
  flush();
  return out;
}

// ---- the shell ----

/**
 * Words and operators of a shell command, enough to find write targets: quotes, escapes,
 * comments, `$(…)` and backticks (marked as variable), redirections, and heredoc bodies (skipped).
 */
function tokenize(command) {
  const out = [];
  const s = command;
  let i = 0;
  const heredocs = [];
  let word = null;
  const startWord = () => (word ??= { t: "word", v: "", hasVar: false, quoted: false });
  const endWord = () => {
    if (word) out.push(word);
    word = null;
  };
  const skipHeredocs = () => {
    // i is just past a newline: skip each pending heredoc body up to its delimiter line.
    while (heredocs.length) {
      const { delim, strip } = heredocs.shift();
      while (i < s.length) {
        let end = s.indexOf("\n", i);
        if (end === -1) end = s.length;
        const line = s.slice(i, end);
        i = end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
      }
    }
  };
  while (i < s.length) {
    const c = s[i];
    if (c === "\n") {
      endWord();
      out.push({ t: "op", v: ";" });
      i++;
      skipHeredocs();
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      i++;
      continue;
    }
    if (c === "#" && !word) {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (c === "\\") {
      startWord();
      if (s[i + 1] === "\n") i += 2;
      else {
        word.v += s[i + 1] ?? "";
        i += 2;
      }
      continue;
    }
    if (c === "'") {
      startWord().quoted = true;
      const end = s.indexOf("'", i + 1);
      word.v += s.slice(i + 1, end === -1 ? s.length : end);
      i = end === -1 ? s.length : end + 1;
      continue;
    }
    if (c === '"') {
      startWord().quoted = true;
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\" && i + 1 < s.length) {
          word.v += s[i + 1];
          i += 2;
          continue;
        }
        if (s[i] === "$" || s[i] === "`") word.hasVar = true;
        word.v += s[i++];
      }
      i++;
      continue;
    }
    if (c === "$" || c === "`") {
      startWord().hasVar = true;
      if (c === "$" && s[i + 1] === "(") {
        let depth = 0;
        do {
          if (s[i] === "(") depth++;
          else if (s[i] === ")") depth--;
          word.v += s[i++];
        } while (i < s.length && depth > 0);
        continue;
      }
      if (c === "`") {
        const end = s.indexOf("`", i + 1);
        word.v += s.slice(i, end === -1 ? s.length : end + 1);
        i = end === -1 ? s.length : end + 1;
        continue;
      }
      word.v += c;
      i++;
      continue;
    }
    if (c === ">" || (c === "&" && s[i + 1] === ">")) {
      // A word of digits right before `>` is a file descriptor, not a word.
      let fd = null;
      if (word && !word.quoted && !word.hasVar && /^\d+$/.test(word.v)) {
        fd = word.v;
        word = null;
      }
      endWord();
      let j = c === "&" ? i + 2 : i + 1;
      if (s[j] === ">") j++;
      if (s[j] === "|") j++;
      if (s[j] === "&") {
        // `>&2`, `2>&1`: a descriptor copy; its operand is not a file.
        j++;
        while (j < s.length && /[0-9-]/.test(s[j])) j++;
        i = j;
        continue;
      }
      out.push({ t: "redir", v: ">", fd });
      i = j;
      continue;
    }
    if (c === "<") {
      endWord();
      if (s[i + 1] === "<" && s[i + 2] !== "<") {
        let j = i + 2;
        const strip = s[j] === "-";
        if (strip) j++;
        while (s[j] === " " || s[j] === "\t") j++;
        let delim = "";
        while (j < s.length && !/[\s;&|<>()]/.test(s[j])) delim += s[j++];
        heredocs.push({ delim: delim.replace(/^(['"])(.*)\1$/, "$2").replace(/\\/g, ""), strip });
        i = j;
        continue;
      }
      out.push({ t: "redir", v: "<" });
      i += s[i + 1] === "<" ? 3 : 1;
      continue;
    }
    if (c === "|" || c === "&" || c === ";" || c === "(" || c === ")") {
      endWord();
      const two = s.slice(i, i + 2);
      if (two === "&&" || two === "||" || two === ";;") {
        out.push({ t: "op", v: two });
        i += 2;
      } else {
        out.push({ t: "op", v: c });
        i++;
      }
      continue;
    }
    startWord().v += c;
    i++;
  }
  endWord();
  return out;
}

// Options are read from the word's value: quotes are gone before sed, perl or tee see their
// arguments, so `sed "-i"` is `sed -i`.

/** The files `sed` writes, or [] when it has no -i. */
function sedFiles(args) {
  let inPlace = false;
  let script = false;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i].v;
    if (a === "--") {
      files.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      if (a.startsWith("--in-place")) inPlace = true;
      else if (a === "--expression" || a === "--file") (script = true), i++;
      else if (a.startsWith("--expression=") || a.startsWith("--file=")) script = true;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const cluster = a.slice(1);
      for (let j = 0; j < cluster.length; j++) {
        const ch = cluster[j];
        const rest = cluster.slice(j + 1);
        if (ch === "i") {
          inPlace = true;
          // BSD's separate suffix: -i '' or -i .bak.
          if (!rest && args[i + 1] && (args[i + 1].v === "" || args[i + 1].v.startsWith("."))) i++;
          break;
        }
        if (ch === "e" || ch === "f") {
          script = true;
          if (!rest) i++;
          break;
        }
      }
      continue;
    }
    if (!script) script = true;
    else files.push(args[i]);
  }
  return inPlace ? files : [];
}

/** The files `perl -i` writes, or [] when it has no -i. */
function perlFiles(args) {
  let inPlace = false;
  let script = false;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i].v;
    if (a.startsWith("-") && a.length > 1 && a !== "--") {
      const cluster = a.slice(1);
      for (let j = 0; j < cluster.length; j++) {
        const ch = cluster[j];
        const rest = cluster.slice(j + 1);
        if (ch === "i") {
          inPlace = true;
          break;
        }
        if (ch === "e" || ch === "E") {
          script = true;
          if (!rest) i++;
          break;
        }
        if ("IMmdDxlC0".includes(ch)) break;
      }
      continue;
    }
    if (!script) script = true;
    else files.push(args[i]);
  }
  return inPlace ? files : [];
}

// Words that can stand before a command in the same segment.
const LEADING = new Set(["{", "!", "if", "elif", "then", "else", "while", "until", "do"]);

/**
 * Every file a shell command writes through `>`, `>>`, `tee`, `sed -i` or `perl -i`:
 * [{ path, base }], `base` being the folder an earlier `cd` moved to (null: the payload's cwd). A
 * `cd` inside `( … )` ends with the parentheses, one in a pipeline ends with its part of it, and one sent
 * to the background with `&` never reaches what follows.
 * `~`, `$HOME` and `${HOME}` are read as `home`. Targets holding any other variable or a
 * substitution, and /dev paths, are left out.
 */
export function bashTargets(command, { home } = {}) {
  if (typeof command !== "string") return [];
  let tokens;
  try {
    tokens = tokenize(command);
  } catch {
    return [];
  }
  const out = [];
  let base = null;
  const outer = [];
  let pipeStart = null;
  let listStart = null;
  // The path a word names, or null when the text alone does not say.
  const pathOf = (w) => {
    const rest = /^(?:~|\$HOME|\$\{HOME\})(\/.*)?$/s.exec(w.v);
    if (rest && (w.hasVar || w.v[0] === "~")) return home && !/[$`]/.test(rest[1] ?? "") ? join(home, rest[1] ?? "") : null;
    return w.hasVar || !w.v ? null : w.v;
  };
  const add = (w) => {
    const path = w ? pathOf(w) : null;
    if (path && !path.startsWith("/dev/")) out.push({ path, base });
  };
  let seg = [];
  const flush = () => {
    const words = [];
    for (let k = 0; k < seg.length; k++) {
      const t = seg[k];
      if (t.t === "redir") {
        const target = seg[k + 1]?.t === "word" ? seg[++k] : null;
        if (t.v === ">") add(target);
        continue;
      }
      words.push(t);
    }
    seg = [];
    while (words.length && !words[0].quoted && LEADING.has(words[0].v)) words.shift();
    while (words.length && !words[0].quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0].v)) words.shift();
    if (words[0] && !words[0].quoted && ["sudo", "command", "env", "nohup", "time"].includes(words[0].v)) words.shift();
    const name = words[0]?.v;
    const args = words.slice(1);
    if (name === "cd") while (args[0] && /^(?:--|-[LPe@qs]+)$/.test(args[0].v)) args.shift();
    if (name === "cd") {
      const d = args[0] ? pathOf(args[0]) : home;
      if (d) base = isAbsolute(d) ? d : base ? join(base, d) : d;
    } else if (name === "tee") {
      for (const a of args) if (!a.v.startsWith("-")) add(a);
    } else if (name === "sed" || name === "gsed") {
      for (const a of sedFiles(args)) add(a);
    } else if (name === "perl") {
      for (const a of perlFiles(args)) add(a);
    }
  };
  for (const t of tokens) {
    if (t.t !== "op") {
      seg.push(t);
      continue;
    }
    flush();
    if (t.v === "(") outer.push(base);
    else if (t.v === ")" && outer.length) base = outer.pop();
    if (t.v === "|") base = pipeStart;
    else if (t.v === "&") base = listStart;
    if (t.v !== "|") pipeStart = base;
    if (!["|", "&&", "||"].includes(t.v)) listStart = base;
  }
  flush();
  return out;
}

/** The text of the tool's own input for one file, for the native marker check. */
function inputTextFor(payload, rawPath, sections) {
  const input = payload.tool_input;
  switch (payload.tool_name) {
    case "Edit":
      return `${input.old_string ?? ""}\n${input.new_string ?? ""}`;
    case "Write":
      return typeof input.content === "string" ? input.content : "";
    case "MultiEdit":
      return Array.isArray(input.edits) ? input.edits.map((e) => `${e?.old_string ?? ""}\n${e?.new_string ?? ""}`).join("\n") : "";
    case "apply_patch":
      return sections.get(rawPath) ?? "";
    case "Bash":
      return typeof input.command === "string" ? input.command : "";
    default:
      return "";
  }
}

/** The visible files this tool call changed, absolute, in call order, each once. */
export function visibleEdits(payload, { readFile = readHead, gitShow = gitShowHead, tmpRoots = [tmpdir(), "/tmp"], home } = {}) {
  try {
    if (!isObject(payload) || !isObject(payload.tool_input)) return [];
    const cwd = typeof payload.cwd === "string" && isAbsolute(payload.cwd) ? payload.cwd : null;
    const scratchpad = typeof payload.scratchpad_dir === "string" && payload.scratchpad_dir ? payload.scratchpad_dir : null;
    const raw = [];
    if (payload.tool_name === "Bash") {
      for (const t of bashTargets(shellCommand(payload), { home })) {
        const p = t.path;
        const baseDir = t.base === null ? cwd : isAbsolute(t.base) ? t.base : cwd ? join(cwd, t.base) : null;
        if (!isAbsolute(p) && !baseDir) continue;
        raw.push({ raw: t.path, abs: isAbsolute(p) ? p : resolve(baseDir, p) });
      }
    } else {
      for (const p of filesTouched(payload) ?? []) {
        if (typeof p !== "string" || !p) continue;
        if (!isAbsolute(p) && !cwd) continue;
        raw.push({ raw: p, abs: isAbsolute(p) ? p : resolve(cwd, p) });
      }
    }
    const sections = payload.tool_name === "apply_patch" ? patchSections(payload.tool_input.command) : new Map();
    const budget = { left: GIT_BUDGET_MS };
    const out = [];
    for (const { raw: r, abs } of raw) {
      if (out.includes(abs)) continue;
      if (isVisiblePath(abs, { cwd, scratchpad, tmpRoots, inputText: inputTextFor(payload, r, sections), readFile, gitShow, budget })) out.push(abs);
    }
    return out;
  } catch {
    return [];
  }
}
