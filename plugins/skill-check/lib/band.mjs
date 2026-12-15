// band.mjs — read the sender's words out of a Band room message. Band runs the agent with the
// whole envelope as the prompt: a header line, Band's instruction paragraphs, one
// `<band-message …>` element whose body is the sender's text, then `<band-context …>`. Band writes
// a `<` inside a body as `&lt;` and an `&` as `&amp;`, so a body cannot open a second element.
//
// Copied, not imported, from brb (plugins/brb/lib/band.mjs at c37b158): plugins install
// separately. The differences: `words` is decoded for any sender (brb sets it only for
// `from-type="human"`), because most Band work arrives agent-to-agent; the header kind, the
// sender type, the question-box mark and the element count are returned so lib/trivial.mjs can
// name a skip reason; no message or room id is read.
//
// bandPrompt(prompt)  null when the prompt is not a Band envelope (no header at byte 0). Otherwise
//                     { pushed, ok, fromType, human, hitl, words }. `ok` is false unless there is
//                     exactly one element, and then every other field but `pushed` is null or
//                     false. `words` is null when the raw body holds the question-box answer mark.
// bandWords(rawBody)  the only decoder: Band's escaping undone once, every `@owner/agent` mention
//                     removed, trimmed.
//
// How it fails: Band changes its format. A header that no longer matches is "not a Band prompt",
// and the prompt is classified as plain text, which still injects (fails toward nudging, not
// silence). A missing or doubled element is `ok: false`, which lib/trivial.mjs skips as
// `band-malformed`, so the rate is visible in the marker records.

export const BAND_HEADERS = Object.freeze(["[INCOMING BAND MESSAGE]\n", "[BAND MESSAGE PUSHED INTO ACTIVE TURN]\n"]);
export const PUSHED_HEADER = BAND_HEADERS[1];
/** The question-box answer mark: U+2063, `jam-hitl-answer`, U+2063. */
export const HITL_MARK = "⁣jam-hitl-answer⁣";

const OPEN = /<band-message[\s>]/g;
const CLOSE = /<\/band-message>/g;
const ELEMENT = /<band-message\s([^>]*)>([\s\S]*?)<\/band-message>/;
const ATTR = /([\w-]+)="([^"]*)"/g;
const MENTION = /(^|\s)@[\w.-]+\/[\w.-]+(?=$|[\s,:;!?])/g;

/**
 * @param {unknown} prompt  the UserPromptSubmit `prompt`
 * @returns {null | { pushed: boolean, ok: boolean, fromType: string|null, human: boolean, hitl: boolean, words: string|null }}
 */
export function bandPrompt(prompt) {
  if (typeof prompt !== "string" || !BAND_HEADERS.some((h) => prompt.startsWith(h))) return null;
  const pushed = prompt.startsWith(PUSHED_HEADER);
  const none = { pushed, ok: false, fromType: null, human: false, hitl: false, words: null };
  if ((prompt.match(OPEN) ?? []).length !== 1 || (prompt.match(CLOSE) ?? []).length !== 1) return none;
  const m = ELEMENT.exec(prompt);
  if (!m) return none;
  const attrs = Object.fromEntries([...m[1].matchAll(ATTR)].map(([, k, v]) => [k, v]));
  const fromType = attrs["from-type"] || null;
  // The raw body is checked for the mark: U+2063 is not entity-escaped.
  const hitl = m[2].includes(HITL_MARK);
  return { pushed, ok: true, fromType, human: fromType === "human", hitl, words: hitl ? null : bandWords(m[2]) };
}

/** The raw element body → Band's `&amp;` and `&lt;` undone once, every `@owner/agent` mention removed, trimmed. */
export function bandWords(rawBody) {
  const decoded = String(rawBody ?? "").replace(/&(amp|lt);/g, (_, e) => (e === "amp" ? "&" : "<"));
  return decoded.replace(MENTION, "$1").trim();
}
