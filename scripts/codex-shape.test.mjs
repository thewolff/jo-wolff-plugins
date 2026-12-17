import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkCodexShape } from "../plugins/plugin-kit/lib/codex-shape.mjs";

// Codex 0.175.0 loads this repository's plugins as they are, but it drops a whole hooks file over
// one key it does not allow (brb's and ledger's `modules`) and runs a handler's bare command when
// it has `args` (ledger, before 0.4.13). plugin-kit's shape check (lib/codex-shape.mjs) reads the
// file Codex will load for each plugin; this runs it over every plugin in the marketplace, so a
// change under plugins/ that breaks Codex loading fails here. The warnings are pinned: an event
// Codex lacks never fires there, and a new one is a gap someone decides about, not a silent drop.
const at = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const plugins = JSON.parse(readFileSync(at(".claude-plugin/marketplace.json"), "utf8")).plugins;
const results = plugins.map((p) => checkCodexShape(at(p.source.replace(/^\.\//, ""))));

test("every marketplace plugin's Codex hooks file passes plugin-kit's shape check", () => {
  assert.ok(results.length >= 14, `${results.length} plugins`);
  assert.deepEqual(results.flatMap((r) => r.failures.map((f) => `${r.plugin}: ${f}`)), []);
});

test("the Codex shape warnings are exactly the known events Codex lacks", () => {
  assert.deepEqual(results.flatMap((r) => r.warnings.map((w) => `${r.plugin}: ${w}`)).sort(), [
    "coordinator: hooks/hooks.json: event PostModelSwitch does not exist in Codex; its handlers never run there",
    "ctx-watch: hooks/hooks.codex.json: event PostToolUseFailure does not exist in Codex; its handlers never run there",
    "ledger: hooks/hooks.codex.json: event PostToolUseFailure does not exist in Codex; its handlers never run there",
  ]);
});

// brb and ledger: their hooks.json has `modules` (plan D5). output-types and ctx-watch: their
// Codex-only file adds the declared tool-log recorder (plan U3; ask-graham and brb by the
// manager's part 4 ruling; skill-check by its own plan, 3.2b).
const CODEX_ONLY = ["ask-graham", "brb", "ctx-watch", "ledger", "output-types", "pattern-check", "skill-check"];

test("ask-graham, brb, ctx-watch, ledger, output-types, pattern-check and skill-check load a Codex-only hooks file through .codex-plugin/plugin.json; every other plugin loads hooks/hooks.json or none", () => {
  const loaded = Object.fromEntries(results.map((r) => [r.plugin, r.files]));
  for (const p of CODEX_ONLY) assert.deepEqual(loaded[p], ["hooks/hooks.codex.json"], p);
  for (const r of results.filter((r) => !CODEX_ONLY.includes(r.plugin))) assert.ok(r.files.length === 0 || (r.files.length === 1 && r.files[0] === "hooks/hooks.json"), `${r.plugin}: ${r.files}`);
});
