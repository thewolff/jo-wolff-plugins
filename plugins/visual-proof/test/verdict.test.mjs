// test/verdict.test.mjs — lib/verdict.mjs decide() in its order, the texts, and replyDelivered
// against the Band reply results captured in test/fixtures/jam-reply-results.json.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blockText, decide, fileList, filesOf, helperRunning, replyDelivered, unprovedLine } from "../lib/verdict.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const e = (id, ms, path = "/w/a.html") => ({ type: "edit", id, ms, path });
const log = (...edits) => ({ unsettled: edits });
const none = () => ({ found: false, accepted: [], rejected: [] });
const ok = () => ({ found: true, accepted: [{ kind: "path", path: "/s.png" }], rejected: [] });
const bad = () => ({ found: true, accepted: [], rejected: [{ line: "Visual proof: /x.png", why: "`/x.png` does not exist" }] });
const base = { gate: "stop", mode: "block", log: log(e("t1#0", 1), e("t2#0", 2, "/w/b.css")), text: "Done.", cwd: "/w" };

test("1. off, or nothing owed: quiet, and no claim is asked for", () => {
  const claim = () => assert.fail("no claim");
  assert.equal(decide({ ...base, mode: "off" }, { claim }).kind, "quiet");
  assert.equal(decide({ ...base, log: log() }, { claim }).kind, "quiet");
  assert.equal(decide({ ...base, log: undefined }, { claim }).kind, "quiet");
});

test("2. a running helper keeps Stop quiet; the Band gate does not look at it", () => {
  const running = [{ id: "a", type: "subagent", status: "running" }];
  assert.equal(decide({ ...base, backgroundTasks: running }, { claim: () => "claimed", check: none }).why, "helper running");
  assert.equal(decide({ ...base, backgroundTasks: [{ type: "subagent", status: "completed" }] }, { claim: () => "claimed", check: none }).kind, "block");
  assert.equal(decide({ ...base, gate: "band", backgroundTasks: running }, { claim: () => "claimed", check: none }).kind, "block");
  assert.equal(helperRunning([{ type: "shell", status: "running" }]), false);
  assert.equal(helperRunning(null), false);
});

test("3. an accepted line settles exactly the ids read, checked against the latest edit", () => {
  let seen;
  const d = decide(base, { claim: () => assert.fail("no claim"), check: (t, o) => ((seen = o.lastEdit), ok()) });
  assert.equal(d.kind, "settled");
  assert.deepEqual(d.ids, ["t1#0", "t2#0"]);
  assert.equal(seen.id, "t2#0");
});

test("4. observe records once through observe() and says nothing", () => {
  const got = [];
  const d = decide({ ...base, mode: "observe" }, { claim: () => assert.fail("no claim"), observe: (x) => got.push(x), check: none });
  assert.equal(d.kind, "observed");
  assert.equal(got[0].would, "block");
  assert.equal(got[0].lastEditId, "t2#0");
  assert.equal(decide({ ...base, mode: "observe", stopHookActive: true }, { observe: (x) => got.push(x), check: none }).would, "unproved");
  assert.equal(decide({ ...base, mode: "observe" }, { check: ok }).kind, "settled", "an accepted line settles in observe too");
});

test("5. stop_hook_active or a spent claim: unproved", () => {
  assert.equal(decide({ ...base, stopHookActive: true }, { claim: () => assert.fail("no claim"), check: none }).kind, "unproved");
  assert.equal(decide(base, { claim: () => "spent", check: none }).kind, "unproved");
  assert.equal(decide({ ...base, gate: "band", stopHookActive: true }, { claim: () => "claimed", check: none }).kind, "block", "stop_hook_active is a Stop field");
});

test("6 and 7. the claim made: block on the last edit; not written: claim-failed", () => {
  let asked;
  const d = decide({ ...base, log: log(e("t1#0", 5), e("t2#0", 2)) }, { claim: (id) => ((asked = id), "claimed"), check: bad });
  assert.equal(d.kind, "block");
  assert.equal(asked, "t1#0", "the claim is on the latest edit by time");
  assert.equal(d.rejected.length, 1);
  assert.equal(decide(base, { claim: () => ({ error: "EACCES" }), check: none }).kind, "claim-failed");
});

test("the block text lists up to five files, leads with a rejected line's reason, and names the way out", () => {
  const files = ["a.html", "b.css", "c.vue", "d.svg", "e.tsx", "f.jsx", "g.astro"];
  const t = blockText({ gate: "stop", files });
  assert.match(t, /^visual-proof: you changed something visible \(`a.html`, `b.css`, `c.vue`, `d.svg`, `e.tsx` and 2 more\) and this message shows no capture taken since\./);
  assert.match(t, /`Visual proof: <absolute path to the image or video> — <what it shows>`/);
  assert.match(t, /`Visual proof: none — <why>`/);
  assert.match(t, /set `"mode": "off"` in `~\/.config\/visual-proof\/config.json`/);
  assert.doesNotMatch(t, /jam_reply_to_message/);
  const r = blockText({ gate: "band", files: ["a.html"], rejected: [{ why: "`/x.png` is not an image or video" }] });
  assert.match(r, /^visual-proof: the `Visual proof:` line does not count: `\/x.png` is not an image or video\. visual-proof: you changed/);
  assert.match(r, /this reply shows no capture/);
  assert.match(r, /call jam_reply_to_message again with the same message_id/);
});

test("the unproved line and file lists", () => {
  assert.equal(unprovedLine(["a.html", "b.css"]), "visual-proof: 2 visible change(s) finished without proof: `a.html`, `b.css`");
  assert.deepEqual(filesOf([e("1", 1, "/w/x/a.html"), e("2", 2, "/w/x/a.html"), e("3", 3, "/other/b.css")], "/w"), ["x/a.html", "/other/b.css"]);
  assert.equal(fileList([]), "");
});

test("replyDelivered: the captured success counts; every captured error and anything else does not", () => {
  const { results } = JSON.parse(readFileSync(join(FIXTURES, "jam-reply-results.json"), "utf8"));
  assert.ok(results.some((r) => !r.is_error) && results.some((r) => r.is_error), "the fixture has both kinds");
  for (const r of results) {
    assert.equal(replyDelivered(r.content), !r.is_error, r.content);
    assert.equal(replyDelivered([{ type: "text", text: r.content }]), !r.is_error, "as MCP content blocks");
    assert.equal(replyDelivered({ content: [{ type: "text", text: r.content }], isError: r.is_error }), !r.is_error);
  }
  const success = results.find((r) => !r.is_error).content;
  assert.equal(replyDelivered(JSON.parse(success)), true, "already parsed");
  assert.equal(replyDelivered({ content: [{ type: "text", text: success }], isError: true }), false, "an error flag wins");
  for (const v of [undefined, null, "", "ok", 1, {}, [], { staged: false }]) assert.equal(replyDelivered(v), false, JSON.stringify(v));
});
