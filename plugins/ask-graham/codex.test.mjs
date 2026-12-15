// codex.test.mjs — ask-graham's Stop check under Codex (plan U5, manager's ruling on the part 4
// gap). Codex's transcript has no turn ask-graham can find (currentTurn returns null on the
// captured rollout), so on Codex the turn is built from ask-graham's Codex tool log: the turn's
// recorded prompt opens it and its recorded calls follow; a shell read of the skill file counts as
// reading it. A block is exit 2 with the reason on stderr, the only continuation Codex applies.
// Spawned hooks, a sandbox home, the captured Codex Stop payload. node --test.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BLOCK_REASON, currentTurn, parseJsonl } from "./skills/ask-graham/scripts/verdict.mjs";

const HERE = import.meta.dirname;
const RUN2 = join(HERE, "..", "plugin-kit", "test", "fixtures", "codex-0.175.0-run2", "records");
const mainRec = (n) => JSON.parse(readFileSync(join(RUN2, "main", readdirSync(join(RUN2, "main")).find((f) => f.startsWith(`${n}-`) && f.endsWith(".json"))), "utf8"));
const STOP = mainRec("041").payload;
const PROMPT = mainRec("004").payload;
const CODEX = { PLUGIN_ROOT: "<plugin-root>", CLAUDE_PLUGIN_ROOT: "<plugin-root>" };
// A genuine read: the recorded result holds the skill's own frontmatter line (synthetic body).
const READ_OK = "---\nname: ask-graham\ndescription: synthetic\n---\nbody\n";
const SKILL_READ = { ...mainRec("009").payload, tool_use_id: "exec-skill-read", tool_input: { command: "sed -n 1,200p /opt/plugins/ask-graham/skills/ask-graham/SKILL.md" }, tool_response: READ_OK };

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "ask-graham-codex-"));
  const env = { PATH: process.env.PATH, HOME: base, XDG_STATE_HOME: join(base, "state"), XDG_CONFIG_HOME: join(base, "config") };
  mkdirSync(env.XDG_STATE_HOME);
  return { base, env };
}
function hook(file, payload, env) {
  return spawnSync(process.execPath, [join(HERE, "hooks", file)], { input: JSON.stringify(payload), env, encoding: "utf8", timeout: 20_000, cwd: HERE });
}
const codexEnv = (env) => ({ ...env, ...CODEX });
const stop = (env, message) => hook("ask-graham-stop.mjs", { ...STOP, cwd: HERE, last_assistant_message: message }, env);

test("why (fixture copy): currentTurn is null on the captured Codex rollout", () => {
  assert.equal(currentTurn(parseJsonl(readFileSync(join(RUN2, "main", "041-Stop-claude-root.transcript.jsonl"), "utf8"))), null);
});

test("Codex: a turn that read the skill by shell and ended without a verdict is found, judged and blocked once, as exit 2", () => {
  const { env } = sandbox();
  const e = codexEnv(env);
  assert.equal(hook("codex-tool-log.mjs", PROMPT, e).status, 0);
  assert.equal(hook("codex-tool-log.mjs", SKILL_READ, e).status, 0);
  const r = stop(e, "Looked into it; here is a summary.");
  assert.deepEqual([r.status, r.stdout, r.stderr], [2, "", BLOCK_REASON]);
  const again = stop(e, "Still no verdict.");
  assert.deepEqual([again.status, again.stdout, again.stderr], [0, "", ""], "a second stop in the same turn passes");
});

test("Codex: the same turn with a verdict passes; a turn that never read the skill passes", () => {
  const a = sandbox();
  hook("codex-tool-log.mjs", PROMPT, codexEnv(a.env));
  hook("codex-tool-log.mjs", SKILL_READ, codexEnv(a.env));
  const v = stop(codexEnv(a.env), "**Ask:** a cache\n\n**Verdict:** later");
  assert.deepEqual([v.status, v.stderr], [0, ""]);
  const b = sandbox();
  hook("codex-tool-log.mjs", PROMPT, codexEnv(b.env));
  hook("codex-tool-log.mjs", mainRec("009").payload, codexEnv(b.env));
  const n = stop(codexEnv(b.env), "Looked into it; here is a summary.");
  assert.deepEqual([n.status, n.stdout, n.stderr], [0, "", ""]);
});

