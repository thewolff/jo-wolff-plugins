// receipts.test.mjs — lib/receipts.mjs: which labels count (bold, at a line's start after any
// list or quote marker, or followed by a colon or the line's end; inline in a sentence unless only
// mentioned; never casual prose, never inside a fence), where a statement ends, which receipt
// shapes satisfy each label, the warning's cap, the config read, and the judge stage with a fake runner.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BLOCK_ENV,
  NEEDS,
  WARNING_CAP,
  blockEnabled,
  configPath,
  extractStatements,
  hasFileLine,
  judgeEnabled,
  judgeFor,
  judgePrompt,
  judgeStage,
  logSkipped,
  maskFences,
  missingReceipt,
  nameOf,
  readConfig,
  renderBlock,
  renderBlockNotice,
  renderReplyDeny,
  renderWarning,
  skippedLogPath,
} from "../lib/receipts.mjs";
import { sandbox } from "./helpers.mjs";

const labels = (md) => extractStatements(md).map((s) => [s.line, s.label, s.text]);

// ─── labels ─────────────────────────────────────────────────────────────────────────────

test("labels: bold CLAIM/CITE at a line's start (after list or quote markers) or followed by a colon or the line's end, with a qualifier or a colon, or inline in a sentence; a mention, casual prose, unbolded, other words, and fenced text never count", () => {
  const md = [
    "# Report", // 1
    "", // 2
    "**CLAIM**", // 3
    "First, block-leading.", // 4
    "", // 5
    "The hook exits 0 (**CLAIM**) on every path.", // 6
    "- **CITE (partial)**: third, qualified.", // 7
    "- **CLAIM:** fourth, with a colon.", // 8
    "", // 9
    "This paragraph mentions CLAIM and CITE casually, and **GUESS** is not a label.", // 10
    "| CLAIM | an unbolded table cell | is not a label |", // 11
    "```", // 12
    "**CLAIM** inside a fence is a quoted example, not a label", // 13
    "```", // 14
    "~~~md", // 15
    "**CITE** inside a tilde fence either", // 16
    "~~~", // 17
    "**CITE** fifth, after the fences.", // 18
    "> **CLAIM** sixth, in a quote.", // 19
    "", // 20
    "Result **CLAIM**: seventh, a lead-in then a colon.", // 21
    "", // 22
    "Under the contract, **CLAIM** and **CITE** are the only two labels.", // 23
    "", // 24
    "- a list item", // 25
    "  ```", // 26
    "  **CLAIM** inside an indented fence", // 27
    "  ```", // 28
  ].join("\n");
  assert.deepEqual(labels(md), [
    [3, "CLAIM", "First, block-leading."],
    [6, "CLAIM", "The hook exits 0 (**CLAIM**) on every path."],
    [7, "CITE", "third, qualified."],
    [8, "CLAIM", "fourth, with a colon."],
    [18, "CITE", "fifth, after the fences."],
    [19, "CLAIM", "sixth, in a quote."],
    [21, "CLAIM", "seventh, a lead-in then a colon."],
  ]);
});

test("inline labels: the enclosing sentence and the next line are the statement; a label joined to another, quoted, or followed by a word about it is a mention", () => {
  assert.deepEqual(labels("The hook never blocks (**CLAIM**)"), [[1, "CLAIM", "The hook never blocks (**CLAIM**)"]]);
  assert.equal(missingReceipt(extractStatements("The hook never blocks (**CLAIM**)")[0]), NEEDS.CLAIM, "R2-1: an unreceipted inline label warns");
  assert.deepEqual(labels("Under the contract, **CLAIM** and **CITE** are the only two labels."), []);
  const receipted = extractStatements("`/abs/file.mjs:12` sets the flag (**CLAIM**).");
  assert.deepEqual(receipted.map((s) => s.text), ["`/abs/file.mjs:12` sets the flag (**CLAIM**)."]);
  assert.equal(missingReceipt(receipted[0]), null, "the receipt sits in the sentence");
  assert.deepEqual(labels("Done. The hook never blocks (**CLAIM**), so the turn ends. Next sentence."), [[1, "CLAIM", "The hook never blocks (**CLAIM**), so the turn ends."]], "only the enclosing sentence");
  assert.deepEqual(labels("- The hook never blocks, per the **CLAIM** above it."), [[1, "CLAIM", "The hook never blocks, per the **CLAIM** above it."]], "a list marker is not part of the sentence");
  const nextLine = extractStatements("The flag is set (**CLAIM**).\nsee /abs/file.mjs:12\n\nnot part");
  assert.deepEqual(nextLine.map((s) => s.text), ["The flag is set (**CLAIM**).\nsee /abs/file.mjs:12"]);
  assert.equal(missingReceipt(nextLine[0]), null, "a receipt on the following line counts");
  assert.deepEqual(labels("The flag is set (**CLAIM**).\n**CITE** b https://x.y"), [[1, "CLAIM", "The flag is set (**CLAIM**)."], [2, "CITE", "b https://x.y"]], "a following line with its own label is not taken");
  assert.deepEqual(labels("A fact you checked carries **CLAIM** and its receipt."), [], "followed by and");
  assert.deepEqual(labels("Label only facts. **CLAIM** needs an inspectable receipt."), [], "followed by needs");
  assert.deepEqual(labels("The **CITE** label covers vendor behaviour."), [], "followed by label");
  assert.deepEqual(labels("Write `**CLAIM**` before the receipt."), [], "in code");
  assert.deepEqual(labels("Use **CLAIM**, **CITE**, or neither."), [], "a comma list");
  assert.deepEqual(labels("Either **CLAIM**/**CITE** fits here."), [], "a slash pair");
});

