// statement.mjs — the agent's `Skills: …` line. The label and the value are parsed separately;
// emphasis may wrap the label, the label with its colon, the value, or the whole line
// (PLAN.md 3.3, Codex review SC-003).
//
// parseStatement(text) → null | { none: boolean, names: string[] }
//   1. the first line matching STATEMENT (group 1, the opening emphasis, is reused as a
//      backreference so `**Skills:**`, `**Skills**:`, `*Skills:*`, `_Skills_:` and `Skills:` match);
//   2. value = group 2 trimmed; when group 1 is set and the value ends with it, it is dropped
//      (whole-line emphasis); one pair of `**`, `__`, `*`, `_` or backticks around the value is
//      unwrapped; one trailing period is dropped;
//   3. `none` (any case) → { none: true, names: [] };
//   4. otherwise the value split on commas, each name unwrapped the same way, empties dropped;
//      no names left → null.
// Bulleted lines (`- Skills: …`) are not accepted in v1. A line inside a fenced code block (``` or
// ~~~, opener indented at most three spaces, closed by a fence of the same character at least as
// long, or left open to the end of the text) is an example, not a declaration, and is skipped.
// findStatement(text) → the same plus `text`, the matched line verbatim (at most 300 characters).

export const STATEMENT = /^[ \t]*([*_]{1,2})?Skills?\1?[ \t]*:[ \t]*(?:\1(?=[ \t]|$))?[ \t]*(.*)$/im;
export const TEXT_MAX = 300;

const PAIRS = ["**", "__", "*", "_", "`"];

/** Remove one pair of emphasis or backticks wrapping the whole of `s`. */
function unwrap(s) {
  const t = s.trim();
  for (const p of PAIRS) {
    if (t.length > 2 * p.length && t.startsWith(p) && t.endsWith(p)) return t.slice(p.length, -p.length).trim();
  }
  return t;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\r]*)\r?$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/;

/**
 * `text` with every line inside a fenced code block blanked to spaces of the same length (line
 * breaks, `\r` and the fence lines kept), so offsets hold and STATEMENT cannot match inside a fence.
 * Same rule as plugins/output-types/lib/receipts.mjs maskFences, line-based so a longer closing
 * fence closes and an opener indented four spaces does not open.
 */
export function maskFences(text) {
  let fence = null;
  return text
    .split("\n")
    .map((line) => {
      if (fence) {
        const c = FENCE_CLOSE.exec(line);
        if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
        else return line.replace(/[^\r]/g, " ");
        return line;
      }
      const o = FENCE_OPEN.exec(line);
      // A backtick fence's info string may not contain a backtick (CommonMark 4.5).
      if (o && !(o[1][0] === "`" && o[2].includes("`"))) fence = o[1];
      return line;
    })
    .join("\n");
}

export function findStatement(text) {
  if (typeof text !== "string") return null;
  const m = STATEMENT.exec(maskFences(text));
  if (!m) return null;
  const open = m[1];
  let value = m[2].trim();
  if (open && value.endsWith(open)) value = value.slice(0, -open.length).trim();
  value = unwrap(value);
  if (value.endsWith(".")) value = value.slice(0, -1).trim();
  // Outside a fence the masked text is the original, so the matched line is verbatim.
  const line = m[0].replace(/^[\r\n]+/, "").slice(0, TEXT_MAX);
  if (value.toLowerCase() === "none") return { none: true, names: [], text: line };
  const names = value.split(",").map(unwrap).filter(Boolean);
  if (!names.length) return null;
  return { none: false, names, text: line };
}

export function parseStatement(text) {
  const s = findStatement(text);
  return s ? { none: s.none, names: s.names } : null;
}