test("Codex: a skill read in an earlier turn does not count for this turn", () => {
  const { env } = sandbox();
  hook("codex-tool-log.mjs", PROMPT, codexEnv(env));
  hook("codex-tool-log.mjs", { ...SKILL_READ, turn_id: "an-earlier-turn" }, codexEnv(env));
  const r = stop(codexEnv(env), "Looked into it; here is a summary.");
  assert.deepEqual([r.status, r.stderr], [0, ""]);
});

test("Codex: no tool log fails open with one warning, exit 0, never a block", () => {
  const { env } = sandbox();
  const r = stop(codexEnv(env), "Looked into it; here is a summary.");
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /tool log/);
});

test("Claude Code: the recorder writes nothing and the Stop check reads the transcript as before", () => {
  const { env } = sandbox();
  hook("codex-tool-log.mjs", PROMPT, { ...env, CLAUDE_PLUGIN_ROOT: "<plugin-root>" });
  assert.equal(existsSync(join(env.XDG_STATE_HOME, "ask-graham", "codex-tools")), false);
});

test("Codex (R22): only a plain reader command whose one file argument is the skill file is a read; a comment, an echo, a chain or a substitution is not, so no block", () => {
  for (const [command, blocks] of [
    ["echo /tmp/plugins/ask-graham/skills/ask-graham/SKILL.md", false],
    ["ls -l /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", false],
    ["sed -n 1,200p /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", true],
    ["head -50 '/opt/plugins/ask-graham/skills/ask-graham/SKILL.md'", true],
    ["cat /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", true],
    // Ambiguous text is not a read (manager's ruling, AGENTS.md item 6): no block.
    ["cat /dev/null # /tmp/plugins/ask-graham/skills/ask-graham/SKILL.md", false],
    ["echo cat /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", false],
    ["cd /opt && cat plugins/ask-graham/skills/ask-graham/SKILL.md", false],
    ["cat /opt/plugins/ask-graham/skills/ask-graham/SKILL.md | head -1", false],
    ["cat \"$(echo /opt/plugins/ask-graham/skills/ask-graham/SKILL.md)\"", false],
  ]) {
    const { env } = sandbox();
    hook("codex-tool-log.mjs", PROMPT, codexEnv(env));
    hook("codex-tool-log.mjs", { ...SKILL_READ, tool_input: { command } }, codexEnv(env));
    const r = stop(codexEnv(env), "Looked into it; here is a summary.");
    assert.equal(r.status, blocks ? 2 : 0, `${command}: ${r.stderr}`);
  }
});

test("Codex (Jo's decision, check success): a read counts only when its recorded result holds the skill's name line; a missing-file cat and less -V do not; pagers never count", () => {
  for (const [command, response, blocks] of [
    ["cat /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", "cat: /opt/plugins/ask-graham/skills/ask-graham/SKILL.md: No such file or directory\n", false],
    ["less -V /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", "less 643 (PCRE2 regular expressions)\n", false],
    ["less /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", READ_OK, false],
    ["nl /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", READ_OK, false],
    ["cat /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", READ_OK, true],
    ["head -50 /opt/plugins/ask-graham/skills/ask-graham/SKILL.md", READ_OK, true],
  ]) {
    const { env } = sandbox();
    hook("codex-tool-log.mjs", PROMPT, codexEnv(env));
    hook("codex-tool-log.mjs", { ...SKILL_READ, tool_input: { command }, tool_response: response }, codexEnv(env));
    const r = stop(codexEnv(env), "Looked into it; here is a summary.");
    assert.equal(r.status, blocks ? 2 : 0, `${command} -> ${JSON.stringify(response)}: ${r.stderr}`);
  }
});

test("Codex (R23): with no prompt recorded for this turn, the turn has no observed opener and nothing is blocked; the fault says so", () => {
  const { env } = sandbox();
  hook("codex-tool-log.mjs", SKILL_READ, codexEnv(env));
  const r = stop(codexEnv(env), "Looked into it; here is a summary.");
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).systemMessage, /no prompt was recorded/);
});
