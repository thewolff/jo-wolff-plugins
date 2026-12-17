// test/live-run-env.test.mjs — lib/live-run.mjs keeps the caller's coordinator switches out of the
// live canary: a shell with COORDINATOR set, COORDINATOR=off, COORDINATOR_MODE=off or a Codex PLUGIN_ROOT must not
// reach the `claude` child or the hook sandbox (lib/harness.mjs reads PLUGIN_ROOT as "this is
// Codex" before CLAUDE_PLUGIN_ROOT). A stub `claude` on PATH dumps the environment it was given.

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeSandbox, runSession, scrubEnv } from "../lib/live-run.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SWITCHES = { COORDINATOR: "off", COORDINATOR_MODE: "off", PLUGIN_ROOT: "/elsewhere/ledger" };

test("scrubEnv drops the bare plugin key, its prefix, PLUGIN_ROOT and LEDGER_*; keeps the rest", () => {
  const out = scrubEnv({ ...SWITCHES, COORDINATORER: "x", LEDGER_X: "1", PATH: "/bin", OTHER_PLUGIN: "on" }, "coordinator");
  assert.deepEqual(out, { COORDINATORER: "x", PATH: "/bin", OTHER_PLUGIN: "on" });
});

test("the live session's child environment has neither COORDINATOR nor COORDINATOR_MODE (nor PLUGIN_ROOT)", () => {
  const bin = mkdtempSync(join(tmpdir(), "coordinator-stub-"));
  const dump = join(bin, "env.json");
  writeFileSync(join(bin, "claude"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const env = { ...SWITCHES, PATH: `${bin}:/usr/bin:/bin`, HOME: process.env.HOME };
  const box = makeSandbox("coordinator", { env, pluginDir: ROOT });
  try {
    for (const k of Object.keys(SWITCHES)) assert.ok(!(k in box.env), `hook sandbox env carries ${k}`);
    runSession({ pluginDir: ROOT, pluginName: "coordinator", prompt: "hi", env, box, timeoutS: 20 });
    const child = JSON.parse(readFileSync(dump, "utf8"));
    for (const k of Object.keys(SWITCHES)) assert.ok(!(k in child), `live child env carries ${k}=${child[k]}`);
    assert.equal(child.XDG_CONFIG_HOME, box.env.XDG_CONFIG_HOME, "the stub saw the sandbox env");
  } finally {
    box.release();
    rmSync(bin, { recursive: true, force: true });
  }
});
