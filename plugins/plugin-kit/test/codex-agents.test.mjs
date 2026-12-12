// codex-agents.test.mjs — plan U7: lib/codex-agents.mjs writes one Codex agent TOML per agent .md in
// delegation and plugin-kit, with name, description and developer_instructions (plan F9), no model
// (G7). The .md files are the only source: the committed codex-agents/ folder must equal a fresh
// generation byte for byte. Each TOML is parsed by Python's tomllib (a real TOML 1.0 parser).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_SOURCES, agentToml, generateAgents } from "../lib/codex-agents.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT = join(HERE, "..");
const REPO = join(KIT, "..", "..");
const STAGED = join(KIT, "codex-agents");
const tomlParse = (text) => {
  const r = spawnSync("python3", ["-c", "import sys, json, tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))"], { input: text, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
};
const mdFiles = () => AGENT_SOURCES.flatMap((d) => readdirSync(join(REPO, d)).filter((f) => f.endsWith(".md")).map((f) => join(REPO, d, f)));

test("one TOML per agent .md in delegation and plugin-kit (13), each parsing with the three fields non-empty and no model", () => {
  assert.equal(mdFiles().length, 13);
  const staged = readdirSync(STAGED).filter((f) => f.endsWith(".toml")).sort();
  assert.equal(staged.length, 13);
  for (const f of staged) {
    const t = tomlParse(readFileSync(join(STAGED, f), "utf8"));
    for (const k of ["name", "description", "developer_instructions"]) assert.ok(typeof t[k] === "string" && t[k].trim(), `${f}: ${k}`);
    assert.equal(`${t.name}.toml`, f);
    assert.equal("model" in t, false, `${f}: model`);
  }
});

test("each TOML carries its .md's name, description and body exactly", () => {
  for (const md of mdFiles()) {
    const text = readFileSync(md, "utf8");
    const t = tomlParse(agentToml(text, md));
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(text)[1];
    assert.equal(t.name, /^name: (.*)$/m.exec(fm)[1].trim());
    assert.equal(t.description, /^description: (.*)$/m.exec(fm)[1].trim());
    assert.equal(t.developer_instructions, text.slice(text.indexOf("\n---\n") + 5).trim());
  }
});

test("hard characters survive: quotes, backslashes, triple quotes, tabs, control characters, non-ASCII", () => {
  const body = 'Say "hi" \\ path C:\\x\n"""tripled""" and \'\'\'single\'\'\'\tTab \u0001 ünï 🎛';
  const t = tomlParse(agentToml(`---\nname: x\ndescription: a "quoted" \\ thing\n---\n\n${body}\n`, "x.md"));
  assert.equal(t.description, 'a "quoted" \\ thing');
  assert.equal(t.developer_instructions, body);
});

test("a .md without name, description or body is refused, naming the file", () => {
  for (const bad of ["no frontmatter", "---\nname: x\n---\nbody", "---\ndescription: d\n---\nbody", "---\nname: x\ndescription: d\n---\n\n"]) {
    assert.throws(() => agentToml(bad, "bad.md"), /bad\.md/);
  }
});

test("the committed codex-agents/ folder is a fresh generation, byte for byte (the .md files are the only source)", () => {
  const out = mkdtempSync(join(tmpdir(), "codex-agents-"));
  generateAgents(REPO, out);
  const fresh = readdirSync(out).sort();
  assert.deepEqual(readdirSync(STAGED).sort(), fresh);
  for (const f of fresh) assert.ok(readFileSync(join(out, f)).equals(readFileSync(join(STAGED, f))), `${f} differs; run node plugins/plugin-kit/lib/codex-agents.mjs`);
});
