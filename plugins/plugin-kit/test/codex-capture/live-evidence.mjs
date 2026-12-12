// live-evidence.mjs — the evidence readers live-part4.mjs judges each live row by (R24: a row
// passes only on the specific evidence it names, read from the record of the call or event).
// Pure: text in, verdict out. Tested against the captured Codex 0.175.0 rollouts in
// ../live-part4.test.mjs.

import { plainFileRead } from "../../lib/harness.mjs";

/** Each JSON line of a rollout (or log) text; lines that do not parse are skipped. */
export function lines(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object") out.push(v);
    } catch { /* a torn line */ }
  }
  return out;
}

/** The text of each developer message in a rollout, in order: where Codex puts hook additionalContext (U1 results). */
export function developerMessages(rollout) {
  const out = [];
  for (const e of lines(rollout)) {
    const p = e.payload;
    if (e.type === "response_item" && p?.type === "message" && p.role === "developer") {
      out.push((p.content ?? []).map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n"));
    }
  }
  return out;
}

/** The input text of each tool call in a rollout: code-mode exec code, and function-call arguments. */
export function toolCallInputs(rollout) {
  const out = [];
  for (const e of lines(rollout)) {
    const p = e.payload;
    if (e.type !== "response_item") continue;
    if (p?.type === "custom_tool_call" && typeof p.input === "string") out.push(p.input);
    else if (p?.type === "function_call" && typeof p.arguments === "string") out.push(p.arguments);
  }
  return out;
}

/**
 * Whether the session holds an unambiguous record of reading `<skill>/SKILL.md`: a structured shell
 * call (a function_call whose JSON arguments carry `cmd` or `command`) whose whole command is a plain
 * read of that file (lib/harness.mjs plainFileRead), and whose own function_call_output (same
 * call_id) holds `nameLine`, the shipped SKILL.md's `name:` line (Jo's decision: check success).
 * Code-mode exec text, comments, echoes, chains, pagers and failed reads are not observed reads.
 */
export function skillRead(rollout, skill, nameLine) {
  if (typeof nameLine !== "string" || !nameLine) return false;
  const entries = lines(rollout);
  const outputs = new Map();
  for (const e of entries) {
    const p = e.payload;
    if (e.type === "response_item" && p?.type === "function_call_output" && typeof p.call_id === "string") outputs.set(p.call_id, typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? ""));
  }
  for (const e of entries) {
    const p = e.payload;
    if (e.type !== "response_item" || p?.type !== "function_call" || typeof p.arguments !== "string" || typeof p.call_id !== "string") continue;
    let args;
    try { args = JSON.parse(p.arguments); } catch { continue; }
    const cmd = Array.isArray(args?.cmd) ? args.cmd.join(" ") : args?.cmd ?? args?.command;
    const path = plainFileRead(Array.isArray(cmd) ? cmd.join(" ") : cmd);
    if (!path || !(path === `${skill}/SKILL.md` || path.endsWith(`/${skill}/SKILL.md`))) continue;
    if ((outputs.get(p.call_id) ?? "").split("\n").some((l) => l.trim() === nameLine)) return true;
  }
  return false;
}

/** A skill-load row: "pass" only on an observed read; with none, "unknown: skill read not observed". */
export function skillVerdict(sessions, observed) {
  const v = verdict(sessions, observed);
  return v === "fail" ? "unknown: skill read not observed" : v;
}

/** Whether a rollout has a compaction (a `compacted` line) followed later by a developer message holding `marker`. */
export function restoredAfterCompaction(rollout, marker) {
  let compacted = false;
  for (const e of lines(rollout)) {
    if (e.type === "compacted") compacted = true;
    else if (compacted && e.type === "response_item" && e.payload?.type === "message" && e.payload.role === "developer") {
      if ((e.payload.content ?? []).some((c) => typeof c?.text === "string" && c.text.includes(marker))) return true;
    }
  }
  return false;
}

/** Whether a plugin's Codex tool-log text holds a recorded shell call whose command contains `marker`. */
export function recordedCall(logText, marker) {
  return lines(logText).some((l) => typeof l.tool_use_id === "string" && typeof l.tool_name === "string" && typeof l.tool_input?.command === "string" && l.tool_input.command.includes(marker));
}

/**
 * A row's verdict: "unknown: session failed" when any session it rests on failed (no thread id, a
 * nonzero exit, a timeout), else "pass" or "fail" by the evidence.
 */
export function verdict(sessions, evidenceHolds) {
  if (sessions.some((s) => !s || !s.thread || s.code !== 0 || s.timedOut)) return "unknown: session failed";
  return evidenceHolds ? "pass" : "fail";
}
