// test/e2e.test.mjs — one complete story with the real hook scripts and the real prune CLI over a
// temporary git repository and state folder: a helper and the main agent change a page, the agent
// tries to finish without a capture and is blocked, captures the page, finishes with a valid line,
// and the session's records show the edits, the claim and the settle; then the prune CLI keeps the
// fresh session. Also: lib/hook-runner.mjs and lib/harness.mjs are byte-identical to plugin-kit's.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logPath, sessionDir } from "../lib/edits.mjs";
import { PLUGIN_ROOT, SESSION, box, capture, claudeEnv, runHook, stopPayload } from "./helpers.mjs";

test("a visible change is blocked once without a capture, then settled by a capture taken after it", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    const git = (...a) => assert.equal(spawnSync("git", ["-C", b.work, "-c", "user.email=t@example.com", "-c", "user.name=t", ...a], { encoding: "utf8" }).status, 0);
    git("init", "-q");
    writeFileSync(join(b.work, "index.html"), "<h1>hi</h1>\n");
    writeFileSync(join(b.work, "site.css"), "h1 { color: black }\n");
    writeFileSync(join(b.work, "app.ts"), "export {}\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");

    // A helper edits the page (the parent's session id, its own agent id).
    writeFileSync(join(b.work, "index.html"), "<h1>hello</h1>\n");
    runHook("post-tool-use.mjs", { session_id: SESSION, cwd: b.work, hook_event_name: "PostToolUse", agent_id: "helper-1", tool_name: "Edit", tool_use_id: "toolu_h1", tool_input: { file_path: join(b.work, "index.html"), old_string: "hi", new_string: "hello" } }, env);
    // The main agent changes the stylesheet with sed, and a script nobody sees.
    spawnSync("sed", ["-i", "", "s/black/teal/", join(b.work, "site.css")]);
    runHook("post-tool-use.mjs", { session_id: SESSION, cwd: b.work, hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "toolu_b1", tool_input: { command: "sed -i '' 's/black/teal/' site.css" } }, env);
    runHook("post-tool-use.mjs", { session_id: SESSION, cwd: b.work, hook_event_name: "PostToolUse", tool_name: "Write", tool_use_id: "toolu_w1", tool_input: { file_path: join(b.work, "app.ts"), content: "export const x = 1\n" } }, env);

    const first = runHook("stop.mjs", stopPayload(b.work, "Changed the heading and its colour."), env);
    assert.equal(first.status, 0);
    assert.equal(first.json.decision, "block");
    assert.match(first.json.reason, /\(`index.html`, `site.css`\)/);

    const shot = capture(join(b.work, ".shots", "home.png"), 1000);
    const second = runHook("stop.mjs", stopPayload(b.work, `Changed the heading and its colour.\n\nVisual proof: ${shot} — the home page, teal heading`, { stop_hook_active: true }), env);
    assert.equal(second.status, 0);
    assert.equal(second.stdout, "");

    const recs = readFileSync(logPath(env, SESSION), "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(recs.filter((r) => r.type === "edit").map((r) => [r.id, r.agent_id]), [["toolu_h1#0", "helper-1"], ["toolu_b1#0", null]]);
    assert.deepEqual(recs.filter((r) => r.type === "settle").map((r) => [r.how, r.proof, r.ids]), [["proof", shot, ["toolu_h1#0", "toolu_b1#0"]]]);
    assert.equal(readdirSync(join(sessionDir(env, SESSION), "claims")).length, 1);

    const prune = spawnSync(process.execPath, [join(PLUGIN_ROOT, "scripts", "prune.mjs")], { env: b.env, encoding: "utf8" });
    assert.equal(prune.status, 0);
    assert.match(prune.stdout, /^pruned: 0 file\(s\), 0 bytes freed; kept \d+$/m);
    assert.equal(readdirSync(sessionDir(env, SESSION)).includes("edits.jsonl"), true);
  } finally {
    b.done();
  }
});

test("lib/hook-runner.mjs and lib/harness.mjs are unchanged copies of plugin-kit's", () => {
  for (const f of ["hook-runner.mjs", "harness.mjs"]) {
    const mine = readFileSync(join(PLUGIN_ROOT, "lib", f));
    const kit = readFileSync(join(PLUGIN_ROOT, "..", "plugin-kit", "lib", f));
    assert.ok(mine.equals(kit), `lib/${f} differs from plugin-kit/lib/${f}; copy it again`);
  }
});
