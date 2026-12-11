// codex-shape.mjs — does the hooks file Codex will load for a plugin say what the plugin means?
//
// Pinned to codex-cli 0.175.0 (openai/codex tag rust-v0.175.0, paths under codex-rs/):
//   - Codex reads `.codex-plugin/plugin.json`, else `.claude-plugin/plugin.json`
//     (exec-server-protocol/src/protocol.rs:56-60, utils/plugins/src/plugin_namespace.rs:38-75).
//     A `hooks` entry there, a `./`-relative path or a list of them, replaces the default
//     `hooks/hooks.json` (core-plugins/src/loader.rs:1185-1252 `load_plugin_hooks`; a path not
//     starting `./` is ignored, core-plugins/src/manifest.rs:607-623). A root `plugin.json` with an
//     Agent Plugins `$schema` outranks both and is not modelled here: no plugin in this repository
//     has one.
//   - The hooks file allows only `description` and `hooks` at the top level; anything else fails
//     the parse and Codex drops the whole file (config/src/hook_config.rs:14-20 `HooksFile`,
//     deny_unknown_fields).
//   - The event map has exactly the 14 events in CODEX_EVENTS and ignores any other key
//     (protocol/src/hooks.rs:9-37).
//   - A command handler has exactly the fields in COMMAND_FIELDS (protocol/src/hooks.rs:154-178);
//     any other key is ignored. So
//     `args` leaves Codex running the bare command, and `if` leaves the handler running on every
//     match. A field of the wrong type fails the parse, which also drops the whole file.
//
// Rules, in order (plan U2): 1 top-level keys ⊆ {description, hooks}, else fail; 2 an event Codex
// does not have is a warning and its handlers are not read further; 3 for an event Codex has,
// a handler with a key outside the command fields, `args`, `if`, or a field of the wrong type
// fails; 4 a Codex-only hooks file that differs from `hooks/hooks.json` other than by dropping
// top-level keys rule 1 rejects fails. (U2b) The one other allowed difference: entries the plugin
// declares in `hooks/codex-only-entries.json`, a list of { event, matcher, command }. Each is one
// group in the Codex-only file, `{ matcher, hooks: [one command handler] }`, removed before the
// comparison; a declared entry the file lacks fails, and so does one whose script path, after
// `${PLUGIN_ROOT}` substitution, is not a file in the plugin. Neither harness reads the list.
//
// Usage, from the repository root: node plugins/plugin-kit/lib/codex-shape.mjs plugins/<name>...
// (prints each result; exit 1 on any failure, including a plugin folder that does not exist)

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

export const CODEX_EVENTS = Object.freeze([
  "PreModelRequest", "PostModelRequest", "PreToolUse", "PermissionRequest", "PostToolUse", "PreCompact", "PostCompact", "SessionStart",
  "SessionEnd", "UserPromptSubmit", "SubagentStart", "SubagentStop", "Stop", "Interrupt",
]);

const TOP_LEVEL = new Set(["description", "hooks"]);
const DEFAULT_HOOKS = "hooks/hooks.json";

/** The command handler's fields and the JSON type each must have (protocol/src/hooks.rs, `Command`). */
const COMMAND_FIELDS = Object.freeze({
  type: "string",
  command: "string",
  commandWindows: "string",
  command_windows: "string",
  timeout: "uint",
  async: "boolean",
  statusMessage: "string",
  onFailure: ["continue", "block"],
  additionalContextLimit: "uint",
});

/** Why a key Codex ignores changes what the handler does, for the keys plugins have used. */
/** The command fields declared Option<…> (protocol/src/hooks.rs:154-178): null is accepted. */
const NULLABLE = new Set(["commandWindows", "command_windows", "timeout", "statusMessage", "onFailure", "additionalContextLimit"]);

const IGNORED_KEY_REASON = {
  args: "Codex's command handler has no `args`, so it would run the bare command",
  if: "Codex ignores `if`, so the handler would run on every match, not only the ones the condition selects",
};