test("statement end: the next label, a heading, a rule, an HTML comment, or a bold-only line; a following fence belongs to the statement; CRLF is fine", () => {
  assert.deepEqual(labels("**CLAIM** a\n## Heading\nnot part"), [[1, "CLAIM", "a"]]);
  assert.deepEqual(labels("**CLAIM** a\n---\nnot part"), [[1, "CLAIM", "a"]]);
  assert.deepEqual(labels("**CLAIM** a\n<!-- c -->\nnot part"), [[1, "CLAIM", "a"]]);
  assert.deepEqual(labels("**CLAIM** a\n**Needs you**\nnot part"), [[1, "CLAIM", "a"]]);
  assert.deepEqual(labels("**CLAIM** a\n\nnot part, a new paragraph"), [[1, "CLAIM", "a"]]);
  assert.deepEqual(labels("**CLAIM** a\nreceipt on the next line /x/y.ts:1"), [[1, "CLAIM", "a\nreceipt on the next line /x/y.ts:1"]]);
  assert.deepEqual(labels("1. **CLAIM** a\n2. lead-in **CITE**: b"), [
    [1, "CLAIM", "a"],
    [2, "CITE", "b"],
  ]);
  assert.deepEqual(labels("**CLAIM** the build is clean:\n\n```\n$ npm run build\n\n> built in 2s\n```\n\nnot part"), [[1, "CLAIM", "the build is clean:\n\n```\n$ npm run build\n\n> built in 2s\n```"]], "a blank line inside a fence does not end the statement");
  assert.deepEqual(labels("- **CLAIM** the suite:\n\n  ```\n  $ node --test\n\n  ℹ pass 12\n  ```"), [[1, "CLAIM", "the suite:\n\n  ```\n  $ node --test\n\n  ℹ pass 12\n  ```"]], "an indented fence under a list item belongs to the statement");
  assert.deepEqual(labels("**CLAIM** a\n\n```\ncmd\nout\n```\n"), [[1, "CLAIM", "a\n\n```\ncmd\nout\n```"]]);
  assert.deepEqual(labels("**CLAIM** a\r\n\r\n**CITE** b\r\n"), [
    [1, "CLAIM", "a"],
    [3, "CITE", "b"],
  ]);
  assert.deepEqual(labels("**CLAIM**\n\n**CITE** only the second has text"), [[3, "CITE", "only the second has text"]]);
  assert.deepEqual(labels(""), []);
  assert.deepEqual(labels(null), []);
  assert.deepEqual(labels("no labels at all, just CLAIM in prose"), []);
});

test("maskFences blanks the inside of a fence, keeps every newline, the fence lines and the text's length; an unterminated fence runs to the end", () => {
  const md = "a\n```js\nx\n```\nb\n```\nopen";
  const masked = maskFences(md);
  assert.equal(masked.length, md.length);
  assert.equal(masked.split("\n").length, md.split("\n").length);
  assert.equal(masked, "a\n```js\nx\n```\nb\n```\nxxxx");
});

// ─── receipt shapes ─────────────────────────────────────────────────────────────────────

const claim = (text) => missingReceipt({ label: "CLAIM", text });
const cite = (text) => missingReceipt({ label: "CITE", text });

test("CLAIM: an absolute /-rooted file:line or range passes; a relative path, a bare path, or ~/ does not", () => {
  assert.equal(claim("the route is in /Users/me/repo/src/routes/feeds.ts:41"), null);
  assert.equal(claim("see `/srv/app/lib/x.mjs:12-30`"), null);
  assert.equal(claim("see /srv/app/lib/x.mjs:12–30 (en dash)"), null);
  assert.equal(claim("the route is in src/routes/feeds.ts:41"), NEEDS.CLAIM);
  assert.equal(claim("the route is in /Users/me/repo/src/routes/feeds.ts"), NEEDS.CLAIM);
  assert.equal(claim("the route is in ~/repo/src/routes/feeds.ts:41"), NEEDS.CLAIM);
  assert.equal(claim("a time like 12:30 is not a receipt"), NEEDS.CLAIM);
  assert.equal(claim("nothing checked here"), NEEDS.CLAIM);
});

test("CLAIM: a fence with the command and its output, a fenced command plus a result phrase, or a command (`$ cmd`, or code with a space in it) with `→ output` on its line or the next passes; inline code next to a result word, or a symbol before an arrow, does not", () => {
  assert.equal(claim("ran it:\n```\nnode x.mjs\nhello\n```"), null);
  assert.equal(claim("ran it:\n```sh\nnode x.mjs\n```"), NEEDS.CLAIM, "a one-line fence is a command with no output and no result word");
  assert.equal(claim("ran it:\n```sh\nnode x.mjs\n```\nand it passed"), null);
  assert.equal(claim("the build is clean:\n\n```\n$ npm run build\n\n> built in 2s\n```"), null, "probe case D: a blank line inside the fence");
  assert.equal(claim("the suite:\n\n  ```\n  $ node --test\n  ℹ pass 12\n  ```"), null, "probe case I: an indented fence");
  assert.equal(claim("`$ npm test` → exit 0, 12 passing"), null);
  assert.equal(claim("$ git status --porcelain -> (nothing)"), null);
  assert.equal(claim("clean tree:\n- `$ git status --porcelain`\n- → nothing printed"), null);
  assert.equal(claim("`resolveJudgeCommand` returns null when nothing is configured."), NEEDS.CLAIM, "probe case G: a symbol in code is not a command");
  assert.equal(claim("`handle()` -> nothing useful here."), NEEDS.CLAIM, "probe case L: an arrow after a symbol is not a result");
  assert.equal(claim("`npm test` → exit 0, 12 passing"), null, "code with a space inside reads as a command");
  assert.equal(claim("`handle()` and `x` -> null"), NEEDS.CLAIM, "the prose between two spans is not a span");
  assert.equal(claim("ran `node --test`: it printed 46 pass"), NEEDS.CLAIM, "a result word is not an arrow");
  assert.equal(claim("`npm test` printed `tests 134`, `pass 134`"), null, "a result word with the output quoted in code is the command and its result");
  assert.equal(claim("`node --test` in `plugins/x` printed `tests 76`, `pass 76`"), null, "plain words and a path span between the command and the output word");
  assert.equal(claim("`npm test` exited with `exit code 1`"), null);
  assert.equal(claim("`handle()` returns `null`"), NEEDS.CLAIM, "a symbol before a quoted result is not a command");
  assert.equal(claim("`npm test` printed\n`tests 3`"), NEEDS.CLAIM, "the quoted output is on the command's line");
  assert.equal(claim("`$ npm test`"), NEEDS.CLAIM, "a command alone");
  assert.equal(claim("`$ npm test`\nand then it was fine"), NEEDS.CLAIM, "the next line does not open with an arrow");
  assert.equal(claim("the tests exit 0"), NEEDS.CLAIM);
});

