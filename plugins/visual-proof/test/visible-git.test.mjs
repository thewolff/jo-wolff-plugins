// test/visible-git.test.mjs — the committed-version half of the native check, in a real git
// repository: a SwiftUI file deleted, moved, and stripped of its last marker still counts, through
// `git show HEAD:<path>`. Also gitShowHead against its captured output both ways
// (test/fixtures/git-show.txt and git-show.unavailable.txt, from capture-git-show.sh).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitShowHead, visibleEdits } from "../lib/visible.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const SWIFTUI = 'import SwiftUI\n\nstruct Screen: View {\n    var body: some View { Text("hello") }\n}\n';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "vp-git-"));
  const git = (...args) => {
    const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q");
  mkdirSync(join(dir, "Sources"));
  writeFileSync(join(dir, "Sources", "Screen.swift"), SWIFTUI);
  writeFileSync(join(dir, "Sources", "Model.swift"), "struct Model { let x = 1 }\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const opts = { tmpRoots: [] };

test("a deleted SwiftUI screen counts (apply_patch delete), a deleted model does not", () => {
  const r = repo();
  try {
    unlinkSync(join(r.dir, "Sources", "Screen.swift"));
    unlinkSync(join(r.dir, "Sources", "Model.swift"));
    const patch = "*** Begin Patch\n*** Delete File: Sources/Screen.swift\n*** Delete File: Sources/Model.swift\n*** End Patch";
    assert.deepEqual(visibleEdits({ tool_name: "apply_patch", cwd: r.dir, tool_input: { command: patch } }, opts), [join(r.dir, "Sources", "Screen.swift")]);
  } finally {
    r.done();
  }
});

test("a moved SwiftUI screen counts at both paths, even into a folder that did not exist", () => {
  const r = repo();
  try {
    mkdirSync(join(r.dir, "UI"));
    renameSync(join(r.dir, "Sources", "Screen.swift"), join(r.dir, "UI", "Home.swift"));
    rmSync(join(r.dir, "Sources"), { recursive: true });
    const patch = "*** Begin Patch\n*** Update File: Sources/Screen.swift\n*** Move to: UI/Home.swift\n@@\n-x\n+y\n*** End Patch";
    // The new file is read from disk; the old one, whose folder is gone, from HEAD.
    assert.deepEqual(visibleEdits({ tool_name: "apply_patch", cwd: r.dir, tool_input: { command: patch } }, opts), [join(r.dir, "Sources", "Screen.swift"), join(r.dir, "UI", "Home.swift")]);
  } finally {
    r.done();
  }
});

test("an edit that removes the last marker still counts through the committed version", () => {
  const r = repo();
  try {
    const p = join(r.dir, "Sources", "Screen.swift");
    writeFileSync(p, "struct Screen {}\n");
    assert.deepEqual(visibleEdits({ tool_name: "Edit", cwd: r.dir, tool_input: { file_path: p, old_string: "x", new_string: "y" } }, opts), [p]);
  } finally {
    r.done();
  }
});

test("a native file created and deleted without a commit is not seen (known limit)", () => {
  const r = repo();
  try {
    const patch = "*** Begin Patch\n*** Delete File: Sources/Draft.swift\n*** End Patch";
    assert.deepEqual(visibleEdits({ tool_name: "apply_patch", cwd: r.dir, tool_input: { command: patch } }, opts), []);
  } finally {
    r.done();
  }
});

test("gitShowHead: a committed file gives the text git-show.txt shows; a path HEAD lacks gives null", () => {
  const r = repo();
  try {
    const captured = readFileSync(join(FIXTURES, "git-show.txt"), "utf8").split("\n").slice(1).join("\n");
    assert.equal(gitShowHead(join(r.dir, "Sources", "Screen.swift")), captured);
    // git-show.unavailable.txt: exit 128 and `fatal: path … does not exist in 'HEAD'`; that is null.
    assert.match(readFileSync(join(FIXTURES, "git-show.unavailable.txt"), "utf8"), /exit 128\nfatal: path .* does not exist in 'HEAD'/);
    assert.equal(gitShowHead(join(r.dir, "Sources", "Gone.swift")), null);
  } finally {
    r.done();
  }
});

test("gitShowHead: outside any repository, or with no git on PATH, is null", () => {
  const dir = mkdtempSync(join(tmpdir(), "vp-nogit-"));
  const path = process.env.PATH;
  try {
    assert.equal(gitShowHead(join(dir, "A.swift")), null);
    process.env.PATH = "";
    assert.equal(gitShowHead(join(dir, "A.swift")), null);
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});
