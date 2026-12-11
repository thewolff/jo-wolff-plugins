// codex-shape.test.mjs — lib/codex-shape.mjs: which hooks file Codex loads for a plugin, and the
// four ordered rules over it. The three fixtures under fixtures/codex-shape/ are the shapes the
// plan says must fail (a top-level `modules` key, `if` on a PostToolUse handler, `args` on a
// SessionStart handler). The pass over every plugin in this repository is the repository-level
// test scripts/codex-shape.test.mjs, which runs on any change under plugins/.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CODEX_EVENTS, RawNumber, checkCodexShape, codexHooksFiles, uintProblem } from "../lib/codex-shape.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "codex-shape");
const CLI = join(HERE, "..", "lib", "codex-shape.mjs");

const cmd = (script) => ({ type: "command", command: `node "\${CLAUDE_PLUGIN_ROOT}/hooks/${script}"`, timeout: 5 });

/** A throwaway plugin folder: { "rel/path": jsonValue or raw string }. */
function plugin(files) {
  const dir = mkdtempSync(join(tmpdir(), "codex-shape-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof body === "string" ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

test("codex-shape: the event list is Codex 0.175.0's fourteen", () => {
  assert.equal(CODEX_EVENTS.length, 14);
  for (const e of ["PreModelRequest", "PostModelRequest"]) assert.ok(CODEX_EVENTS.includes(e), e);
  for (const e of ["PostToolUseFailure", "PostModelSwitch", "Notification"]) assert.ok(!CODEX_EVENTS.includes(e), e);
});

test("codex-shape rule 3 (0.175.0): PreModelRequest and PostModelRequest are read; onFailure must be continue or block", () => {
  const ok = plugin({ "hooks/hooks.json": { hooks: { PreModelRequest: [{ hooks: [{ ...cmd("a.mjs"), onFailure: "block" }] }], PostModelRequest: [{ hooks: [{ ...cmd("b.mjs"), onFailure: "continue" }] }] } } });
  assert.deepEqual([checkCodexShape(ok).failures, checkCodexShape(ok).warnings], [[], []]);
  const bad = plugin({ "hooks/hooks.json": { hooks: { PreModelRequest: [{ hooks: [{ ...cmd("a.mjs"), onFailure: "never" }, { ...cmd("b.mjs"), args: ["x"] }] }] } } });
  assert.deepEqual(checkCodexShape(bad).failures, [
    'hooks/hooks.json: hooks.PreModelRequest[0].hooks[0].onFailure: not one of "continue", "block"; Codex drops the whole file',
    "hooks/hooks.json: hooks.PreModelRequest[0].hooks[1]: key \"args\": Codex's command handler has no `args`, so it would run the bare command",
  ]);
});

test("codex-shape fixture: a top-level modules key fails rule 1", () => {
  const r = checkCodexShape(join(FIXTURES, "top-level-modules"));
  assert.deepEqual(r.files, ["hooks/hooks.json"]);
  assert.deepEqual(r.failures, ['hooks/hooks.json: top-level key "modules"; Codex allows only description and hooks and drops the whole file']);
});

test("codex-shape fixture: if on a PostToolUse handler fails rule 3", () => {
  const r = checkCodexShape(join(FIXTURES, "if-on-post-tool-use"));
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /^hooks\/hooks\.json: hooks\.PostToolUse\[0\]\.hooks\[0\]: key "if": Codex ignores `if`/);
});

test("codex-shape fixture: args on a SessionStart handler fails rule 3", () => {
  const r = checkCodexShape(join(FIXTURES, "args-on-session-start"));
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /^hooks\/hooks\.json: hooks\.SessionStart\[0\]\.hooks\[0\]: key "args": .*bare command/);
});

test("codex-shape rule 2: an event Codex lacks is a warning, and its handlers' if and args are not read", () => {
  const dir = plugin({ "hooks/hooks.json": { hooks: { PostToolUseFailure: [{ matcher: "Bash", hooks: [{ ...cmd("x.mjs"), if: "Bash(ctx *)", args: ["a"] }] }], Stop: [{ hooks: [cmd("stop.mjs")] }] } } });
  const r = checkCodexShape(dir);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.warnings, ["hooks/hooks.json: event PostToolUseFailure does not exist in Codex; its handlers never run there"]);
});