// Shapes taken from statements the blocking hook rejected on 2026-12-14 although each named a real
// command and its real output (output-types-blocks-review-20261214.md, class (b)).
test("CLAIM shape 1: an output word anywhere later on the command's line, with words before the quoted output, passes", () => {
  assert.equal(claim("`shasum -a 256 f` printed the same hash, `682f8e7e`, for both files."), null, "block 4");
  assert.equal(claim("Receipt: `band doctor` printed 13 lines with `Connected`, 3 with `Failed`."), null, "block 28");
  assert.equal(claim("`tail -1 /x/jamd.log` still prints the line stamped `2026-12-15T00:25:07Z`."), null, "block 7");
  assert.equal(claim("`npm test` printed the same hash"), NEEDS.CLAIM, "an output word with nothing quoted after it");
  assert.equal(claim("`npm test` printed the same hash\n`682f8e7e`"), NEEDS.CLAIM, "the quoted output is on the command's line");
  assert.equal(claim("`handle()` printed the same hash, `682f8e7e`"), NEEDS.CLAIM, "a symbol is not a command");
});

test("CLAIM shape 2: the line after the command opening `Output:` or `Result:` with a code span, a double-quoted string or a number passes", () => {
  assert.equal(claim("Band told me to kill it.\nCommand: `band daemon status`\nOutput: `daemon stuck (pid 39158)`"), null, "block 7");
  assert.equal(claim("Command: `band daemon status`\nResult: \"daemon running (v0.6.3)\""), null);
  assert.equal(claim("Command: `wc -l blocks.log`\n- Output: 46"), null, "a number, after a list marker");
  assert.equal(claim("Command: `band daemon status`\nOutput: it looked fine"), NEEDS.CLAIM, "no span, quote or number on the output line");
  assert.equal(claim("Nothing was run.\nOutput: `daemon running`"), NEEDS.CLAIM, "an output line with no command before it");
  assert.equal(claim("Command: `band daemon status`\n\nOutput: `daemon running`"), NEEDS.CLAIM, "the output line follows the command's line directly");
});

test("CLAIM shape 2: a number counts only when it opens the Output: or Result: value, not when it sits in prose", () => {
  assert.equal(claim("Command: `wc -l blocks.log`\nOutput: 46"), null, "a bare number");
  assert.equal(claim("Command: `npm test`\nResult: 3 passed"), null, "a value opening with a number");
  assert.equal(claim("Command: `wc -l blocks.log`\n**Output:** 46"), null, "a number after a bold label");
  assert.equal(claim("Command: `npm test`\nOutput: unavailable after 3 retries"), NEEDS.CLAIM, "a digit inside prose");
  assert.equal(claim("Command: `npm test`\nResult: not captured; see step 2"), NEEDS.CLAIM, "a digit inside prose");
});

test("CLAIM shape 3: output in double quotes in place of a code span passes", () => {
  assert.equal(claim("`npx vitest run --project=unit x.test.tsx` printed \"Tests 40 passed (40)\"."), null, "block 46");
  assert.equal(claim("`npx vitest run x.test.tsx` printed “Tests 40 passed (40)”."), null, "curly quotes");
  assert.equal(claim("the suite printed \"Tests 40 passed (40)\"."), NEEDS.CLAIM, "quoted output with no command");
  assert.equal(claim("`npm test` printed \"\"."), NEEDS.CLAIM, "empty quotes are not output");
});

test("CLAIM shape 4: a command followed by `printed nothing`, `prints nothing`, `no output`, `exited 0` or `exit code N` passes", () => {
  assert.equal(claim("`git diff --quiet 06e25380 6b9709d1` printed nothing and exited 0."), null, "block 12");
  assert.equal(claim("`git status --porcelain` prints nothing."), null);
  assert.equal(claim("`git status --porcelain` gave no output."), null);
  assert.equal(claim("`npm run lint` exited 0."), null);
  assert.equal(claim("`npm run lint` failed with exit code 2."), null);
  assert.equal(claim("it printed nothing and exited 0."), NEEDS.CLAIM, "no command");
  assert.equal(claim("`resolveJudgeCommand` printed nothing."), NEEDS.CLAIM, "a symbol is not a command");
  assert.equal(claim("`npm run lint` exited."), NEEDS.CLAIM, "no exit code");
});

test("CLAIM shape 5: has, ends with, finished with and answered are output words", () => {
  assert.equal(claim("`band room messages e0e1a60b` ends with `cool. i dont see a question?`."), null, "block 5");
  assert.equal(claim("`git rebase origin/main` finished with no conflicts, and the new commit is `5f2473bc`."), null, "block 34");
  assert.equal(claim("`cat /x/config.json` has `\"block\": true`."), null);
  assert.equal(claim("`curl -s localhost:3000/health` answered `ok`."), null);
  assert.equal(claim("`npm test` has run."), NEEDS.CLAIM, "an output word with nothing quoted after it");
});

