// band.mjs — a brb word that arrives inside a Band room message. Band runs Claude with the whole
// envelope as the prompt: an instruction header, Band's instruction paragraphs, one
// `<band-message …>` element whose body is the sender's text, then `<band-context …>`. Band writes
// a `<` inside a body as `&lt;` and an `&` as `&amp;`, so a body cannot open a second element.
//
// Copied, not imported, from ledger's envelope rules (plugins/ledger/hooks/user-prompt.mjs
// bandElement): plugins install separately. The differences: each header carries its newline; the
// message id and room id are returned only when usable; mentions are removed anywhere in the
// body, not only leading; and decoding happens in one place, bandWords.
//
// bandPrompt(prompt)  null when the prompt is not a Band envelope (no header at byte 0). Otherwise
//                     { id, room, fromId, human, words }. With anything but exactly one element
//                     every field is null or false. `words` is set only for a human sender
//                     (`from-type` exactly `human`) whose body has no question-box answer mark;
//                     it is the body through bandWords. Nothing else of the envelope is read.
// bandWords(rawBody)  the only decoder: Band's escaping undone once, every `@owner/agent` mention
//                     removed, trimmed.
//
// How it fails: Band changes its format. A header or tag that no longer matches is "not a Band
// prompt" or "no element": no word is recognised and the prompt takes the ordinary path, which
// fails safe. An id or room outside USABLE_ID reads as null, and the prompt hook refuses the word
// with a diagnostic (hooks/user-prompt-submit.mjs).

export const BAND_HEADERS = Object.freeze(["[INCOMING BAND MESSAGE]\n", "[BAND MESSAGE PUSHED INTO ACTIVE TURN]\n"]);
/** The question-box answer mark: U+2063, `jam-hitl-answer`, U+2063. Its option text can be agent-written. */
export const HITL_MARK = "⁣jam-hitl-answer⁣";
/** A message or room id brb will paste into an instruction or store as a pin. A UUID matches. */
export const USABLE_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{7,127}$/;

const OPEN = /<band-message[\s>]/g;
const CLOSE = /<\/band-message>/g;
const ELEMENT = /<band-message\s([^>]*)>([\s\S]*?)<\/band-message>/;
const ATTR = /([\w-]+)="([^"]*)"/g;
const MENTION = /(^|\s)@[\w.-]+\/[\w.-]+(?=$|[\s,:;!?])/g;

const usable = (v) => (typeof v === "string" && USABLE_ID.test(v) ? v : null);

/**
 * @param {unknown} prompt  the UserPromptSubmit `prompt`
 * @returns {null | { id: string|null, room: string|null, fromId: string|null, human: boolean, words: string|null }}
 */
export function bandPrompt(prompt) {
  if (typeof prompt !== "string" || !BAND_HEADERS.some((h) => prompt.startsWith(h))) return null;
  const none = { id: null, room: null, fromId: null, human: false, words: null };
  if ((prompt.match(OPEN) ?? []).length !== 1 || (prompt.match(CLOSE) ?? []).length !== 1) return none;
  const m = ELEMENT.exec(prompt);
  if (!m) return none;
  const attrs = Object.fromEntries([...m[1].matchAll(ATTR)].map(([, k, v]) => [k, v]));
  const human = attrs["from-type"] === "human";
  // The raw body is checked for the mark: U+2063 is not entity-escaped. Decoding is bandWords' alone.
  const words = human && !m[2].includes(HITL_MARK) ? bandWords(m[2]) : null;
  return { id: usable(attrs.id), room: usable(attrs.room), fromId: attrs["from-id"] || null, human, words };
}

/** The raw element body → Band's `&amp;` and `&lt;` undone once, every `@owner/agent` mention removed, trimmed. */
export function bandWords(rawBody) {
  const decoded = String(rawBody ?? "").replace(/&(amp|lt);/g, (_, e) => (e === "amp" ? "&" : "<"));
  return decoded.replace(MENTION, "$1").trim();
}