test("codex-shape rule 3: unknown keys, a non-command type, a missing command and wrong field types fail", () => {
  const dir = plugin({
    "hooks/hooks.json": {
      hooks: {
        Stop: [
          { hooks: [{ ...cmd("a.mjs"), shell: "bash" }, { type: "prompt", prompt: "x" }, { type: "command", timeout: 5 }, { ...cmd("b.mjs"), timeout: 2.5, async: "yes" }] },
          { matcher: 3, hooks: [cmd("c.mjs")] },
        ],
      },
    },
  });
  assert.deepEqual(checkCodexShape(dir).failures, [
    'hooks/hooks.json: hooks.Stop[0].hooks[0]: key "shell": not a Codex command-handler field, so Codex ignores it',
    'hooks/hooks.json: hooks.Stop[0].hooks[1]: type "prompt"; this check accepts command handlers only',
    "hooks/hooks.json: hooks.Stop[0].hooks[2]: command is missing or not a non-empty string; Codex drops the whole file",
    "hooks/hooks.json: hooks.Stop[0].hooks[3].timeout: not a non-negative integer literal: serde_json is documented (not run here) to read a fraction or exponent as a float, which this u64 field rejects; Codex drops the whole file",
    "hooks/hooks.json: hooks.Stop[0].hooks[3].async: not a boolean; Codex drops the whole file",
    "hooks/hooks.json: hooks.Stop[1].matcher: not a string; Codex drops the whole file",
  ]);
});

test("codex-shape rule 3: every command-handler field Codex has passes", () => {
  const dir = plugin({ "hooks/hooks.json": { description: "d", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ ...cmd("a.mjs"), commandWindows: "x", async: false, statusMessage: "s", additionalContextLimit: 0 }] }] } } });
  assert.deepEqual(checkCodexShape(dir), { plugin: checkCodexShape(dir).plugin, manifest: null, files: ["hooks/hooks.json"], failures: [], warnings: [] });
});

test("codex-shape: .codex-plugin/plugin.json hooks replaces hooks/hooks.json, which may then keep modules", () => {
  const hooks = { Stop: [{ hooks: [cmd("stop.mjs")] }] };
  const dir = plugin({
    ".claude-plugin/plugin.json": { name: "p" },
    ".codex-plugin/plugin.json": { name: "p", hooks: "./hooks/hooks.codex.json" },
    "hooks/hooks.json": { modules: ["../mods/x.mjs"], hooks },
    "hooks/hooks.codex.json": { hooks },
  });
  const r = checkCodexShape(dir);
  assert.equal(r.manifest, ".codex-plugin/plugin.json");
  assert.deepEqual(r.files, ["hooks/hooks.codex.json"]);
  assert.deepEqual(r.failures, []);
});

test("codex-shape rule 4: a Codex-only hooks file that drifts from hooks.json fails", () => {
  const dir = plugin({
    ".codex-plugin/plugin.json": { name: "p", hooks: "./hooks/hooks.codex.json" },
    "hooks/hooks.json": { modules: ["../mods/x.mjs"], hooks: { Stop: [{ hooks: [cmd("stop.mjs")] }], SessionStart: [{ hooks: [cmd("s.mjs")] }] } },
    "hooks/hooks.codex.json": { hooks: { Stop: [{ hooks: [cmd("stop.mjs")] }] } },
  });
  assert.deepEqual(checkCodexShape(dir).failures, [
    "hooks/hooks.codex.json: differs from hooks/hooks.json other than by dropping its top-level keys Codex rejects; make it hooks/hooks.json without them",
  ]);
});

test("codex-shape rule 4: a Codex-only hooks file whose hooks/hooks.json is missing fails (R4)", () => {
  const dir = plugin({
    ".codex-plugin/plugin.json": { name: "p", hooks: "./hooks/hooks.codex.json" },
    "hooks/hooks.codex.json": { hooks: { Stop: [{ hooks: [cmd("stop.mjs")] }] } },
  });
  assert.deepEqual(checkCodexShape(dir).failures, [
    "hooks/hooks.codex.json: is a Codex-only copy of hooks/hooks.json, which is missing; Claude Code would load no hooks and no mods",
  ]);
});

test("codex-shape: without .codex-plugin, a .claude-plugin manifest with no hooks entry loads hooks/hooks.json", () => {
  const dir = plugin({ ".claude-plugin/plugin.json": { name: "p" }, "hooks/hooks.json": { hooks: {} } });
  assert.deepEqual(codexHooksFiles(dir), { manifest: ".claude-plugin/plugin.json", files: ["hooks/hooks.json"], failures: [] });
});

test("codex-shape: a plugin folder that does not exist fails; the CLI exits 1 for it (R6)", () => {
  const missing = join(tmpdir(), `codex-shape-no-such-plugin-${process.pid}`);
  assert.deepEqual(checkCodexShape(missing).failures, [`${missing}: no such plugin folder`]);
  const r = spawnSync(process.execPath, [CLI, missing], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no such plugin folder/);
});