// Codex reads timeout as u64 and additionalContextLimit as usize (64-bit here). A JSON number
// read into a double cannot tell 2^64 - 1 from 2^64, so every number keeps its source text
// (JSON.parse's reviver context, Node 21+) and unsigned fields are judged on those exact digits:
// an integer literal no larger than U64_MAX. A fraction or exponent (5.0, 1e3) fails because
// serde_json, Codex's JSON reader, is documented to read such a literal as a float, which a u64
// field rejects; that rests on serde_json's documentation, not on a run of Codex.
// Without the source text (an older Node), the check falls back to the strict bound: any value
// that reads as 2^64 or more fails, the exact maximum included. A false alarm, never a false pass.
const U64_MAX = 2n ** 64n - 1n;
export class RawNumber {
  constructor(value, source) { this.value = value; this.source = source; }
}
/** Why `v` is not a valid u64 field value, or null when it is. */
export function uintProblem(v) {
  if (!(v instanceof RawNumber)) return "not a non-negative integer";
  if (typeof v.source !== "string") {
    return Number.isInteger(v.value) && v.value >= 0 && v.value < 2 ** 64 ? null : "not a non-negative integer below 2^64 (the source digits were not available, so the exact maximum is refused too)";
  }
  if (!/^-?[0-9]+$/.test(v.source)) return "not a non-negative integer literal: serde_json is documented (not run here) to read a fraction or exponent as a float, which this u64 field rejects";
  return /^(0|[1-9][0-9]*)$/.test(v.source) && BigInt(v.source) <= U64_MAX ? null : "not a non-negative integer of at most 18446744073709551615";
}

const isType = (value, type) =>
  Array.isArray(type) ? type.includes(value) : type === "uint" ? uintProblem(value) === null : typeof value === type;
const typeName = (type) =>
  Array.isArray(type) ? `one of ${type.map((t) => JSON.stringify(t)).join(", ")}` : type === "uint" ? "a non-negative integer of at most 18446744073709551615" : `a ${type}`;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof RawNumber);

function readJson(path) {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8"), (_k, v, ctx) => (typeof v === "number" ? new RawNumber(v, ctx?.source) : v)) };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * The hooks files Codex loads for the plugin at `dir`, as plugin-relative paths, or failures.
 * @returns {{ manifest: string|null, files: string[], failures: string[] }}
 */
export function codexHooksFiles(dir) {
  const manifest = [".codex-plugin/plugin.json", ".claude-plugin/plugin.json"].find((m) => existsSync(join(dir, m))) ?? null;
  const fallback = existsSync(join(dir, DEFAULT_HOOKS)) ? [DEFAULT_HOOKS] : [];
  if (!manifest) return { manifest, files: fallback, failures: [] };
  const read = readJson(join(dir, manifest));
  if (read.error) return { manifest, files: [], failures: [`${manifest}: not JSON (${read.error})`] };
  const hooks = read.value?.hooks;
  if (hooks === undefined) return { manifest, files: fallback, failures: [] };
  const paths = typeof hooks === "string" ? [hooks] : hooks;
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === "string")) {
    return { manifest, files: [], failures: [`${manifest}: hooks is not a path or a list of paths; this check reads hooks files by path only`] };
  }
  const files = [];
  const failures = [];
  for (const p of paths) {
    const rel = p.startsWith("./") ? p.slice(2) : null;
    if (!rel || rel.split("/").includes("..")) failures.push(`${manifest}: hooks path ${JSON.stringify(p)} must start with ./ and stay inside the plugin; Codex ignores it`);
    else if (!existsSync(join(dir, rel))) failures.push(`${manifest}: hooks path ${JSON.stringify(p)} does not exist`);
    else files.push(rel);
  }
  return { manifest, files, failures };
}

/** Rule 3 over one handler of an event Codex has. */
function checkHandler(at, h, failures) {
  if (!isObject(h)) return failures.push(`${at}: not an object; Codex drops the whole file`);
  if (h.type !== "command") return failures.push(`${at}: type ${JSON.stringify(h.type)}; this check accepts command handlers only`);
  if (typeof h.command !== "string" || h.command.trim() === "") failures.push(`${at}: command is missing or not a non-empty string; Codex drops the whole file`);
  if ("commandWindows" in h && "command_windows" in h) failures.push(`${at}: both commandWindows and command_windows; they are one field to Codex, which drops the whole file over the duplicate`);
  for (const [key, value] of Object.entries(h)) {
    const type = COMMAND_FIELDS[key];
    if (!type) failures.push(`${at}: key ${JSON.stringify(key)}: ${IGNORED_KEY_REASON[key] ?? "not a Codex command-handler field, so Codex ignores it"}`);
    // Option<…> fields accept null; `async` (a bool with a default) and `command` do not.
    else if (key !== "command" && !(value === null && NULLABLE.has(key)) && !isType(value, type)) failures.push(`${at}.${key}: ${type === "uint" ? uintProblem(value) : `not ${typeName(type)}`}; Codex drops the whole file`);
  }
}