test("CLAIM shape 6: line N of /abs/path, or lines N-M of it, path in backticks or not, passes like /abs/path:N", () => {
  assert.equal(claim("The ledger printed it. Line 12 of `/Users/me/review/walkthrough-decisions.md` now holds it."), null, "block 20");
  assert.equal(claim("see line 41 of /Users/me/repo/src/routes/feeds.ts"), null);
  assert.equal(claim("lines 391-407 of `/srv/app/plan.md` say so"), null);
  assert.equal(claim("lines 391–407 of /srv/app/plan.md say so"), null, "en dash");
  assert.equal(claim("line 12 of `walkthrough-decisions.md` holds it"), NEEDS.CLAIM, "a relative path");
  assert.equal(claim("line 12 of src/routes/feeds.ts holds it"), NEEDS.CLAIM, "a relative path, no backticks");
  assert.equal(claim("line 12 of ~/repo/feeds.ts holds it"), NEEDS.CLAIM, "a ~/ path");
  assert.equal(claim("line 12 of the decisions file holds it"), NEEDS.CLAIM, "no path");
  assert.equal(claim("From the same file, lines 467–476."), NEEDS.CLAIM, "lines with no file");
  assert.equal(claim("the route is in /Users/me/repo/src/routes/feeds.ts"), NEEDS.CLAIM, "a bare absolute path with no line");
});

test("CLAIM shape 7: a command's output as a bulleted list passes where the same output as prose or a code block would", () => {
  assert.equal(claim("`git log --oneline 06e25380..HEAD` printed three local commits:\n- `7c9d71a6`: the video slide re-renders.\n- `509c0ee7`: the test restores its stub."), null, "block 21");
  assert.equal(claim("`git log --oneline origin/main..HEAD` in `/x/eng-3081` printed four commits:\n- `5b4b84e0`: the video re-renders;"), null, "block 39");
  assert.equal(claim("`npm test` printed:\n* tests 134\n* pass 134"), null, "a star bullet");
  assert.equal(claim("Command: `band daemon status`\nOutput:\n- daemon running (v0.6.3)"), null, "a bare Output: line then the list");
  assert.equal(claim("printed three local commits:\n- `7c9d71a6`\n- `509c0ee7`"), NEEDS.CLAIM, "a bulleted list with no command");
  assert.equal(claim("- `7c9d71a6`\n- `509c0ee7`"), NEEDS.CLAIM, "a bulleted list alone");
  assert.equal(claim("`git log --oneline` printed three local commits:"), NEEDS.CLAIM, "a command with no output");
  assert.equal(claim("`git log --oneline` printed three local commits:\n\n- `7c9d71a6`"), NEEDS.CLAIM, "the list follows the command's line directly");
  assert.equal(claim("`git log --oneline` printed three local commits.\n- `7c9d71a6`"), NEEDS.CLAIM, "no colon introduces the list");
  assert.equal(claim("Summarised from `git -C /x show c4ebd9d:plan-review.md`, lines 391–407.\n- **Signing up:** in a browser."), NEEDS.CLAIM, "block 18: no output word before the list");
  assert.equal(claim("an exact copy made with `git -C /x show c4ebd9d:plan.md > /tmp/pr.md`:\n- Line 531 says so."), NEEDS.CLAIM, "block 24: no output word before the list");
  assert.equal(claim("`handle()` printed:\n- null"), NEEDS.CLAIM, "a symbol is not a command");
  assert.equal(claim("`npm test` printed:\n- "), NEEDS.CLAIM, "an empty list item is not output");
  assert.equal(claim("I listed the token library's `package.json` in each worktree. Both are 1.6.0:\n- `/x/a/package.json`\n- `/x/b/package.json`"), NEEDS.CLAIM, "block 23: paths only");
});

test("CLAIM: the on-purpose rejections stay rejected", () => {
  assert.equal(claim("the route is in /Users/me/repo/src/routes/feeds.ts"), NEEDS.CLAIM, "a bare absolute path with no line");
  assert.equal(claim("I ran the log command and it showed the three commits."), NEEDS.CLAIM, "a command described in words");
  assert.equal(claim("`git ls-remote --heads origin codex-parity-strategy` printed 0 lines, so nothing is on GitHub yet."), NEEDS.CLAIM, "block 41: printed 0 lines");
  assert.equal(claim("Both are 1.6.0:\n- `/x/a/package.json`\n- `/x/b/package.json`"), NEEDS.CLAIM, "paths only");
});

// Review round 2 of the 0.5.1 shapes: the same-line matchers searched raw text, so an output word
// inside a code span, inside the command, inside a quoted string or in a later sentence counted.
// Each row is an unreceipted statement that has to stay rejected.
const ADVERSARIAL = [
  ["`npm test` checks the `printed` flag in `config.json`.", "output word inside a code span"],
  ["`npm test` expects exit code 0 according to `README.md`.", "an exit code described, not observed"],
  ["`npm test` sets `output:`\n- item", "output word and colon inside a code span, then a list"],
  ["`npm test` sets `output`:\n- item", "output word inside a code span, colon outside, then a list"],
  ["$ echo no output", "bare $ command: its own arguments"],
  ['$ printf "printed nothing"', "bare $ command: a quoted argument"],
  ["$ echo exit code 0", "bare $ command: exit code in its arguments"],
  ["$ npm test printed nothing", "bare $ command: the whole line is the command"],
  ["`echo printed nothing` ran.", "output phrase inside the command span"],
  ["`grep -c exited 0` ran.", "exit phrase inside the command span"],
  ['`npm test` (see "exited 0" in the docs) is slow.', "exit phrase inside a quoted string"],
  ['`npm test` mentions "printed `ok`" somewhere.', "output word and item inside a quoted string"],
  ["`npm test` checks `a -> b` in the config.", "arrow inside a code span"],
  ["`npm test` failed. The docs said `ok`.", "output word in a later sentence"],
  ["`npm test` failed! It printed nothing later.", "nothing-printed in a later sentence"],
  ["`npm test` has a `--watch` flag.", "has with words before the span"],
  ["`npm test` should have printed nothing.", "a modal before the result"],
  ["`npm test` exited 0 according to `README.md`.", "a result attributed to a document"],
  ["`npm test` is configured with exit code 0.", "exit code after a non-observation word"],
  ["`npm test` should produce no output.", "no output after a modal"],
  ["Command: `npm test`\nOutput: unavailable after 3 retries", "a digit inside prose on the Output: line"],
  ["Command: `npm test`\nResult: not captured; see step 2", "a digit inside prose on the Result: line"],
  ["Command: `npm test`\nResult: not captured; see `step 2`", "a code span later in prose on the Result: line"],
  ["`npm test` reads the config:\n- item", "reads is not an output word on the command's line"],
  ["`npm test` mentions output: `x`", "the noun output is not an output word on the command's line"],
  ["Command: `npm test` should return:\nOutput: `ok`", "expected output, quoted, on the next line"],
  ["Command: `npm test` should return:\nResult: 46", "expected output, a number, on the next line"],
  ["Command: `npm test` should return:\nOutput:\n- ok", "expected output as bullets after a bare Output: line"],
  ["`npm test` should print these lines:\n- ok", "expected output as bullets after the command's own colon"],
  ["Command: `npm test` should return:\n→ `ok`", "expected output after an arrow on the next line"],
  ["`npm test` returns, according to `README.md`:\nOutput: `ok`", "attributed output on the next line"],
  ["It should be that `npm test` printed `ok`.", "a modal before the command"],
  ["According to the docs `npm test` printed `ok`.", "an attribution before the command"],
];

