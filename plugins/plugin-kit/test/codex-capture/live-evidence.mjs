// live-evidence.mjs — the evidence readers live-part4.mjs judges each live row by (R24: a row
// passes only on the specific evidence it names, read from the record of the call or event).
// Pure: text in, verdict out. Tested against the captured Codex 0.175.0 rollouts in
// ../codex-capture.test.mjs.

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

const READER = "(?:cat|sed|head|tail|less|more|nl|bat|awk)";
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether some tool call read `<skill>/SKILL.md`: the path follows a reader command (cat, sed,
 * head, …) in the same command string, or a file-read tool names it. A command that only mentions
 * the path (echo, ls, a comment) is not a read.
 */
export function skillRead(rollout, skill) {
  const path = `${escape(skill)}/SKILL\\.md`;
  const shell = new RegExp(`(?:^|[\\s"'\`;&|(])${READER}\\s[^"\\n\`;&|]*${path}`);
  const tool = new RegExp(`"(?:path|file_path)"\\s*:\\s*"[^"]*${path}"`);
  return toolCallInputs(rollout).some((t) => shell.test(t) || tool.test(t));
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
