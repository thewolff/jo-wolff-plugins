// test/hooks.test.mjs — the three hooks as spawned processes (JSON in, JSON out), each rule of the
// decision, the Band reply's candidate, Codex's exit 2, and the interleavings forced by test hooks
// through handle() in this process.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { candidatePath, logPath, readLog, recordEdits, sessionDir } from "../lib/edits.mjs";
import { handle as stopHandle } from "../hooks/stop.mjs";
import { handle as gateHandle } from "../hooks/pre-tool-use.mjs";
import { handle as postHandle } from "../hooks/post-tool-use.mjs";
import { SESSION, box, capture, claudeEnv, codexEnv, editPayload, replyPayload, replyResultPayload, runHook, startHook, stopPayload, writeConfig } from "./helpers.mjs";

const claims = (env) => {
  try {
    return readdirSync(join(sessionDir(env, SESSION), "claims"));
  } catch {
    return [];
  }
};
const settles = (env) => {
  try {
    return readFileSync(logPath(env, SESSION), "utf8").trim().split("\n").map(JSON.parse).filter((r) => r.type === "settle");
  } catch {
    return [];
  }
};
const owed = (env) => readLog(env, SESSION).unsettled.map((e) => e.path);
const blocked = (r) => r.json?.decision === "block";
const denied = (r) => r.json?.hookSpecificOutput?.permissionDecision === "deny";

test("PostToolUse records a visible edit and prints nothing; an invisible one records nothing", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    const r = runHook("post-tool-use.mjs", editPayload(b.work, "src/a.ts"), env);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(existsSync(logPath(env, SESSION)), false);
    assert.equal(runHook("post-tool-use.mjs", editPayload(b.work, "page.html"), env).stdout, "");
    assert.deepEqual(owed(env), [join(b.work, "page.html")]);
  } finally {
    b.done();
  }
});

test("a shell write that never ran is not recorded; one that ran is", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    const bash = (command) => ({ session_id: SESSION, cwd: b.work, hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: `toolu_${command.length}`, tool_input: { command }, tool_response: {} });
    const page = join(b.work, "index.html");
    assert.equal(runHook("post-tool-use.mjs", bash("test -f missing && printf x > index.html"), env).stdout, "");
    assert.deepEqual(owed(env), [], "the target does not exist");
    writeFileSync(page, "<h1>hi</h1>");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(page, old, old);
    runHook("post-tool-use.mjs", bash("test -f nothere && printf x > index.html"), env);
    assert.deepEqual(owed(env), [], "the target did not change");
    writeFileSync(page, "<h1>hello</h1>");
    runHook("post-tool-use.mjs", bash("printf '<h1>hello</h1>' > index.html"), env);
    assert.deepEqual(owed(env), [page]);
  } finally {
    b.done();
  }
});

test("Stop with nothing owed is silent", () => {
  const b = box();
  try {
    const r = runHook("stop.mjs", stopPayload(b.work, "Done."), claudeEnv(b.env));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  } finally {
    b.done();
  }
});

test("a helper's edit (its agent_id, the parent's session_id) is owed by the parent; a running helper keeps Stop quiet", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html", { agent_id: "a5c07eb628cc20521", agent_type: "general-purpose" }), env);
    assert.equal(readLog(env, SESSION).unsettled[0].agent_id, "a5c07eb628cc20521");
    const running = runHook("stop.mjs", stopPayload(b.work, "Waiting on the helper.", { background_tasks: [{ id: "a5c07eb628cc20521", type: "subagent", status: "running" }] }), env);
    assert.equal(running.stdout, "");
    assert.deepEqual(claims(env), []);
    assert.equal(owed(env).length, 1, "nothing settled while it runs");
    const after = runHook("stop.mjs", stopPayload(b.work, "finished"), env);
    assert.ok(blocked(after), after.stdout);
    assert.match(after.json.reason, /you changed something visible \(`a.html`\)/);
  } finally {
    b.done();
  }
});