test("CLAIM adversarial table: an output word in a span, in the command, in a quote or in a later sentence is not a result", () => {
  for (const [text, why] of ADVERSARIAL) assert.equal(claim(text), NEEDS.CLAIM, why);
});

test("CLAIM adversarial table: one positive per 0.5.1 shape still passes after the masking", () => {
  const positives = [
    ["`shasum -a 256 f` printed the same hash, `682f8e7e`, for both files.", "shape 1"],
    ["Command: `band daemon status`\nOutput: `daemon stuck (pid 39158)`", "shape 2"],
    ['`npx vitest run x.test.tsx` printed "Tests 40 passed (40)".', "shape 3"],
    ["`git diff --quiet a b` printed nothing and exited 0.", "shape 4"],
    ["`band room messages e0e1a60b` ends with `cool. i dont see a question?`.", "shape 5, a sentence end inside the output span"],
    ["see line 41 of /Users/me/repo/src/routes/feeds.ts", "shape 6"],
    ["`git log --oneline a..HEAD` printed three local commits:\n- `7c9d71a6`: the slide re-renders.", "shape 7"],
  ];
  for (const [text, why] of positives) assert.equal(claim(text), null, why);
});

test("CLAIM: signed numbers open an Output: or Result: value, and runs of spaces or tabs separate result words", () => {
  assert.equal(claim("Command: `npm test`\nOutput: -1"), null);
  assert.equal(claim("Command: `npm test`\nResult: +5"), null);
  assert.equal(claim("Command: `npm test`\nOutput: −3"), null, "a Unicode minus");
  assert.equal(claim("`npm test` exited  0"), null, "two spaces");
  assert.equal(claim("`npm test` exited\t0"), null, "a tab");
  assert.equal(claim("`npm test` gave  no  output"), null);
  assert.equal(claim("`band room messages x` ends  with `ok`"), null);
  assert.equal(claim("`npm test` exited  with  `exit code 1`"), null);
  assert.equal(claim("`npm test`: no output."), null, "no output opening the command's sentence");
  assert.equal(claim("`npm test` printed `ok`, so the build will pass."), null, "a modal after the result does not undo it");
  assert.equal(claim("$ git status --porcelain\n→ (nothing)"), null, "a bare $ command's output on the next line");
  assert.equal(claim("$ npm test\nOutput: `ok`"), null, "a bare $ command, then an Output: line");
  assert.equal(claim("The docs were wrong. `npm test` printed `ok`."), null, "a sentence before the command's own sentence is not read");
});

test("hasFileLine: true for /abs/path:N and for line N of /abs/path; false for a relative path", () => {
  assert.equal(hasFileLine({ text: "see /srv/app/x.mjs:12" }), true);
  assert.equal(hasFileLine({ text: "Line 12 of `/srv/app/x.md` holds it" }), true);
  assert.equal(hasFileLine({ text: "line 12 of x.md holds it" }), false);
});

// The three class (a) statements from the same review: labelled with no receipt of their own. These are
// the guard against loosening the rule too far; never weaken them.
test("CLAIM: the three unreceipted statements from the 2026-12-14 blocks review are still rejected", () => {
  const block18 = "From the same file, lines 467–476.\n- Two of the plan's rules can't be met by one person: an appeal goes to someone other than the person who acted, and bulk access to member data needs a second approver.\n- A valid takedown request has to be handled within 48 hours, whatever day it arrives. The plan doesn't establish how many people that takes.\n- The plan gives no staffing or cost figures. There's no income at launch.";
  const block32 = "Nothing was re-checked in this turn: it only cleared a notice. The gate results are those already reported at `fe2238b78593e233b056a666439bcdf7c4aaf295`, with the receipts in `/Users/jowolff/agent-scratch/newdle-web/dataviz-v2-direction-colours-evidence/final-1.6.0/`.";
  const block41 = "pr-notify logged \"a pull request was opened\" during my last command. That is a false positive: no pull request was opened. The `ls-remote` above shows the branch isn't even on GitHub. It fired on the words \"gh pr create\" in a note I was writing to the handoff file. That's the same Claude-side pr-notify false positive Code Author hit earlier, and it's outside this ticket.";
  assert.equal(claim(block18), NEEDS.CLAIM, "block 18: a back-reference to a file named elsewhere");
  assert.equal(claim(block32), NEEDS.CLAIM, "block 32: a hash and a directory");
  assert.equal(claim(block41), NEEDS.CLAIM, "block 41: a quoted log line with no command");
});