/** Rules 1 to 3 over one parsed hooks file. Messages are prefixed with `rel`. */
function checkFile(rel, json, failures, warnings) {
  if (!isObject(json)) return failures.push(`${rel}: not a JSON object; Codex drops the whole file`);
  // Rule 1.
  for (const key of Object.keys(json)) {
    if (!TOP_LEVEL.has(key)) failures.push(`${rel}: top-level key ${JSON.stringify(key)}; Codex allows only description and hooks and drops the whole file`);
  }
  // description is Option<String>; hooks has a default but is not optional, so null fails.
  if (json.description !== undefined && json.description !== null && typeof json.description !== "string") failures.push(`${rel}: description: not a string; Codex drops the whole file`);
  if (json.hooks === null) return failures.push(`${rel}: hooks is not an object; Codex drops the whole file`);
  const events = json.hooks ?? {};
  if (!isObject(events)) return failures.push(`${rel}: hooks is not an object; Codex drops the whole file`);
  for (const [event, groups] of Object.entries(events)) {
    // Rule 2.
    if (!CODEX_EVENTS.includes(event)) {
      warnings.push(`${rel}: event ${event} does not exist in Codex; its handlers never run there`);
      continue;
    }
    // Rule 3.
    if (!Array.isArray(groups)) {
      failures.push(`${rel}: hooks.${event} is not a list; Codex drops the whole file`);
      continue;
    }
    groups.forEach((group, g) => {
      const at = `${rel}: hooks.${event}[${g}]`;
      if (!isObject(group)) return failures.push(`${at}: not an object; Codex drops the whole file`);
      if (group.matcher != null && typeof group.matcher !== "string") failures.push(`${at}.matcher: not a string; Codex drops the whole file`);
      if (group.hooks === null) return failures.push(`${at}.hooks: not a list; Codex drops the whole file`);
      const handlers = group.hooks ?? [];
      if (!Array.isArray(handlers)) return failures.push(`${at}.hooks: not a list; Codex drops the whole file`);
      handlers.forEach((h, i) => checkHandler(`${at}.hooks[${i}]`, h, failures));
    });
  }
}

/**
 * The Codex shape check for the plugin at `dir`.
 * @returns {{ plugin: string, manifest: string|null, files: string[], failures: string[], warnings: string[] }}
 */
export function checkCodexShape(dir) {
  // A path that is not a folder is a mistake in the call, never a plugin with no hooks.
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { plugin: basename(resolve(dir)), manifest: null, files: [], failures: [`${dir}: no such plugin folder`], warnings: [] };
  }
  const { manifest, files, failures } = codexHooksFiles(dir);
  const warnings = [];
  for (const rel of files) {
    const read = readJson(join(dir, rel));
    if (read.error) {
      failures.push(`${rel}: not JSON (${read.error}); Codex drops the whole file`);
      continue;
    }
    checkFile(rel, read.value, failures, warnings);
    // Rule 4: a Codex-only file is hooks.json with only the top-level keys Codex rejects removed.
    // Only a file named by .codex-plugin/plugin.json is a Codex-only copy; a path in the Claude
    // manifest is read by both hosts and mirrors nothing.
    if (rel === DEFAULT_HOOKS || manifest !== ".codex-plugin/plugin.json") continue;
    // A Codex-only file exists only to mirror hooks/hooks.json, so a missing source is a failure,
    // never a skip: without it Claude Code loads none of the plugin's hooks or mods.
    if (!existsSync(join(dir, DEFAULT_HOOKS))) {
      failures.push(`${rel}: is a Codex-only copy of ${DEFAULT_HOOKS}, which is missing; Claude Code would load no hooks and no mods`);
      continue;
    }
    const claude = readJson(join(dir, DEFAULT_HOOKS));
    if (claude.error) {
      failures.push(`${DEFAULT_HOOKS}: not JSON (${claude.error}); cannot compare ${rel} with it`);
      continue;
    }
    const expected = Object.fromEntries(Object.entries(claude.value ?? {}).filter(([k]) => TOP_LEVEL.has(k)));
    const declared = readDeclared(dir, failures);
    if (declared === null) continue;
    if (!isDeepStrictEqual(withoutDeclared(dir, rel, read.value, declared, failures), expected)) {
      failures.push(`${rel}: differs from ${DEFAULT_HOOKS} other than by dropping its top-level keys Codex rejects; make it ${DEFAULT_HOOKS} without them`);
    }
  }
  // Declared entries live only in a Codex-only file. When Codex loads the shared hooks.json (no
  // .codex-plugin manifest, one without a hooks entry, or one naming ./hooks/hooks.json), rule 4
  // never compares anything, so the declarations themselves fail here (R15).
  const codexOnly = manifest === ".codex-plugin/plugin.json" && files.some((rel) => rel !== DEFAULT_HOOKS);
  if (!codexOnly && existsSync(join(dir, DECLARED))) {
    failures.push(`${DECLARED}: declares Codex-only entries, but Codex loads no Codex-only hooks file for this plugin (${files.length ? `only ${files.join(", ")}` : "no hooks file"}), so it never loads them`);
  }
  return { plugin: basename(resolve(dir)), manifest, files, failures, warnings };
}