test("blocked once, then finishing again without proof is allowed, the person sees one line, the edits are settled", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    runHook("post-tool-use.mjs", editPayload(b.work, "b.css"), env);
    const first = runHook("stop.mjs", stopPayload(b.work, "Done."), env);
    assert.ok(blocked(first));
    assert.equal(claims(env).length, 1, "the block is recorded by its claim");
    const second = runHook("stop.mjs", stopPayload(b.work, "Done, really.", { stop_hook_active: true }), env);
    assert.equal(second.json.decision, undefined);
    assert.equal(second.json.systemMessage, "visual-proof: 2 visible change(s) finished without proof: `a.html`, `b.css`");
    assert.equal(settles(env).at(-1).how, "unproved");
    assert.deepEqual(owed(env), []);
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Next turn."), env).stdout, "");
  } finally {
    b.done();
  }
});

test("a turn another plugin's Stop hook sent back, and an edit made during a retry, still get their one block", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    const again = { stop_hook_active: true };
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.ok(blocked(runHook("stop.mjs", stopPayload(b.work, "Done.", again), env)), "never blocked by this plugin yet");
    runHook("post-tool-use.mjs", editPayload(b.work, "b.html", { tool_use_id: "toolu_retry" }), env);
    assert.ok(blocked(runHook("stop.mjs", stopPayload(b.work, "Done.", again), env)), "a new edit during the retry");
    const last = runHook("stop.mjs", stopPayload(b.work, "Done.", again), env);
    assert.match(last.json.systemMessage, /2 visible change\(s\) finished without proof/);
    assert.deepEqual(owed(env), []);
  } finally {
    b.done();
  }
});

test("a spent claim without stop_hook_active (the session was killed and resumed) settles as unproved too", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.ok(blocked(runHook("stop.mjs", stopPayload(b.work, "Done."), env)));
    const next = runHook("stop.mjs", stopPayload(b.work, "Another turn."), env);
    assert.match(next.json.systemMessage, /1 visible change\(s\) finished without proof/);
  } finally {
    b.done();
  }
});

test("a valid line settles; a new edit after it is owed again and blocks again", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    const shot = capture(join(b.work, "shots", "a.png"), 1000);
    const r = runHook("stop.mjs", stopPayload(b.work, `Changed the heading.\n\nVisual proof: ${shot} — the home page`), env);
    assert.equal(r.stdout, "");
    assert.deepEqual(settles(env).map((s) => [s.how, s.proof]), [["proof", shot]]);
    capture(shot, -60_000); // the same capture, now older than the next edit
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.ok(blocked(runHook("stop.mjs", stopPayload(b.work, `Visual proof: ${shot} — old`), env)), "the old capture is older than the new edit");
  } finally {
    b.done();
  }
});

test("`Visual proof: none — <why>` settles; a rejected line leads the block text", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    const old = capture(join(b.work, "old.png"), -60_000);
    const r = runHook("stop.mjs", stopPayload(b.work, `Visual proof: ${old} — the page`), env);
    assert.ok(blocked(r));
    assert.match(r.json.reason, /^visual-proof: the `Visual proof:` line does not count: `.*old.png` is older than `.*a.html`, edited at /);
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Visual proof: none — the page needs a backend that is not running here", { stop_hook_active: true }), env).stdout, "");
    assert.equal(settles(env).at(-1).how, "none");
  } finally {
    b.done();
  }
});

test("a rejected line beside an accepted one is named, and the edits settle all the same; observe mode says nothing", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    const text = `Visual proof: ${join(b.work, "gone.png")} — the page\nVisual proof: ${capture(join(b.work, "s.png"), 1000)} — the page`;
    const note = /^visual-proof: accepted, but another `Visual proof:` line does not count: `.*gone\.png` does not exist$/;
    const gate = runHook("pre-tool-use.mjs", replyPayload(b.work, text, "toolu_r1"), env);
    assert.equal(denied(gate), false);
    assert.match(gate.json.systemMessage, note);
    assert.equal(existsSync(candidatePath(env, SESSION, "toolu_r1")), true);
    const stop = runHook("stop.mjs", stopPayload(b.work, text), env);
    assert.equal(blocked(stop), false);
    assert.match(stop.json.systemMessage, note);
    assert.deepEqual(owed(env), []);
    writeConfig(b.env, { mode: "observe" });
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html", { tool_use_id: "toolu_later" }), env);
    assert.equal(runHook("stop.mjs", stopPayload(b.work, `${text}\nVisual proof: none — checked`), env).stdout, "");
  } finally {
    b.done();
  }
});