test("codex-shape: a plugin with no hooks file passes with nothing to check", () => {
  const r = checkCodexShape(plugin({ ".claude-plugin/plugin.json": { name: "p" } }));
  assert.deepEqual([r.files, r.failures, r.warnings], [[], [], []]);
});

test("codex-shape: a manifest hooks path Codex would ignore, a missing one, or an inline object fails", () => {
  assert.match(codexHooksFiles(plugin({ ".codex-plugin/plugin.json": { hooks: "hooks/h.json" }, "hooks/h.json": { hooks: {} } })).failures[0], /must start with \.\/ .*Codex ignores it/);
  assert.match(codexHooksFiles(plugin({ ".codex-plugin/plugin.json": { hooks: "./../h.json" } })).failures[0], /must start with \.\/ and stay inside the plugin/);
  assert.match(codexHooksFiles(plugin({ ".codex-plugin/plugin.json": { hooks: "./hooks/none.json" } })).failures[0], /does not exist$/);
  assert.match(codexHooksFiles(plugin({ ".codex-plugin/plugin.json": { hooks: { hooks: {} } } })).failures[0], /by path only$/);
});

test("codex-shape: malformed JSON in the manifest or the hooks file fails, it never throws", () => {
  assert.match(checkCodexShape(plugin({ ".codex-plugin/plugin.json": "{not json" })).failures[0], /^\.codex-plugin\/plugin\.json: not JSON/);
  assert.match(checkCodexShape(plugin({ "hooks/hooks.json": "{not json" })).failures[0], /^hooks\/hooks\.json: not JSON .*drops the whole file$/);
  assert.match(checkCodexShape(plugin({ "hooks/hooks.json": "[]" })).failures[0], /not a JSON object/);
  assert.match(checkCodexShape(plugin({ "hooks/hooks.json": { hooks: [] } })).failures[0], /hooks is not an object/);
});

test("codex-shape CLI: exit 1 and fail lines on a failing fixture, exit 0 on a passing plugin, exit 2 with no argument", () => {
  const bad = spawnSync(process.execPath, [CLI, join(FIXTURES, "top-level-modules")], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^fail: top-level-modules \(hooks\/hooks\.json\)\n  fail: .*"modules"/);
  const good = spawnSync(process.execPath, [CLI, plugin({ "hooks/hooks.json": { hooks: { Stop: [{ hooks: [cmd("s.mjs")] }] } } })], { encoding: "utf8" });
  assert.equal(good.status, 0, good.stdout);
  assert.equal(spawnSync(process.execPath, [CLI], { encoding: "utf8" }).status, 2);
});

test("codex-shape rule 4 (R13): a hooks file named by the Claude manifest itself is not a Codex-only copy, so hooks/hooks.json may be absent", () => {
  const dir = plugin({ ".claude-plugin/plugin.json": { name: "p", hooks: "./hooks/shared.json" }, "hooks/shared.json": { hooks: { Stop: [{ hooks: [cmd("s.mjs")] }] } } });
  assert.deepEqual(checkCodexShape(dir).failures, []);
});

test("codex-shape (R14): fields are judged as Codex's deserializer reads them", () => {
  const fails = (hooksFile) => checkCodexShape(plugin({ "hooks/hooks.json": hooksFile })).failures;
  assert.match(fails({ description: 3, hooks: {} })[0], /description: not a string/);
  assert.deepEqual(fails({ description: null, hooks: {} }), []);
  assert.match(fails({ hooks: null })[0], /hooks is not an object/);
  assert.match(fails({ hooks: { Stop: [{ hooks: null }] } })[0], /hooks\.Stop\[0\]\.hooks: not a list/);
  assert.deepEqual(fails({ hooks: { Stop: [{ matcher: null, hooks: [{ ...cmd("s.mjs"), timeout: null, statusMessage: null, commandWindows: null, additionalContextLimit: null, onFailure: null }] }] } }), []);
  assert.match(fails({ hooks: { Stop: [{ hooks: [{ ...cmd("s.mjs"), commandWindows: "a", command_windows: "b" }] }] } })[0], /both commandWindows and command_windows/);
  assert.match(fails({ hooks: { Stop: [{ hooks: [{ ...cmd("s.mjs"), async: null }] }] } })[0], /async: not a boolean/);
});