const DECLARED = "hooks/codex-only-entries.json";
const ENTRY_KEYS = ["command", "event", "matcher"];

/** The declared Codex-only entries: [] when the file is absent, null (with a failure) when malformed. */
function readDeclared(dir, failures) {
  if (!existsSync(join(dir, DECLARED))) return [];
  let list;
  try { list = JSON.parse(readFileSync(join(dir, DECLARED), "utf8")); } catch (e) {
    failures.push(`${DECLARED}: not JSON (${e.message})`);
    return null;
  }
  const ok = Array.isArray(list) && list.every((e) => isObject(e)
    && isDeepStrictEqual(Object.keys(e).sort(), ENTRY_KEYS) && ENTRY_KEYS.every((k) => typeof e[k] === "string" && e[k] !== ""));
  if (!ok) {
    failures.push(`${DECLARED}: must be a list of { "event", "matcher", "command" }, each a non-empty string and nothing else`);
    return null;
  }
  return list;
}

/** The Codex-only file with each declared entry's group removed; failures for a missing entry or script. */
function withoutDeclared(dir, rel, json, declared, failures) {
  if (declared.length === 0 || !isObject(json)) return json;
  // A file with no hook map has none of the declared entries (R15); each is reported missing.
  const hooks = isObject(json.hooks) ? Object.fromEntries(Object.entries(json.hooks).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])) : {};
  for (const e of declared) {
    const name = `${e.event} ${JSON.stringify(e.matcher)}`;
    const groups = Array.isArray(hooks[e.event]) ? hooks[e.event] : [];
    const at = groups.findIndex((g) => isObject(g) && g.matcher === e.matcher && Array.isArray(g.hooks)
      && g.hooks.length === 1 && isObject(g.hooks[0]) && g.hooks[0].command === e.command);
    if (at === -1) failures.push(`${DECLARED}: declares ${name} ${JSON.stringify(e.command)}, which ${rel} does not have`);
    else {
      groups.splice(at, 1);
      if (groups.length === 0) delete hooks[e.event];
    }
    const script = /\$\{(?:CLAUDE_)?PLUGIN_ROOT\}\/([^"'\s]+)/.exec(e.command)?.[1];
    if (!script) failures.push(`${DECLARED}: ${name} names no script under \${PLUGIN_ROOT} or \${CLAUDE_PLUGIN_ROOT}, so its file cannot be checked`);
    else if (script.split("/").includes("..") || !existsSync(join(dir, script)) || !statSync(join(dir, script)).isFile()) {
      failures.push(`${DECLARED}: ${name} runs ${script}, which is not a file in the plugin`);
    }
  }
  return isObject(json.hooks) ? { ...json, hooks } : json;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage, from the repository root: node plugins/plugin-kit/lib/codex-shape.mjs plugins/<name>...");
    process.exit(2);
  }
  let failed = false;
  for (const dir of dirs) {
    const r = checkCodexShape(dir);
    console.log(`${r.failures.length ? "fail" : "pass"}: ${r.plugin} (${r.files.length ? r.files.join(", ") : "no hooks file"})`);
    for (const f of r.failures) console.log(`  fail: ${f}`);
    for (const w of r.warnings) console.log(`  warn: ${w}`);
    failed ||= r.failures.length > 0;
  }
  process.exit(failed ? 1 : 0);
}
