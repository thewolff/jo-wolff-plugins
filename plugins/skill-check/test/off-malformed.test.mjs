// test/off-malformed.test.mjs — SC-R3 (inspection round 2): off is absolute, before stdin is read.
// Every hook entry (user-prompt-submit, stop, codex-tool-log), under Claude's env and Codex's
// (PLUGIN_ROOT set), with the env switch (SKILL_CHECK=off, SKILL_CHECK_MODE=off) and the file
// switch ("mode": "off"), on malformed stdin: exit 0, nothing on stdout or stderr, and nothing
// written under the state home (no errors.log, no records, no tool log). The guard sits in each
// entry point (lib/config.mjs offBeforeStdin), not in lib/hook-runner.mjs, which stays a verbatim
// copy of plugin-kit's runner.

import test from "node:test";
import assert from "node:assert/strict";
import { box, runHook, walkFiles } from "./helpers.mjs";

const ENTRIES = ["user-prompt-submit", "stop", "codex-tool-log"];
const SWITCHES = [["env SKILL_CHECK=off", undefined, { SKILL_CHECK: "off" }], ["env SKILL_CHECK_MODE=off", undefined, { SKILL_CHECK_MODE: "off" }], ["file mode off", { mode: "off" }, {}]];
const HARNESSES = [["claude", { CLAUDE_PLUGIN_ROOT: "<plugin-root>" }], ["codex", { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" }]];
const INPUTS = ["{not json", "", "[]", "null"];

for (const [sw, config, swEnv] of SWITCHES) {
  test(`off via ${sw}: every hook entry, both harnesses, malformed stdin → exit 0, no output, nothing written`, () => {
    for (const [harness, hEnv] of HARNESSES) {
      for (const entry of ENTRIES) {
        for (const input of INPUTS) {
          const { env: e0 } = box({ config });
          const env = { ...e0, ...hEnv, ...swEnv };
          const r = runHook(entry, input, env);
          const what = `${entry} ${harness} ${JSON.stringify(input)}`;
          assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], what);
          assert.deepEqual(walkFiles(env.XDG_STATE_HOME), [], what);
        }
      }
    }
  });
}

test("control: the same malformed stdin with the plugin on fails open with a systemMessage (the off test is not vacuous)", () => {
  const { env } = box();
  const r = runHook("user-prompt-submit", "{not json", { ...env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.equal(r.status, 0);
  assert.match(r.json.systemMessage, /^skill-check UserPromptSubmit failed open: /);
});