test("Band: a reply without proof is denied once; the next reply passes and settles nothing; Stop then settles as unproved", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    const first = runHook("pre-tool-use.mjs", replyPayload(b.work, "Done, see the page."), env);
    assert.ok(denied(first), first.stdout);
    assert.match(first.json.hookSpecificOutput.permissionDecisionReason, /this reply shows no capture taken since.*same message_id/s);
    const second = runHook("pre-tool-use.mjs", replyPayload(b.work, "Done."), env);
    assert.equal(second.stdout, "");
    assert.deepEqual(settles(env), []);
    const stop = runHook("stop.mjs", stopPayload(b.work, "Replied."), env);
    assert.match(stop.json.systemMessage, /finished without proof/, "one block per edit across both gates");
  } finally {
    b.done();
  }
});

test("Band: an accepted reply saves a candidate; only a delivered result settles it", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    const shot = capture(join(b.work, "s.png"), 1000);
    const text = `Done.\nVisual proof: ${shot} — the page`;
    const delivered = '{"detail":"staged disposition for 00000000-0000-4000-8000-000000000000","staged":true}';

    // Passes here, then denied by another gate: no PostToolUse ever comes.
    assert.equal(runHook("pre-tool-use.mjs", replyPayload(b.work, text, "toolu_r1"), env).stdout, "");
    assert.equal(existsSync(candidatePath(env, SESSION, "toolu_r1")), true);
    assert.equal(owed(env).length, 1);
    // Passes, then fails: the error result settles nothing and drops the candidate.
    runHook("pre-tool-use.mjs", replyPayload(b.work, text, "toolu_r2"), env);
    runHook("post-tool-use.mjs", replyResultPayload(b.work, "toolu_r2", "no inbound room message is active in this turn"), env);
    assert.equal(existsSync(candidatePath(env, SESSION, "toolu_r2")), false);
    assert.equal(owed(env).length, 1);
    // A result for a call that has no candidate settles nothing.
    runHook("post-tool-use.mjs", replyResultPayload(b.work, "toolu_never", delivered), env);
    assert.equal(owed(env).length, 1);
    // Delivered: settled, as band.
    runHook("pre-tool-use.mjs", replyPayload(b.work, text, "toolu_r3"), env);
    runHook("post-tool-use.mjs", replyResultPayload(b.work, "toolu_r3", delivered), env);
    assert.deepEqual(owed(env), []);
    assert.equal(settles(env).at(-1).how, "band");
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Replied in the room."), env).stdout, "");
  } finally {
    b.done();
  }
});

test("one block per edit across both gates, with the two hooks racing as processes", async () => {
  for (let round = 0; round < 6; round++) {
    const b = box();
    try {
      const env = claudeEnv(b.env);
      runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
      const [stop, gate] = await Promise.all([startHook("stop.mjs", stopPayload(b.work, "Done."), env), startHook("pre-tool-use.mjs", replyPayload(b.work, "Done."), env)]);
      assert.equal(stop.status, 0);
      assert.equal(gate.status, 0);
      assert.equal(Number(blocked(stop)) + Number(denied(gate)), 1, `round ${round}: ${stop.stdout} | ${gate.stdout}`);
      assert.equal(claims(env).length, 1);
    } finally {
      b.done();
    }
  }
});

test("the claim race, forced: the Band gate decides first, Stop claims while it waits, the gate then finds the claim spent", () => {
  const b = box();
  try {
    const env = b.env;
    recordEdits(env, { session_id: SESSION, tool_use_id: "t1" }, [join(b.work, "a.html")]);
    let stopOut;
    const gateOut = gateHandle(replyPayload(b.work, "Done."), { env, testHooks: { afterRead: () => (stopOut = stopHandle(stopPayload(b.work, "Done."), { env })) } });
    assert.equal(stopOut.decision, "block");
    assert.equal(gateOut, null, "the gate found the claim spent and allowed");
  } finally {
    b.done();
  }
});

