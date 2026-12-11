// hooks/codex.test.mjs — the Stop hook under Codex (plan U5): a block is exit 2 with the reason on
// stderr, the only continuation Codex applies (plugin-kit fixtures stop-block/007, stop-exit2/007);
// the message under review is the Codex Stop payload's last_assistant_message, as captured;
// stop_hook_active still ends the loop. Spawned hook, temp HOME, synthetic text. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HERE = import.meta.dirname;
const STOP = join(HERE, "i-have-audhd-stop.mjs");
const CAPTURED = JSON.parse(readFileSync(join(HERE, "..", "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records", "main", "041-Stop-claude-root.json"), "utf8")).payload;
const MESSAGE =
  "The cache configuration now reads its keys from the release tag instead of the branch name, and the " +
  "staging and production files agree on the eviction window again. Two of the nightly import jobs failed " +
  "on the old keys before the change went in, and they have not been rerun since.\n\n## Closing ask\n\nShould I rerun those?";

function sandbox() {
  const home = join(mkdtempSync(join(tmpdir(), "audhd-codex-")), "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "i-have-audhd.json"), JSON.stringify({ enforcement: { mode: "warn", judgeCommand: null, rules: { "plural-back-reference": "block" } } }));
  return { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), I_HAVE_AUDHD_PROFILE: "", I_HAVE_AUDHD_ENFORCE: "", I_HAVE_AUDHD_HARNESS: "", I_HAVE_AUDHD_INJECT: "", PLUGIN_ROOT: "", CLAUDE_PLUGIN_ROOT: "" };
}
const run = (env, over = {}) =>
  spawnSync(process.execPath, [STOP], { input: JSON.stringify({ ...CAPTURED, session_id: "codex-s1", cwd: HERE, transcript_path: "", last_assistant_message: MESSAGE, stop_hook_active: false, ...over }), env, encoding: "utf8", timeout: 20_000 });

test("Claude Code: the plural back-reference block is JSON on stdout, exit 0 (unchanged)", () => {
  const r = run({ ...sandbox(), CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).decision, "block");
});

test("Codex: the same block is exit 2 with the reason on stderr; a continuation of the same text passes", () => {
  const env = { ...sandbox(), PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
  const r = run(env);
  assert.deepEqual([r.status, r.stdout], [2, ""]);
  assert.match(r.stderr, /those/);
  const again = run(env, { stop_hook_active: true });
  assert.deepEqual([again.status, again.stdout, again.stderr], [0, "", ""]);
});