test("CITE: a URL passes; test/tested/ran/run with a command in code passes; a bare assertion, or the words without a command, does not", () => {
  assert.equal(cite("the docs say so: https://example.com/docs#x"), null);
  assert.equal(cite("per http://localhost:3000/health"), null);
  assert.equal(cite("tested: `curl -s -o /dev/null -w '%{http_code}' localhost` gave 200"), null);
  assert.equal(cite("I ran `vendor-cli --version`"), null);
  assert.equal(cite("the vendor's docs say the limit is 100"), NEEDS.CITE);
  assert.equal(cite("I tested it and it works"), NEEDS.CITE);
  assert.equal(cite("`vendor-cli --version` is 2.0"), NEEDS.CITE);
});

// ─── the warning ────────────────────────────────────────────────────────────────────────

const st = (line, label, text) => ({ line, label, text });

test("nameOf: line, label, and the first 80 characters on one line", () => {
  assert.equal(nameOf(st(4, "CLAIM", "short  one\nwith\tbreaks")), 'line 4 **CLAIM** "short one with breaks"');
  const long = "x".repeat(100);
  assert.equal(nameOf(st(1, "CITE", long)), `line 1 **CITE** "${"x".repeat(79)}…"`);
});

test("renderWarning: null for nothing; one message naming each line, capped at 5 with +N more; singular and plural", () => {
  assert.equal(renderWarning([]), null);
  const one = renderWarning([{ statement: st(3, "CLAIM", "a"), why: NEEDS.CLAIM }]);
  assert.equal(one, `output-types: 1 labelled statement without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).\n  line 3 **CLAIM** "a": ${NEEDS.CLAIM}`);
  const many = Array.from({ length: 8 }, (_, i) => ({ statement: st(i + 1, "CITE", `s${i + 1}`), why: NEEDS.CITE }));
  const msg = renderWarning(many);
  assert.equal(WARNING_CAP, 5);
  assert.ok(msg.startsWith("output-types: 8 labelled statements without a receipt that holds."));
  assert.equal(msg.split("\n").length, 1 + 5 + 1);
  assert.ok(msg.includes('line 5 **CITE** "s5"'));
  assert.ok(!msg.includes('line 6 **CITE**'));
  assert.ok(msg.endsWith("\n  +3 more"));
});

// ─── config and logs ────────────────────────────────────────────────────────────────────

test("config: ${XDG_CONFIG_HOME:-~/.config}/output-types/config.json; absent, broken or non-object is {}; judge is on only for the boolean true", () => {
  const box = sandbox();
  const env = { ...box.env, XDG_CONFIG_HOME: join(box.root, "config") };
  assert.equal(configPath(env), join(box.root, "config", "output-types", "config.json"));
  assert.equal(configPath({ HOME: box.home }), join(box.home, ".config", "output-types", "config.json"));
  assert.deepEqual(readConfig(env), {});
  assert.equal(judgeEnabled(env), false);
  mkdirSync(join(box.root, "config", "output-types"), { recursive: true });
  const file = configPath(env);
  writeFileSync(file, "{broken");
  assert.deepEqual(readConfig(env), {});
  writeFileSync(file, "[1]");
  assert.deepEqual(readConfig(env), {});
  writeFileSync(file, JSON.stringify({ judge: "true" }));
  assert.equal(judgeEnabled(env), false, "the string is not the boolean");
  writeFileSync(file, JSON.stringify({ judge: true, judgeCommand: "echo x", judgeTimeoutMs: 5 }));
  assert.equal(judgeEnabled(env), true);
  assert.deepEqual(judgeFor(env), { command: "echo x", timeoutMs: 5, source: `judgeCommand in ${file}` });
  assert.deepEqual(judgeFor({ ...env, OUTPUT_TYPES_JUDGE_BIN: "from-env" }), { command: "from-env", timeoutMs: 5, source: "env OUTPUT_TYPES_JUDGE_BIN" });
  writeFileSync(file, JSON.stringify({ judge: true }));
  assert.equal(judgeFor(env), null, "judge on but no command anywhere");
  mkdirSync(join(box.root, "config", "judge"), { recursive: true });
  writeFileSync(join(box.root, "config", "judge", "config.json"), JSON.stringify({ command: "shared", timeoutMs: 7 }));
  assert.deepEqual(judgeFor(env), { command: "shared", timeoutMs: 7, source: join(box.root, "config", "judge", "config.json") });
});

test("logSkipped: one line, iso, hook file, text flattened, under the state dir; never throws when it cannot write", () => {
  const box = sandbox();
  assert.equal(skippedLogPath(box.env), join(box.root, "state", "output-types", "skipped.log"));
  const path = logSkipped("a\n  b", box.env, new Date("2026-11-04T00:00:00Z"));
  assert.equal(path, skippedLogPath(box.env));
  assert.equal(readFileSync(path, "utf8"), "2026-11-04T00:00:00.000Z hooks/output-types-stop.mjs a b\n");
  const blocked = join(box.root, "file-not-dir");
  writeFileSync(blocked, "");
  assert.equal(logSkipped("x", { ...box.env, XDG_STATE_HOME: blocked }), null);
});

// ─── the judge stage ────────────────────────────────────────────────────────────────────

test("judgePrompt carries the label, the statement verbatim, and the JSON shape asked for", () => {
  const p = judgePrompt(st(1, "CITE", "the docs: https://x.y"));
  assert.ok(p.includes("Label: CITE\n"));
  assert.ok(p.includes("<<<\nthe docs: https://x.y\n>>>"));
  assert.ok(p.includes('{"verdict": "pass" | "fail", "reason": "<one sentence>"}'));
});