test("codex-shape (R14 boundary): timeout and additionalContextLimit must fit Codex's unsigned 64-bit field", () => {
  const fails = (h) => checkCodexShape(plugin({ "hooks/hooks.json": { hooks: { Stop: [{ hooks: [{ ...cmd("s.mjs"), ...h }] }] } } })).failures;
  // JSON.stringify writes 1e21 as the literal 1e+21, an exponent.
  assert.match(fails({ timeout: 1e21 })[0], /timeout: not a non-negative integer literal/);
  assert.match(fails({ additionalContextLimit: 1e21 })[0], /additionalContextLimit: not a non-negative integer/);
  assert.deepEqual(fails({ timeout: Number.MAX_SAFE_INTEGER }), []);
  assert.deepEqual(fails({ timeout: 0 }), []);
});

test("codex-shape (R14 boundary): the exact u64 maximum passes and the next integer fails, read from the raw JSON digits", () => {
  const raw = (field, literal) => `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node s.mjs","${field}":${literal}}]}]}}`;
  for (const field of ["timeout", "additionalContextLimit"]) {
    assert.deepEqual(checkCodexShape(plugin({ "hooks/hooks.json": raw(field, "18446744073709551615") })).failures, [], `${field} max`);
    assert.match(checkCodexShape(plugin({ "hooks/hooks.json": raw(field, "18446744073709551616") })).failures[0], new RegExp(`${field}: not a non-negative integer`), `${field} max+1`);
    // serde_json reads a literal with a fraction or exponent as a float, which a u64 field rejects.
    assert.match(checkCodexShape(plugin({ "hooks/hooks.json": raw(field, "5.0") })).failures[0], new RegExp(`${field}: not a non-negative integer literal: serde_json is documented \\(not run here\\)`), `${field} 5.0`);
    assert.deepEqual(checkCodexShape(plugin({ "hooks/hooks.json": raw(field, "5") })).failures, [], `${field} 5`);
  }
});

test("codex-shape (R14 fallback): without the source digits the bound is strict, so 2^64 and the exact maximum fail and MAX_SAFE_INTEGER passes", () => {
  assert.match(uintProblem(new RawNumber(2 ** 64, undefined)), /below 2\^64 \(the source digits were not available/);
  assert.match(uintProblem(new RawNumber(18446744073709551615, undefined)), /below 2\^64/);
  assert.equal(uintProblem(new RawNumber(Number.MAX_SAFE_INTEGER, undefined)), null);
  assert.equal(uintProblem(new RawNumber(0, undefined)), null);
  assert.equal(uintProblem(new RawNumber(18446744073709551615, "18446744073709551615")), null);
});

// U2b: a Codex-only hooks file may add entries the plugin declares in hooks/codex-only-entries.json.
const REC = { event: "PostToolUse", matcher: "*", command: 'node "${PLUGIN_ROOT}/hooks/codex-tool-log.mjs"' };
const recGroup = (e = REC) => ({ matcher: e.matcher, hooks: [{ type: "command", command: e.command, timeout: 5 }] });
function declaredPlugin({ codexHooks, entries, script = true, base } = {}) {
  const hooks = base ?? { Stop: [{ hooks: [cmd("stop.mjs")] }] };
  const files = {
    ".claude-plugin/plugin.json": { name: "p" },
    ".codex-plugin/plugin.json": { name: "p", hooks: "./hooks/hooks.codex.json" },
    "hooks/hooks.json": { modules: ["../mods/x.mjs"], hooks },
    "hooks/hooks.codex.json": { hooks: codexHooks ?? { ...hooks, PostToolUse: [recGroup()] } },
  };
  if (entries !== undefined) files["hooks/codex-only-entries.json"] = entries;
  if (script) files["hooks/codex-tool-log.mjs"] = "// recorder\n";
  return plugin(files);
}
const DRIFT = "hooks/hooks.codex.json: differs from hooks/hooks.json other than by dropping its top-level keys Codex rejects; make it hooks/hooks.json without them";

test("codex-shape U2b: a declared Codex-only entry added to hooks.codex.json passes rule 4", () => {
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [REC] })).failures, []);
});

test("codex-shape U2b: the same addition without a declaration still fails rule 4", () => {
  assert.deepEqual(checkCodexShape(declaredPlugin({})).failures, [DRIFT]);
  const other = { event: "PostToolUse", matcher: "Bash", command: REC.command };
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [other], codexHooks: { Stop: [{ hooks: [cmd("stop.mjs")] }], PostToolUse: [recGroup(), recGroup(other)] } })).failures, [DRIFT]);
});

test("codex-shape U2b: a declared entry missing from hooks.codex.json fails", () => {
  const r = checkCodexShape(declaredPlugin({ entries: [REC], codexHooks: { Stop: [{ hooks: [cmd("stop.mjs")] }] } }));
  assert.deepEqual(r.failures, [`hooks/codex-only-entries.json: declares PostToolUse "*" ${JSON.stringify(REC.command)}, which hooks/hooks.codex.json does not have`]);
});