test("an edit appended between Stop's read and its settle stays owed", () => {
  const b = box();
  try {
    const env = b.env;
    recordEdits(env, { session_id: SESSION, tool_use_id: "t1" }, [join(b.work, "a.html")]);
    const shot = capture(join(b.work, "s.png"), 1000);
    const out = stopHandle(stopPayload(b.work, `Visual proof: ${shot} — x`), { env, testHooks: { afterRead: () => recordEdits(env, { session_id: SESSION, tool_use_id: "t2" }, [join(b.work, "b.css")]) } });
    assert.equal(out, null);
    assert.deepEqual(settles(env).map((s) => s.ids), [["t1#0"]]);
    assert.deepEqual(owed(env), [join(b.work, "b.css")]);
  } finally {
    b.done();
  }
});

test("both gates overlapping on one session settle only what each read", () => {
  const b = box();
  try {
    const env = b.env;
    recordEdits(env, { session_id: SESSION, tool_use_id: "t1" }, [join(b.work, "a.html")]);
    const shot = capture(join(b.work, "s.png"), 1000);
    const line = `Visual proof: ${shot} — x`;
    // The gate reads {t1}; while it waits, t2 is recorded and Stop reads {t1, t2} and, while it
    // waits, t3 is recorded; then Stop settles, then the gate saves its candidate.
    const gateOut = gateHandle(replyPayload(b.work, line, "toolu_rr"), {
      env,
      testHooks: {
        afterRead: () => {
          recordEdits(env, { session_id: SESSION, tool_use_id: "t2" }, [join(b.work, "b.css")]);
          stopHandle(stopPayload(b.work, line), { env, testHooks: { afterRead: () => recordEdits(env, { session_id: SESSION, tool_use_id: "t3" }, [join(b.work, "c.vue")]) } });
        },
      },
    });
    assert.equal(gateOut, null);
    assert.deepEqual(settles(env).map((s) => s.ids), [["t1#0", "t2#0"]]);
    postHandle(replyResultPayload(b.work, "toolu_rr", '{"detail":"staged disposition for x","staged":true}'), { env });
    assert.deepEqual(settles(env).map((s) => s.ids), [["t1#0", "t2#0"], ["t1#0"]]);
    assert.deepEqual(owed(env), [join(b.work, "c.vue")]);
  } finally {
    b.done();
  }
});

test("Codex: an apply_patch edit is recorded from cwd, and a Stop block is exit 2 with the reason on stderr", () => {
  const b = box();
  try {
    const env = codexEnv(b.env);
    const patch = "*** Begin Patch\n*** Add File: web/index.html\n+<h1>hi</h1>\n*** End Patch";
    const post = runHook("post-tool-use.mjs", { session_id: SESSION, turn_id: "t", cwd: b.work, hook_event_name: "PostToolUse", tool_name: "apply_patch", tool_use_id: "exec-1", tool_input: { command: patch }, tool_response: "Exit code: 0\n" }, env);
    assert.equal(post.status, 0);
    assert.deepEqual(owed(env), [join(b.work, "web", "index.html")]);
    const stop = runHook("stop.mjs", { session_id: SESSION, turn_id: "t", cwd: b.work, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "done" }, env);
    assert.equal(stop.status, 2);
    assert.equal(stop.stdout, "");
    assert.match(stop.stderr, /^visual-proof: you changed something visible \(`web\/index.html`\)/);
    const again = runHook("stop.mjs", { session_id: SESSION, turn_id: "t", cwd: b.work, hook_event_name: "Stop", stop_hook_active: true, last_assistant_message: "done" }, env);
    assert.equal(again.status, 0);
    assert.match(JSON.parse(again.stdout).systemMessage, /finished without proof/);
  } finally {
    b.done();
  }
});