test("judgeStage: pass is silent, fail and an unreadable verdict are findings, a dispatch error is a skipped.log line naming the source; calls are clamped to the budget and skipped when none is left", async () => {
  const box = sandbox();
  const calls = [];
  const answers = [
    { verdict: "pass", reason: "fine" },
    { verdict: "FAIL", reason: "reaches  past\nthe receipt" },
    { verdict: "maybe", reason: "cannot  tell\nfrom the receipt" },
    { error: "timeout", detail: "no exit within 10 ms", stderr: "slow\nthing" },
    { error: "nonzero", detail: "exit 2", stderr: "" },
    "not an object",
  ];
  const run = async (prompt, opts) => {
    calls.push({ prompt, opts });
    return answers[calls.length - 1];
  };
  const statements = answers.map((_, i) => st(i + 1, "CLAIM", `s${i + 1} /a/b.ts:1`));
  const judge = { command: "fake", timeoutMs: 100_000, source: "the test" };
  const startedAt = Date.now();
  const findings = await judgeStage(statements, judge, { env: box.env, startedAt, budgetMs: 10_000, marginMs: 2_000, run });
  assert.deepEqual(
    findings.map((f) => [f.statement.line, f.why]),
    [
      [2, "the judge says the receipt does not license it: reaches past the receipt"],
      [3, "the judge's answer was neither pass nor fail (unverified): cannot tell from the receipt"],
      [6, "the judge's answer was neither pass nor fail (unverified)"],
    ],
  );
  assert.equal(calls.length, 6);
  assert.ok(calls[0].prompt.includes("<<<\ns1 /a/b.ts:1\n>>>"));
  assert.equal(calls[0].opts.command, "fake");
  assert.equal(calls[0].opts.mode, "json");
  assert.ok(calls[0].opts.timeoutMs <= 8_000 && calls[0].opts.timeoutMs > 7_000, `clamped to budget minus margin, got ${calls[0].opts.timeoutMs}`);
  const log = readFileSync(skippedLogPath(box.env), "utf8").split("\n").filter(Boolean);
  assert.equal(log.length, 2);
  assert.match(log[0], /^\S+ hooks\/output-types-stop\.mjs line 4 \*\*CLAIM\*\* "s4 \/a\/b\.ts:1" judge timeout: no exit within 10 ms stderr="slow thing" \(source=the test\)$/);
  assert.match(log[1], /line 5 .* judge nonzero: exit 2 \(source=the test\)$/);

  // No time left: every statement is skipped with a log line and no call.
  const before = calls.length;
  const none = await judgeStage([st(9, "CITE", "x")], judge, { env: box.env, startedAt: Date.now() - 20_000, budgetMs: 10_000, run });
  assert.deepEqual(none, []);
  assert.equal(calls.length, before);
  assert.match(readFileSync(skippedLogPath(box.env), "utf8").split("\n").at(-2), /line 9 .* judge skipped: no time left in the hook's budget \(source=the test\)$/);

  // A runner that throws is a spawn-failed line, not a crash.
  const thrown = await judgeStage([st(10, "CLAIM", "y")], judge, { env: box.env, budgetMs: 10_000, run: async () => { throw new Error("boom"); } });
  assert.deepEqual(thrown, []);
  assert.match(readFileSync(skippedLogPath(box.env), "utf8").split("\n").at(-2), /line 10 .* judge spawn-failed: boom/);
  assert.ok(existsSync(skippedLogPath(box.env)));
});

test("judgeStage with the real runner: a shell judge that answers fail, one that times out (killed at its configured 400 ms per-call budget, which is below the hook deadline's remainder so the clamp never applies)", async () => {
  const box = sandbox();
  const started = Date.now();
  const findings = await judgeStage([st(1, "CLAIM", "a"), st(2, "CLAIM", "b")], { command: "echo '{\"verdict\":\"fail\",\"reason\":\"nope\"}'", timeoutMs: 5_000, source: "s" }, { env: box.env, budgetMs: 10_000 });
  assert.deepEqual(findings.map((f) => f.statement.line), [1, 2]);
  // The deadline clamp (budgetMs - elapsed - marginMs) depends on wall time, so a clamped call's
  // timeout is not a fixed number. A per-call budget of 400 ms against ~8 s left pins it; the
  // clamp itself is covered with the fake runner above.
  const slow = await judgeStage([st(3, "CLAIM", "c")], { command: "sleep 30", timeoutMs: 400, source: "s" }, { env: box.env, budgetMs: 10_000 });
  assert.deepEqual(slow, []);
  assert.ok(Date.now() - started < 3_000, "the sleeping judge was killed at its 400 ms budget");
  assert.match(readFileSync(skippedLogPath(box.env), "utf8"), /line 3 .* judge timeout: no exit within 400 ms/);
});

// ─── block mode ─────────────────────────────────────────────────────────────────────────

test("blockEnabled: on only for the boolean `\"block\": true`, and OUTPUT_TYPES_BLOCK=off (any case) turns it off; absent, broken, a string or false is off", () => {
  const box = sandbox();
  const env = { ...box.env, XDG_CONFIG_HOME: join(box.root, "config") };
  assert.equal(BLOCK_ENV, "OUTPUT_TYPES_BLOCK");
  assert.equal(blockEnabled(env), false, "no config file");
  mkdirSync(join(box.root, "config", "output-types"), { recursive: true });
  const file = configPath(env);
  for (const bad of ["{broken", JSON.stringify({ block: "true" }), JSON.stringify({ block: 1 }), JSON.stringify({ block: false }), JSON.stringify([true])]) {
    writeFileSync(file, bad);
    assert.equal(blockEnabled(env), false, bad);
  }
  writeFileSync(file, JSON.stringify({ block: true }));
  assert.equal(blockEnabled(env), true);
  for (const off of ["off", "OFF", "Off"]) assert.equal(blockEnabled({ ...env, OUTPUT_TYPES_BLOCK: off }), false, off);
  assert.equal(blockEnabled({ ...env, OUTPUT_TYPES_BLOCK: "on" }), true, "any other value leaves the config in charge");
});

const unreceipted = (n) => Array.from({ length: n }, (_, i) => ({ statement: { line: i + 1, label: "CLAIM", text: `fact ${i + 1}.` }, why: NEEDS.CLAIM }));

test("renderBlock: every finding line (first 5, then +N more), the fix, the absolute config path and both off switches in backticks; the zero-label variant names the count and the reply length; never jam_send", () => {
  const box = sandbox();
  const env = { ...box.env, XDG_CONFIG_HOME: join(box.root, "config") };
  const one = renderBlock({ findings: unreceipted(1), env });
  assert.equal(
    one,
    [
      "output-types blocked this reply once: it breaks the labelling contract.",
      `  line 1 **CLAIM** "fact 1.": ${NEEDS.CLAIM}`,
      "Fix it now: give each statement named above its receipt (CLAIM: an absolute file:line, or the command and what it printed; CITE: the URL you fetched, or the test you ran with its command), or remove the label, because unlabeled means unreceipted. Then finish the reply again.",
      `This turn is not blocked a second time. The person can turn blocking off with \`"block": false\` in ${configPath(env)}, or for one session with \`OUTPUT_TYPES_BLOCK=off\`; the warnings stay on.`,
    ].join("\n"),
  );
  assert.ok(configPath(env).startsWith("/"));
  const seven = renderBlock({ findings: unreceipted(7), env });
  for (let i = 1; i <= 5; i++) assert.ok(seven.includes(`  line ${i} **CLAIM** "fact ${i}."`), String(i));
  assert.ok(!seven.includes("fact 6."));
  assert.ok(seven.includes("\n  +2 more\n"));
  const zero = renderBlock({ zero: { count: 5, boundaryFound: true, chars: 1240 }, env });
  assert.ok(zero.includes("\n  5 tool calls this turn, 0 labelled statements in a 1,240-character reply.\n"), zero);
  assert.ok(zero.includes("Fix it now: label what you checked, each with its receipt (CLAIM:"), zero);
  assert.ok(zero.includes("or say in one line that nothing was checked. Then finish the reply again."));
  assert.ok(renderBlock({ zero: { count: 3, boundaryFound: false, chars: 700 }, env }).includes("  at least 3 tool calls this turn"));
  for (const t of [one, seven, zero]) {
    assert.ok(t.includes('`"block": false`') && t.includes("`OUTPUT_TYPES_BLOCK=off`") && t.includes(configPath(env)), t);
    assert.ok(!t.includes("jam_send"));
  }
});

test("renderBlockNotice: one line for the person, naming the count and the config path", () => {
  const box = sandbox();
  const env = { ...box.env, XDG_CONFIG_HOME: join(box.root, "config") };
  assert.equal(renderBlockNotice({ findings: unreceipted(2), env }), `output-types: bounced this reply once (2 labelled statements without a receipt); the agent was asked to fix it. Off: "block": false in ${configPath(env)}.`);
  assert.equal(renderBlockNotice({ findings: unreceipted(1), env }), `output-types: bounced this reply once (1 labelled statement without a receipt); the agent was asked to fix it. Off: "block": false in ${configPath(env)}.`);
  assert.equal(renderBlockNotice({ zero: { count: 4, chars: 900 }, env }), `output-types: bounced this reply once (0 labels after 4 tool calls); the agent was asked to fix it. Off: "block": false in ${configPath(env)}.`);
});

test("renderReplyDeny: says it was refused before posting, names every finding, tells the agent to call jam_reply_to_message again with the same message_id, and names both off switches; never jam_send", () => {
  const box = sandbox();
  const env = { ...box.env, XDG_CONFIG_HOME: join(box.root, "config") };
  const cite = [{ statement: { line: 2, label: "CITE", text: "the vendor caps it at 100." }, why: NEEDS.CITE }];
  const t = renderReplyDeny({ findings: cite, env });
  assert.equal(
    t,
    [
      "output-types refused this Band reply before it was posted: it breaks the labelling contract.",
      `  line 2 **CITE** "the vendor caps it at 100.": ${NEEDS.CITE}`,
      "Rewrite the reply text: give each statement named above its receipt, or remove the label (unlabeled means unreceipted); for a reply with no labels after tool work, label what you checked or say in one line that nothing was checked. Then call jam_reply_to_message again with the same message_id. The next reply this turn is not refused.",
      `The person can turn this off with \`"block": false\` in ${configPath(env)}, or for one session with \`OUTPUT_TYPES_BLOCK=off\`.`,
    ].join("\n"),
  );
  const zero = renderReplyDeny({ zero: { count: 3, boundaryFound: true, chars: 700 }, env });
  assert.ok(zero.includes("\n  3 tool calls this turn, 0 labelled statements in a 700-character reply.\n"), zero);
  assert.ok(renderReplyDeny({ findings: unreceipted(6), env }).includes("\n  +1 more\n"));
  for (const x of [t, zero]) assert.ok(!x.includes("jam_send"));
});

test("nameOf: without a source it is byte-identical to 0.3.3; a source (argument or the statement's own) is put first", () => {
  const s = { line: 3, label: "CLAIM", text: "the handler\n returns early." };
  assert.equal(nameOf(s), 'line 3 **CLAIM** "the handler returns early."');
  assert.equal(nameOf(s, null), 'line 3 **CLAIM** "the handler returns early."');
  assert.equal(nameOf(s, "jam_reply_to_message #1"), 'jam_reply_to_message #1 line 3 **CLAIM** "the handler returns early."');
  assert.equal(nameOf({ ...s, source: "jam_reply_to_message #2" }), 'jam_reply_to_message #2 line 3 **CLAIM** "the handler returns early."');
  assert.equal(renderWarning([{ statement: { ...s, source: "jam_reply_to_message #1" }, why: NEEDS.CLAIM }]).split("\n")[1], `  jam_reply_to_message #1 line 3 **CLAIM** "the handler returns early.": ${NEEDS.CLAIM}`);
});