test("codex-shape U2b: a change to an entry hooks.json already has still fails with a declaration present", () => {
  const changed = { Stop: [{ hooks: [{ ...cmd("stop.mjs"), timeout: 9 }] }], PostToolUse: [recGroup()] };
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [REC], codexHooks: changed })).failures, [DRIFT]);
  const removed = { PostToolUse: [recGroup()] };
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [REC], codexHooks: removed })).failures, [DRIFT]);
});

test("codex-shape U2b: a declared entry beside existing entries of the same event passes; the existing ones must still match", () => {
  const base = { PostToolUse: [{ matcher: "Bash", hooks: [cmd("post.mjs")] }] };
  const codexHooks = { PostToolUse: [{ matcher: "Bash", hooks: [cmd("post.mjs")] }, recGroup()] };
  assert.deepEqual(checkCodexShape(declaredPlugin({ base, entries: [REC], codexHooks })).failures, []);
});

test("codex-shape U2b (R14): a declared entry whose script is not a file in the plugin fails", () => {
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [REC], script: false })).failures, [
    `hooks/codex-only-entries.json: PostToolUse "*" runs hooks/codex-tool-log.mjs, which is not a file in the plugin`,
  ]);
  const bare = { ...REC, command: "node recorder.mjs" };
  const codexHooks = { Stop: [{ hooks: [cmd("stop.mjs")] }], PostToolUse: [recGroup(bare)] };
  assert.deepEqual(checkCodexShape(declaredPlugin({ entries: [bare], codexHooks })).failures, [
    `hooks/codex-only-entries.json: PostToolUse "*" names no script under \${PLUGIN_ROOT} or \${CLAUDE_PLUGIN_ROOT}, so its file cannot be checked`,
  ]);
});

test("codex-shape U2b: a malformed declarations file fails, it never throws", () => {
  for (const entries of ["{", { event: "Stop" }, [{ event: "Stop", matcher: "*" }], [{ ...REC, extra: 1 }]]) {
    const r = checkCodexShape(declaredPlugin({ entries }));
    assert.equal(r.failures.length >= 1, true, JSON.stringify(entries));
    assert.match(r.failures[0], /^hooks\/codex-only-entries\.json: /);
  }
});

test("codex-shape U2b: declarations without a .codex-plugin manifest fail, because Codex never loads them", () => {
  const dir = plugin({
    ".claude-plugin/plugin.json": { name: "p" },
    "hooks/hooks.json": { hooks: { Stop: [{ hooks: [cmd("stop.mjs")] }] } },
    "hooks/codex-only-entries.json": [REC],
  });
  assert.deepEqual(checkCodexShape(dir).failures, ["hooks/codex-only-entries.json: declares Codex-only entries, but Codex loads no Codex-only hooks file for this plugin (only hooks/hooks.json), so it never loads them"]);
});

test("codex-shape U2b (R15): declarations fail when Codex loads the shared hooks.json instead of a Codex-only file", () => {
  const NEVER = "hooks/codex-only-entries.json: declares Codex-only entries, but Codex loads no Codex-only hooks file for this plugin (only hooks/hooks.json), so it never loads them";
  for (const manifest of [{ name: "p" }, { name: "p", hooks: "./hooks/hooks.json" }]) {
    const dir = declaredPlugin({ entries: [REC] });
    writeFileSync(join(dir, ".codex-plugin/plugin.json"), JSON.stringify(manifest));
    // The fixture's hooks.json keeps `modules`, so rule 1 fails it too once Codex loads it.
    assert.ok(checkCodexShape(dir).failures.includes(NEVER), JSON.stringify(manifest));
    writeFileSync(join(dir, "hooks/hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [cmd("stop.mjs")] }] } }));
    assert.deepEqual(checkCodexShape(dir).failures, [NEVER], JSON.stringify(manifest));
  }
});

test("codex-shape U2b (R15): a Codex-only file with no hook map still fails each declared entry as missing", () => {
  for (const doc of [{}, { hooks: null }]) {
    const dir = declaredPlugin({ entries: [REC] });
    writeFileSync(join(dir, "hooks/hooks.json"), "{}");
    writeFileSync(join(dir, "hooks/hooks.codex.json"), JSON.stringify(doc));
    assert.ok(checkCodexShape(dir).failures.includes(`hooks/codex-only-entries.json: declares PostToolUse "*" ${JSON.stringify(REC.command)}, which hooks/hooks.codex.json does not have`), JSON.stringify(doc));
  }
});
