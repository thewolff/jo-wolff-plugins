// test/config.test.mjs — lib/config.mjs: the default, the file, bad values, and the env switch.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { configPath, offBeforeStdin, readConfig } from "../lib/config.mjs";
import { box, writeConfig } from "./helpers.mjs";

test("no file: block, no error", () => {
  const b = box();
  try {
    assert.deepEqual(readConfig(b.env), { mode: "block" });
    assert.equal(configPath(b.env), join(b.env.XDG_CONFIG_HOME, "visual-proof", "config.json"));
  } finally {
    b.done();
  }
});

test("each mode from the file; a bad mode, bad JSON or a non-object is the default plus an error", () => {
  const b = box();
  try {
    for (const mode of ["off", "observe", "block"]) {
      writeConfig(b.env, { mode });
      assert.equal(readConfig(b.env).mode, mode);
    }
    writeConfig(b.env, { mode: "loud" });
    assert.deepEqual(readConfig(b.env).mode, "block");
    assert.match(readConfig(b.env).error, /is not one of off, observe, block/);
    writeConfig(b.env, "{nope");
    assert.match(readConfig(b.env).error, /unreadable/);
    writeConfig(b.env, "[1]");
    assert.match(readConfig(b.env).error, /not a JSON object/);
  } finally {
    b.done();
  }
});

test("VISUAL_PROOF=off wins over the file and reads nothing", () => {
  const b = box();
  try {
    mkdirSync(configPath(b.env), { recursive: true }); // a folder where the file should be: unreadable
    assert.deepEqual(readConfig({ ...b.env, VISUAL_PROOF: "off" }), { mode: "off" });
    assert.deepEqual(readConfig({ ...b.env, VISUAL_PROOF: "OFF" }), { mode: "off" });
    assert.equal(offBeforeStdin({ ...b.env, VISUAL_PROOF: "off" }), true);
    assert.equal(offBeforeStdin(b.env), false);
    assert.match(readConfig(b.env).error, /unreadable/);
  } finally {
    b.done();
  }
});

test("HOME alone places the file under ~/.config", () => {
  assert.equal(configPath({ HOME: "/h" }), "/h/.config/visual-proof/config.json");
});
