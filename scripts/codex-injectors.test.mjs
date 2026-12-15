// codex-injectors.test.mjs — plan U4, offline half: every SessionStart and UserPromptSubmit
// injector, run under Codex (PLUGIN_ROOT set) with the captured Codex 0.175.0 payloads, prints only
// what Codex applies there (its output, passed through plugin-kit's codexAnswer, is unchanged), exits
// 0, and is registered once per event in the hooks file Codex loads. Whether the injected text
// reaches the model, and with the plugin disabled does not, is the handed-over live runner's half.
// Not run here: ctx-watch's SessionStart (it runs the ctx CLI) and reminders-review's hooks (they
// read Apple Reminders); their once-per-event registration is still checked.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { codexHooksFiles } from "../plugins/plugin-kit/lib/codex-shape.mjs";
import { codexAnswer } from "../plugins/plugin-kit/lib/harness.mjs";

const at = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));
const RUN2 = at("plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records");
const payload = (dir, n) => JSON.parse(readFileSync(join(RUN2, dir, readdirSync(join(RUN2, dir)).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))), "utf8")).payload;
const SESSION_START = payload("smoke", "001");
const PROMPT = payload("main", "004");

const INJECTORS = [
  ["output-types", "hooks/output-types-inject.mjs", "SessionStart"],
  ["i-have-audhd", "hooks/i-have-audhd-inject.mjs", "SessionStart"],
  ["i-have-audhd", "hooks/i-have-audhd-prompt.mjs", "UserPromptSubmit"],
  ["ask-graham", "hooks/ask-graham-hook.mjs", "UserPromptSubmit"],
  ["coordinator", "hooks/clock.mjs", "UserPromptSubmit"],
  ["brb", "hooks/session-start.mjs", "SessionStart"],
  ["brb", "hooks/user-prompt-submit.mjs", "UserPromptSubmit"],
  ["continuity", "hooks/session-start.mjs", "SessionStart"],
  ["continuity", "hooks/user-prompt-submit.mjs", "UserPromptSubmit"],
  ["ctx-watch", "hooks/mid-session.mjs", "UserPromptSubmit"],
];
const REGISTERED_ONLY = ["reminders-review", "ctx-watch"];
/** Injectors that always say something on these payloads, so the check above is not vacuous. */
const SPEAKS = new Set(["hooks/output-types-inject.mjs", "hooks/i-have-audhd-inject.mjs", "hooks/clock.mjs"]);

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "codex-injectors-"));
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), TMPDIR: join(root, "tmp"), TZ: "UTC" };
  for (const d of Object.values(env).slice(1, -1)) mkdirSync(d, { recursive: true });
  const work = join(root, "work");
  mkdirSync(work);
  return { env, work };
}

for (const [plugin, script, event] of INJECTORS) {
  test(`${plugin} ${script} (${event}) under Codex: exit 0, and nothing Codex would reject or drop`, () => {
    const { env, work } = sandbox();
    const input = { ...(event === "SessionStart" ? SESSION_START : PROMPT), cwd: work, transcript_path: join(work, "none.jsonl") };
    const arg = plugin === "ctx-watch" ? ["UserPromptSubmit"] : [];
    const r = spawnSync(process.execPath, [at(`plugins/${plugin}/${script}`), ...arg], { input: JSON.stringify(input), cwd: work, env: { ...env, PLUGIN_ROOT: at(`plugins/${plugin}`), CLAUDE_PLUGIN_ROOT: at(`plugins/${plugin}`) }, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 0, r.stderr);
    if (SPEAKS.has(script)) assert.ok(r.stdout.trim(), `${script} printed nothing`);
    if (!r.stdout.trim()) return;
    const out = JSON.parse(r.stdout);
    const applied = codexAnswer(event, out);
    assert.equal(applied.code, 0);
    assert.deepEqual(JSON.parse(applied.stdout || "{}"), out, "Codex would strip part of this answer");
  });
}

test("each injector is registered once per event in the hooks file Codex loads (it injects once, never twice)", () => {
  const plugins = [...new Set([...INJECTORS.map(([p]) => p), ...REGISTERED_ONLY])];
  for (const plugin of plugins) {
    const dir = at(`plugins/${plugin}`);
    const { files } = codexHooksFiles(dir);
    for (const rel of files) {
      const hooks = JSON.parse(readFileSync(join(dir, rel), "utf8")).hooks;
      for (const event of ["SessionStart", "UserPromptSubmit"]) {
        const commands = (hooks[event] ?? []).flatMap((g) => g.hooks.map((h) => h.command));
        assert.equal(new Set(commands).size, commands.length, `${plugin} ${rel} ${event}: ${commands.join(" | ")}`);
      }
    }
    assert.ok(files.length <= 1, `${plugin}: Codex loads ${files.join(", ")}`);
  }
});

// Skills (plan U4, offline half; F10): Codex loads a plugin's skills/ by default and its parser
// requires only a non-empty `description`, ignoring other keys. Listing and loading by name are the
// live runner's half.
test("every plugin skill has a frontmatter block with a non-empty name and description, the fields Codex's parser needs", () => {
  const plugins = readdirSync(at("plugins"));
  let count = 0;
  for (const p of plugins) {
    let skills;
    try { skills = readdirSync(at(`plugins/${p}/skills`)); } catch { continue; }
    for (const s of skills) {
      let text;
      try { text = readFileSync(at(`plugins/${p}/skills/${s}/SKILL.md`), "utf8"); } catch { continue; }
      count++;
      const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
      assert.ok(fm, `${p}/${s}: no frontmatter`);
      for (const key of ["name", "description"]) assert.match(fm[1], new RegExp(`^${key}:\\s*\\S`, "m"), `${p}/${s}: ${key}`);
    }
  }
  assert.ok(count >= 40, `${count} skills`);
});
