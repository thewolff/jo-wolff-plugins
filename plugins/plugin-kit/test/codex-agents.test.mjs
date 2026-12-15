// codex-agents.test.mjs — plan U7: lib/codex-agents.mjs writes one Codex agent TOML per agent .md in
// delegation and plugin-kit, with name, description and developer_instructions (plan F9), no model
// (G7). The .md files are the only source: the committed codex-agents/ folder must equal a fresh
// generation byte for byte. Each TOML is parsed by Python's tomllib (a real TOML 1.0 parser).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
// An independent reading of the frontmatter: PyYAML, not the generator's own parser (R27).
const yamlFrontmatter = (text) => {
  const r = spawnSync("python3", ["-c", "import sys, json, yaml; t = sys.stdin.read(); fm = t.split('\\n---\\n', 1)[0][4:]; print(json.dumps(yaml.safe_load(fm)))"], { input: text, encoding: "utf8" });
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
    const fm = yamlFrontmatter(text);
    assert.equal(t.name, fm.name);
    assert.equal(t.description, fm.description);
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

test("R27: frontmatter values are read as YAML scalars; an empty, block or other unsupported value is refused, never written literally", () => {
  for (const [line, value] of [['description: "a \\"quoted\\" thing"', 'a "quoted" thing'], ["description: 'it''s fine'", "it's fine"], ["description: plain text: with colon", null]]) {
    const md = `---\nname: x\n${line}\n---\nbody\n`;
    if (value === null) { assert.throws(() => agentToml(md, "c.md"), /c\.md/); continue; }
    assert.equal(tomlParse(agentToml(md, "q.md")).description, value);
    assert.equal(yamlFrontmatter(md).description, value);
  }
  for (const line of ['description: ""', "description: ''", "description: >-", "description: |", "description: [a, b]", "description: &a x", "description: !!str x", "description: {a: 1}"]) {
    assert.throws(() => agentToml(`---\nname: x\n${line}\n  folded text\n---\nbody\n`, "bad.md"), /bad\.md/, line);
  }
});

test("R29: two agents whose names differ only in case are refused before the staged folder is touched", () => {
  const repo = mkdtempSync(join(tmpdir(), "codex-agents-case-"));
  for (const d of AGENT_SOURCES) mkdirSync(join(repo, d), { recursive: true });
  writeFileSync(join(repo, AGENT_SOURCES[0], "a.md"), "---\nname: Reader\ndescription: one\n---\nfirst\n");
  writeFileSync(join(repo, AGENT_SOURCES[0], "b.md"), "---\nname: reader\ndescription: two\n---\nsecond\n");
  const out = join(repo, "staged");
  mkdirSync(out);
  writeFileSync(join(out, "keep.toml"), "kept");
  assert.throws(() => generateAgents(repo, out), /reader/i);
  assert.deepEqual(readdirSync(out), ["keep.toml"]);
});