test("an HTML edit in a project under the temp directory is recorded; one in the scratchpad is not", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    // b.work is under the system temp directory; it is the cwd, so it counts.
    runHook("post-tool-use.mjs", editPayload(b.work, "page.html", { scratchpad_dir: join(b.root, "scratchpad") }), env);
    assert.deepEqual(owed(env), [join(b.work, "page.html")]);
    runHook("post-tool-use.mjs", { ...editPayload(b.work, "x"), scratchpad_dir: join(b.root, "scratchpad"), tool_input: { file_path: join(b.root, "scratchpad", "page.html"), old_string: "a", new_string: "b" } }, env);
    assert.deepEqual(owed(env), [join(b.work, "page.html")]);
  } finally {
    b.done();
  }
});

test("observe: edits are recorded, Stop says nothing and records once what it would have done", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    writeConfig(env, { mode: "observe" });
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Done."), env).stdout, "");
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Done."), env).stdout, "");
    assert.equal(runHook("pre-tool-use.mjs", replyPayload(b.work, "Done."), env).stdout, "");
    const lines = readFileSync(join(sessionDir(env, SESSION), "observed.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].would, "block");
    assert.deepEqual(claims(env).filter((c) => !c.startsWith("observe-")), [], "no block claim is spent in observe");
  } finally {
    b.done();
  }
});

test("off (file or VISUAL_PROOF=off): nothing is recorded or said", () => {
  const b = box();
  try {
    const env = { ...claudeEnv(b.env), VISUAL_PROOF: "off" };
    assert.equal(runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env).stdout, "");
    assert.equal(existsSync(join(b.env.XDG_STATE_HOME, "visual-proof")), false);
    const env2 = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env2);
    writeConfig(env2, { mode: "off" });
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Done."), env2).stdout, "");
    assert.equal(runHook("pre-tool-use.mjs", replyPayload(b.work, "Done."), env2).stdout, "");
    assert.equal(runHook("post-tool-use.mjs", editPayload(b.work, "b.html"), env2).stdout, "");
    assert.equal(owed(env2).length, 1);
  } finally {
    b.done();
  }
});

test("faults fail open and are visible: an unwritable log, an unreadable log, an unwritable claim", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    const errors = () => readFileSync(join(b.env.XDG_STATE_HOME, "visual-proof", "errors.log"), "utf8");
    // A folder where edits.jsonl should be: the edit cannot be written, and the log cannot be read.
    mkdirSync(logPath(env, SESSION), { recursive: true });
    const post = runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.equal(post.status, 0);
    assert.match(post.json.systemMessage, /^visual-proof PostToolUse failed open: could not record the visible edit to .*a.html; that edit is not checked/);
    assert.match(errors(), /PostToolUse could not record the visible edit/);
    assert.equal(runHook("stop.mjs", stopPayload(b.work, "Done."), env).stdout, "");
    assert.match(errors(), /Stop .*edits.jsonl unreadable/);

    // A file where the claims folder should be: the block cannot be recorded, so the turn is allowed.
    const other = { ...env, XDG_STATE_HOME: join(b.root, "state2") };
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), other);
    writeFileSync(join(sessionDir(other, SESSION), "claims"), "");
    const stop = runHook("stop.mjs", stopPayload(b.work, "Done."), other);
    assert.match(stop.json.systemMessage, /^visual-proof Stop failed open: could not record the block/);
    const gate = runHook("pre-tool-use.mjs", replyPayload(b.work, "Done."), other);
    assert.match(gate.json.systemMessage, /^visual-proof PreToolUse failed open: could not record the deny/);
  } finally {
    b.done();
  }
});

test("a reply whose text is not a string, another tool, or no session id: the gate allows", () => {
  const b = box();
  try {
    const env = claudeEnv(b.env);
    runHook("post-tool-use.mjs", editPayload(b.work, "a.html"), env);
    assert.equal(runHook("pre-tool-use.mjs", { ...replyPayload(b.work, "x"), tool_input: { text: 5 } }, env).stdout, "");
    assert.equal(runHook("pre-tool-use.mjs", { ...replyPayload(b.work, "x"), tool_name: "Bash" }, env).stdout, "");
    assert.equal(runHook("pre-tool-use.mjs", { ...replyPayload(b.work, "x"), session_id: undefined }, env).stdout, "");
    assert.equal(runHook("stop.mjs", { ...stopPayload(b.work, "x"), session_id: 7 }, env).stdout, "");
  } finally {
    b.done();
  }
});
