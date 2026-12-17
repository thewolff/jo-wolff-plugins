// test/proof.test.mjs — lib/proof.mjs: the line forms, code fences, and each accepted media kind
// by its leading bytes, against the real files test/fixtures/media/make.sh made.

import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProof, mediaKind, proofLines } from "../lib/proof.mjs";

const MEDIA = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "media");
const EDIT_MS = Date.parse("2026-12-16T10:00:00Z");
const lastEdit = { path: "/work/app/page.html", ms: EDIT_MS };

/** A copy of a fixture in a temp folder with its mtime set (seconds after the edit; negative: before). */
function copy(name, offsetS = 60) {
  const dir = mkdtempSync(join(tmpdir(), "vp-proof-"));
  const p = join(dir, name);
  copyFileSync(join(MEDIA, name), p);
  const t = (EDIT_MS + offsetS * 1000) / 1000;
  utimesSync(p, t, t);
  return { p, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("each accepted media kind is known by its leading bytes", () => {
  const want = { "shot.png": "png", "shot.jpg": "jpeg", "shot.gif": "gif", "shot.webp": "webp", "shot.heic": "heic", "clip.mp4": "mp4", "clip.mov": "mov", "clip.webm": "webm" };
  for (const [name, kind] of Object.entries(want)) {
    const c = copy(name);
    try {
      const r = checkProof(`Done.\nVisual proof: ${c.p} — the page`, { lastEdit });
      assert.equal(r.accepted.length, 1, `${name}: ${JSON.stringify(r.rejected)}`);
      assert.deepEqual(r.rejected, []);
    } finally {
      c.done();
    }
    assert.equal(mediaKind(Buffer.from(join(MEDIA, name))), null, "the path text is not an image");
  }
});

test("mediaKind: text, too short, and AVIF are not accepted", () => {
  assert.equal(mediaKind(Buffer.from("not an image")), null);
  assert.equal(mediaKind(Buffer.from([0x89, 0x50])), null);
  assert.equal(mediaKind(null), null);
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from("ftypavif")]);
  assert.equal(mediaKind(avif), null);
});

test("a text file named .png is rejected as not an image or video", () => {
  const c = copy("text.png");
  try {
    const r = checkProof(`Visual proof: ${c.p} — the page`, { lastEdit });
    assert.equal(r.accepted.length, 0);
    assert.match(r.rejected[0].why, /is not an image or video/);
  } finally {
    c.done();
  }
});

test("a missing file is rejected; a folder is rejected; a relative path is rejected", () => {
  assert.match(checkProof("Visual proof: /nowhere/shot.png — x", { lastEdit }).rejected[0].why, /does not exist/);
  assert.match(checkProof(`Visual proof: ${MEDIA} — x`, { lastEdit }).rejected[0].why, /is not a regular file/);
  assert.match(checkProof("Visual proof: shots/a.png — x", { lastEdit }).rejected[0].why, /is not an absolute path/);
});

test("a capture older than the last edit is rejected, naming the edited file and its time", () => {
  const c = copy("shot.png", -5);
  try {
    const r = checkProof(`Visual proof: ${c.p} — the page`, { lastEdit });
    assert.equal(r.accepted.length, 0);
    assert.match(r.rejected[0].why, /is older than `\/work\/app\/page.html`, edited at 2026-12-16T10:00:00.000Z/);
  } finally {
    c.done();
  }
});

test("a capture with exactly the edit's time counts", () => {
  const c = copy("shot.png", 0);
  try {
    assert.equal(checkProof(`Visual proof: ${c.p} — the page`, { lastEdit }).accepted.length, 1);
  } finally {
    c.done();
  }
});

test("a line inside a code fence is ignored", () => {
  const c = copy("shot.png");
  try {
    const text = ["Here is the format:", "```", `Visual proof: ${c.p} — x`, "```", "~~~md", "Visual proof: none — x", "~~~"].join("\n");
    assert.deepEqual(proofLines(text), []);
    assert.equal(checkProof(text, { lastEdit }).found, false);
  } finally {
    c.done();
  }
});

test("`none` needs a reason; with one it is accepted", () => {
  assert.equal(checkProof("Visual proof: none", { lastEdit }).accepted.length, 0);
  assert.match(checkProof("Visual proof: none —", { lastEdit }).rejected[0].why, /needs a reason/);
  assert.equal(checkProof("Visual proof: none — the change only renames a CSS variable nothing uses yet", { lastEdit }).accepted.length, 1);
  assert.equal(checkProof("Visual proof: none - not finished, the page does not build", { lastEdit }).accepted.length, 1);
  assert.equal(checkProof("Visual proof: none: no simulator on this machine", { lastEdit }).accepted.length, 1);
});

test("the line may be bold, in a list, indented, with the path in backticks, quotes or file://", () => {
  const c = copy("shot.png");
  try {
    for (const line of [`**Visual proof:** ${c.p} — x`, `- Visual proof: \`${c.p}\` — x`, `  visual proof: "${c.p}" -- x`, `Visual proof: file://${c.p} – x`, `Visual proof: ${c.p}`]) {
      assert.equal(checkProof(line, { lastEdit }).accepted.length, 1, line);
    }
  } finally {
    c.done();
  }
});

test("a path with spaces works when the dash separates it", () => {
  const dir = mkdtempSync(join(tmpdir(), "vp proof "));
  try {
    mkdirSync(join(dir, "my shots"));
    const p = join(dir, "my shots", "a b.png");
    copyFileSync(join(MEDIA, "shot.png"), p);
    assert.equal(checkProof(`Visual proof: ${p} — the page`, { lastEdit: { ...lastEdit, ms: 0 } }).accepted.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("~/ is taken from HOME", () => {
  const home = mkdtempSync(join(tmpdir(), "vp-home-"));
  try {
    copyFileSync(join(MEDIA, "shot.png"), join(home, "s.png"));
    assert.equal(checkProof("Visual proof: ~/s.png — x", { lastEdit: { ...lastEdit, ms: 0 }, home }).accepted.length, 1);
    assert.match(checkProof("Visual proof: ~/s.png — x", { lastEdit }).rejected[0].why, /HOME is not set/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("any valid line among several is enough, and the invalid one is named", () => {
  const c = copy("shot.png");
  try {
    const r = checkProof(`Visual proof: /nowhere.png — old\nVisual proof: ${c.p} — the page`, { lastEdit });
    assert.equal(r.accepted.length, 1);
    assert.equal(r.rejected.length, 1);
    assert.match(r.rejected[0].why, /nowhere.png` does not exist/);
  } finally {
    c.done();
  }
});

test("mid-sentence mentions and other inputs do not count", () => {
  assert.equal(checkProof("I will add a `Visual proof: <path>` line later.", { lastEdit }).found, false);
  for (const t of [null, undefined, 3, {}]) assert.deepEqual(checkProof(t, { lastEdit }), { found: false, accepted: [], rejected: [] });
});
