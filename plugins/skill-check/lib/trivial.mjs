// trivial.mjs — the one place skill-check's skip rules live. A pure function of the prompt: the
// UserPromptSubmit hook classifies each prompt once and writes the result into the turn's marker,
// and the Stop hook checks only turns whose marker says `checked`, so no other file repeats a rule.
//
// classify(prompt) → { status: "checked" | "skip", reason, band, from, text }
//   band    true when the prompt is a Band envelope (lib/band.mjs)
//   from    the envelope's `from-type` ("human", "agent", …) or null
//   text    the words the rules looked at (the element body for Band, else the prompt)
//   reason  null when checked, else one of:
//     pushed          `[BAND MESSAGE PUSHED INTO ACTIVE TURN]` header
//     band-malformed  a Band header without exactly one `<band-message>` element
//     hitl-answer     a Band question-box answer
//     agent-message   another agent opened the turn: the trimmed prompt starts with
//                     `<agent-message ` or `<cross-session-message ` (a subagent hand-back or a
//                     peer session), optionally after `Another Claude session sent a message:`.
//                     Claude Code writes that opener with isMeta true, so Stop could never judge
//                     it. A tag quoted later in a person's prompt stays checked.
//     slash-command   starts with `/` or contains `<command-name>`
//     hook-forced     starts with `Stop hook feedback`
//     brb-word        a word brb acts on (copied from plugins/brb/hooks/user-prompt-submit.mjs
//                     header at c37b158: `brb`, `brb <note>`, `back`, `pending`, and the returned
//                     digest's `3`, `done 3`, `brb item 3`, `brb clear`; not imported)
//     trivial         after normalise(): empty, 2 words or fewer, or an acknowledgement
//
// How it fails: a short real request (`fix tests`) is skipped as trivial: no nudge that turn. The
// marker records the reason, so the skip rate is reviewable.

import { bandPrompt } from "./band.mjs";

export const ACKNOWLEDGEMENTS = Object.freeze(["ok", "okay", "k", "thanks", "thank you", "ty", "yes", "no", "yep", "nope", "go", "go ahead", "do it", "lgtm", "sounds good", "ship it", "continue", "done"]);
/** The single words brb acts on. */
export const BRB_WORDS = Object.freeze(["brb", "back", "pending"]);
/** brb's word forms: `brb [note]`, `back`, `pending`, `<n>`, `done <n>`, `brb item <n>`, `brb done <n>`, `brb clear`. */
const BRB_FORMS = [/^brb(\s.*)?$/, /^back$/, /^pending$/, /^\d+$/, /^done \d+$/];
/** An agent-opened turn: the optional preamble line, then one of the two message tags, at the start. */
const AGENT_MESSAGE = /^(?:Another Claude session sent a message:\s*)?<(?:agent-message|cross-session-message)[\s>]/;

/** Lowercase; strip punctuation, symbols and emoji; collapse whitespace. */
export function normalise(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const result = (status, reason, band, from, text) => ({ status, reason, band, from, text });

/**
 * @param {unknown} prompt  the UserPromptSubmit `prompt`
 */
export function classify(prompt) {
  const b = bandPrompt(prompt);
  let text;
  if (b) {
    if (b.pushed) return result("skip", "pushed", true, b.fromType, b.words ?? "");
    if (!b.ok) return result("skip", "band-malformed", true, null, "");
    if (b.hitl) return result("skip", "hitl-answer", true, b.fromType, "");
    text = b.words ?? "";
  } else {
    text = typeof prompt === "string" ? prompt : "";
  }
  const band = Boolean(b);
  const from = b ? b.fromType : null;
  const trimmed = text.trim();
  if (!band && AGENT_MESSAGE.test(trimmed)) return result("skip", "agent-message", band, from, text);
  if (trimmed.startsWith("/") || trimmed.includes("<command-name>")) return result("skip", "slash-command", band, from, text);
  if (trimmed.startsWith("Stop hook feedback")) return result("skip", "hook-forced", band, from, text);
  const words = normalise(trimmed);
  if (BRB_FORMS.some((re) => re.test(trimmed.toLowerCase()))) return result("skip", "brb-word", band, from, text);
  if (!words || words.split(" ").length <= 2 || ACKNOWLEDGEMENTS.includes(words)) return result("skip", "trivial", band, from, text);
  return result("checked", null, band, from, text);
}
