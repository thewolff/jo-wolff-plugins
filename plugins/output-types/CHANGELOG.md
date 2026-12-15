# Changelog

All notable changes to output-types are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.5.1] - 2026-12-15

### Changed

- The mechanical receipt check accepts seven more `**CLAIM**` receipt shapes, all seen in replies the block-mode hook rejected on 2026-12-14 that named a real command or file and its real output:
  - an output word later in the command's sentence with words before the quoted output ("printed the same hash, `682f...`");
  - a next line whose `Output:` or `Result:` value opens with a code span, a double-quoted string or a number, signed or not (a digit or a quote later in prose does not count);
  - output in double quotes, straight or curly, in place of a code span;
  - "printed nothing", "prints nothing" or "exited N" in the command's sentence, and "no output" or "exit code N" opening that sentence or right after an observation word ("gave no output", "failed with exit code 2");
  - "ends with", "finished with" and "answered" as output words after a command, and "has" with the quoted output right after it (the command reading used for the session record is unchanged);
  - "line N of /abs/path" and "lines N-M of /abs/path", the path optionally in backticks, as the same receipt as `/abs/path:N`;
  - a command's output as a `-` or `*` bulleted list on the next line, after an output word and a closing colon on the command's line, or after a bare `Output:` or `Result:` line.
- These shapes read the command's line with code spans and quoted strings masked, cut at its first sentence end: an output word inside quoted text, inside the command, or in a later sentence does not count, and neither does one after a modal or an expectation ("should have printed nothing", "expects exit code 0") or in a sentence with "according to". A bare `$ cmd` line is the command to its end, so its own arguments ("`$ echo no output`") are never read as its result.
- Still rejected on purpose, with tests: a bare absolute path with no line; a relative or `~/` path, or "lines N-M" with no file; a command described in words with no command in code; "printed 0 lines"; a list of paths only; a list after a command with no output word ("Summarised from `` `git show ...` ``:").

## [0.5.0] - 2026-12-14

### Changed

- Codex support: the Stop check reads tool calls from a Codex-only tool log, recorded by `hooks/codex-tool-log.mjs`. The README's Codex section lists what is proved on Codex and the gaps Jo accepted.

## 0.4.0 - 2026-12-14

### Added

- Block mode, off by default. `"block": true` (the boolean) in `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` turns it on; `OUTPUT_TYPES_BLOCK=off` (any case) turns it off for one session and leaves every warning on. With it on, a Stop whose final reply has a `**CLAIM**` or `**CITE**` without a receipt shape, or has no label and is long enough on its own to trip the zero-label rule (whatever labels the posted Band replies carry), gets `{ decision: "block", reason, systemMessage }`. The reason names each finding (the first 5, then `+N more`), says how to fix it, and gives both off switches; the person gets one line saying the reply was bounced. At most one block per turn: never when `stop_hook_active` is true, never when the turn has no stable key, and never twice for one key. The key is the payload's `prompt_id`, else `session_id` plus the `uuid` of the turn's opening entry in the transcript; it is never derived from the reply text. A blocking Stop skips the judge, and judge verdicts never block. SubagentStop is never blocked.
- `hooks/output-types-band-reply-gate.mjs`, registered for `PreToolUse` with matcher `mcp__jam__jam_reply_to_message` (timeout 5). In block mode it checks a Band room reply's `text` before it is posted: the receipt check, and the zero-label rule on that one reply (it needs the transcript for the tool count). A failing reply is denied, at most once per turn, with a reason telling the agent to rewrite it and call `jam_reply_to_message` again with the same `message_id`. Outside block mode it prints nothing.
- `lib/block.mjs`: the turn key and the once-per-turn claim. A claim is a file at `${XDG_STATE_HOME:-~/.local/state}/output-types/claims/<session>/<stop|reply>-<sha256 of the turn key, 32 hex>.json`, made with an exclusive create (`openSync(path, "wx")`), so two hooks running at once cannot both block or deny one turn; `EEXIST` means the turn was already used. A claim or a blocks.log line that cannot be written fails open (no block or deny is given without its record, and the turn stays used): an errors.log line and a `systemMessage` starting `output-types Stop failed open:` or `output-types PreToolUse failed open:`. Each block or deny adds one line to `blocks.log` beside it. Both age out under the existing 30-day prune.
- At Stop, in every mode, the text of each `mcp__jam__jam_reply_to_message` call posted in the current turn is checked with the final reply (not calls from earlier turns, in sidechain entries, or with an error result). A finding there is named `jam_reply_to_message #N line L …`. Posted text was already sent, so it only ever warns, in block mode too. A turn with no Band call gives byte-identical output to 0.3.3.
- `test/fixtures/cc-band-reply.jsonl`, a real Band turn with every value that could say anything replaced, made by hand with `test/fixtures/redact-band-turn.sh`, which refuses to write when a source string survives; and `test/fixtures/cc-band-pretooluse-payload.json`, a PreToolUse payload derived (not captured) from that turn and delegation's captured MCP payload. `test/fixtures/BAND-FIXTURES.md` records where each field came from.

### Changed

- `mcp__jam__jam_reply_to_message` and `mcp__jam__jam_no_reply` join the tools the zero-label rule does not count, beside `SendMessage` and `SubagentHandback`.
- `nameOf(statement, source)` puts a source first when there is one; without one it is unchanged.

### Not in this release

- `jam_send` is not supported: no transcript on hand has a call, so its input shape is unknown.
- Not checked live: whether a session Band runs loads plugin hooks, whether its PreToolUse payload carries `prompt_id`, and whether the model calls `jam_reply_to_message` again after a deny. `evals/manifest.json` lists this as a manual check.

## 0.3.3 - 2026-11-23

Release order: update the judge side first (`jev-judge/shape.ts`, `jev.ts`, `jev-judge-all.ts` and its test, outside this repository) and run its test against this build (`OT_RECORD_INTRO equals receipts.mjs RECORD_INTRO` must pass), then install this plugin. A 0.3.3 hook talking to the old `shape.ts` turns every prompt that carries a session record into an unknown shape (exit 2, one skipped.log line). The new `shape.ts` with the 0.3.2 hook is fine: a prompt without a record is unchanged.

### Added

- Zero-label warning on Stop: a reply of 600 or more characters (trimmed) with no labelled statement at all, after 3 or more tool calls in the current turn, gets one `systemMessage`: `output-types: N tool calls this turn, 0 labelled statements. Label what you checked, or say nothing was checked.` ("at least N" when the turn's start is not in the transcript window). The turn starts at the last user entry that is not `isMeta` and is not only tool results. Dispatch and bookkeeping tools (`Agent`, `Task`, `SendMessage`, `TaskStop`, `ToolSearch`, `Skill`, `TodoWrite`, `SubagentHandback`) are not counted. `OUTPUT_TYPES_ZERO_LABEL=off` turns this rule off alone; config keys `zeroLabelMinChars`, `zeroLabelMinToolCalls` and `zeroLabelIgnoreTools` in `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` tune it. No transcript (OMP, or a missing file) means no warning.
- Session record for the judge: a receipted statement that names a command or a URL gets the newest matching completed Bash or WebFetch call from the transcript window, rendered in the receipts audit's case-receipt format (`[shell command \u2014 <status>]` with `status:` and `exit code:` lines, `unknown` when no code was captured; `[fetched <url> \u2014 …]` with `requested:` and `final:` lines), bounded (shell output 40 head and 20 tail lines, 1200 characters a line, 4000 a block; fetched text 6000; at most 4 calls and 24,000 characters). It goes into the judge prompt as a `<<<RECORD … RECORD <length>>>>` block, the length in the closer. Without a record the prompt is byte-identical to 0.3.2. URLs match on scheme and host case and a dropped fragment only; a redirect's final URL matches too. A closing `)` stays part of a URL a statement names when it balances an `(` in the URL (`https://example.org/Function_(mathematics)`); one that closes prose parentheses around the URL is dropped. A Bash exit code comes only from structured metadata or from the start of an error result (`Exit code N`, as Claude Code writes it, captured in `test/fixtures/cc-bash-exit.jsonl`); an `Exit code N` line in a successful call's output is output, and the record says `exit code: unknown`. A redirect target comes only from WebFetch's `REDIRECT DETECTED` result with a 3xx status, so a page that quotes such a line keeps its requested URL. A fetch that returned HTTP 400 or above is recorded as `status: error` (WebFetch reports a 404 with `is_error` false). WebFetch parsing is tested against results captured from Claude Code 2.1.318 (`test/fixtures/cc-webfetch.jsonl`: a page that loads, a cross-host redirect, a 404, a host that does not resolve).
- `hooks/output-types-subagent-stop.mjs`, registered for `SubagentStop` (timeout 60, no matcher): the receipts check, the judge with session records, and the zero-label rule on the report a subagent delivered. It reads the `SubagentHandback` message from `agent_transcript_path` (with that tool, `last_assistant_message` holds only the closing text), else `last_assistant_message`, else the agent transcript's last assistant text. The zero-label rule has no character floor here, keeps the tool-call floor, and skips Claude Code's internal agents (empty `agent_type`). Its warning: `output-types: the <agent_type> subagent ran N tool calls, 0 labelled statements in its report. Treat its findings as unverified until checked.`
- `lib/transcript.mjs`: the one bounded transcript reader all of the above share, tested against transcripts captured from a real Claude Code run (`test/fixtures/capture-transcripts.sh`, run by hand; `CAPTURE_ONLY=webfetch` runs only the WebFetch capture and exits 3 naming any result kind it did not capture).

### Changed

- On Stop, when the payload has no `last_assistant_message`, the reply checked is the last assistant text with sidechain entries dropped, so a trailing subagent entry is never read as the parent's reply. The exported `extractText` follows the same rule.
- Every transcript read is bounded to the last 16 MiB. `extractText` keeps its name and export but no longer loads the whole file, so a transcript past Node's string limit (about 512 MiB) no longer reads as empty.
- `logSkipped(text, env, now, hook)` takes the hook file to stamp, and `judgeStage` passes `opts.hook` through, so skipped.log lines from the subagent path name `hooks/output-types-subagent-stop.mjs`.
- With the judge on, a statement that names a command or a URL, matches no completed Bash or WebFetch call in the window (or has no readable transcript to match against), and has no absolute `file:line` is not sent to the judge: one skipped.log line says no tool call matched, or that no transcript was readable. In 0.3.2 any judge received such a statement on its text alone; a judge that is not Jev now sees fewer statements. A statement whose newest matching call has no captured result is not judged either (`evidence unavailable: newest matching <tool> call has no captured result`), and an older run is never put in its place. The same rule covers a statement where only some of its commands or URLs matched: without an absolute `file:line` it is not judged on the partial record, and one skipped.log line names each command or URL that matched nothing (`the session record is incomplete: ...`).
- A statement is also not judged on part of its record when a cap left a matched call out: past the record's 4 calls, or past its 24,000 characters. Without an absolute `file:line` it is skipped, and the skipped.log line names each call left out and the cap (`the session record is incomplete: the record holds at most 4 tool calls and left out ...`). With one it is judged, and the record's last lines say how many calls each cap left out.
- When a skipped.log line cannot be written (the state directory is unwritable), whether it records a statement not sent to the judge, a judge dispatch error, or the judge being on with no command resolved, the hook still allows the turn and says so: one errors.log line, when that can be written, and a `systemMessage` beginning `output-types Stop failed open: skipped.log could not be written` (`SubagentStop` on the subagent path) that carries each skip reason itself.
- An inline code span that quotes output is no longer read as a command. A span is output when an output word or an arrow comes right before it (`→`, `->`, `=>`, printed, prints, returned, returns, gave, gives, shows, showed, output, outputs, says, said, reads, listed, lists, reported, reports, exited with, exits with), or when it follows an output span joined only by a comma, "and", "or", "plus" or "with" and has no output word of its own after it. A span that is not one of these but whose text is in a matched call's command or captured output is evidence in the record, not a missing command. A `$ ` command is always a command. So `` `npm test` printed `tests 134`, `pass 134` `` and `` `npm test` → `3 tests passed` `` are judged with their record, and `` `git rev-parse HEAD` printed `81e2a0c`, `git status --short` printed `0` `` still names two commands.
- The receipt check accepts a command with an output word and the output quoted in code after it on the same line (`` `npm test` printed `tests 134` ``) as a command and its result. An output word with unquoted output (`` ran `node --test`: it printed 46 pass ``) still needs an arrow.
- A one-word command counts as a receipt when it is explicit: `` `$ pwd` ``, a bare `$ make` line, or the first line of a shell-tagged fence. It matches a Bash call only as a whole word. A bare inline `` `pwd` `` is still not treated as a command.

### Removed

These behaviours of the newdle plugin's old `output-types-guard.mjs` subagent guard are not carried over by the new `SubagentStop` hook:

- Feedback to the subagent through `hookSpecificOutput.additionalContext` asking it to repost its report: the new hook warns the person only, and never keeps a subagent running.
- Its loop brakes (content dedupe, at most 2 nudges per run, state in a temp directory): only needed when the hook makes the subagent continue.
- Its agent allowlist and exempt list: every agent type is checked; the zero-label rule skips only an empty `agent_type`, and its tool-call floor stands in for the exempt list.
- Its exemptions for action-only reports, proposal-only plans and completion phrases: with the tool-call floor these rarely apply; a subagent report of 3 or more tool calls with no labels now warns.
- Its scope gate (`newdle-hooks.json`) and level gate: the hook runs wherever the plugin is installed.
- Its `OUTPUT_TYPES_GUARD=off` switch: use `OUTPUT_TYPES_CHECK=off` (everything) or `OUTPUT_TYPES_ZERO_LABEL=off` (the zero-label rule).

The old guard's entry in `~/.claude/settings.json` is removed separately, after this release is installed and one `SubagentStop` warning from it has been seen.

## 0.3.2 - 2026-11-04

### Changed

- `scripts/prune.mjs` is plugin-kit 0.4.1's template, re-copied: after the age pass it rotates every log under the state directory past 256 KiB (errors.log included) to `<name>.1`, replacing the previous `.1` and counting its bytes as freed, so an appended log is bounded; `--dry-run` prints `would rotate …` per log. The `pruned:` line and the `state` declaration are unchanged.
- The re-copied prune skips symlinks (a linked `x.log` is never rotated over its `.1`) and a dry run no longer counts an expired `.1` twice: its totals are the real run's (plugin-kit 0.4.1's fix).

## [0.3.1] - 2026-11-04

### Fixed

- `lib/hook-runner.mjs` is plugin-kit 0.3.1's, byte for byte (was 0.3.0's): the runner waits for
  stdout to drain before it exits, bounded by the hook's deadline (4 s, or 55 s with the judge on),
  so a Stop warning larger than one 64 KiB pipe buffer is no longer cut short; a host that never
  reads gets exit 0 at the deadline and one `stdout not drained` line in errors.log. What the Stop
  check says is unchanged.
- `test/receipts.test.mjs`'s real-runner judge case gives the sleeping judge a 400 ms per-call
  budget, so the logged timeout is the configured number, not one that drifts with elapsed time.

## [0.3.0] - 2026-11-04

### Added

- `hooks/output-types-stop.mjs`, a Stop hook: reads the finished message (`last_assistant_message`
  in the payload, else the last assistant text in the transcript) and names, in one
  `systemMessage`, every `**CLAIM**` without an absolute `file:line` or a command with its result
  (a fence holding the command and its output, or a command, `$ cmd` or code with a space in it,
  with `→ output` on its line or the next; inline code next to a word like "returns" is not one)
  and every `**CITE**` without a URL or a test run with its command; the first five by line,
  then `+N more`. Never `decision: block`. Markdown-bold labels that start a line (after any
  list or quote marker) or are followed by a colon or the line's end count; so does a bold label
  inside a sentence, checked against that sentence and the next line, unless it is only
  mentioned (joined to another label by and/or/comma/slash, quoted or in code, or followed by a
  word like label, means, is or needs). Nothing inside a fenced code block, at any indentation,
  counts. A blank line inside a fence does not end a statement. `OUTPUT_TYPES_CHECK=off` turns
  it off.
- A judge stage, off by default: with `"judge": true` in
  `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` and a judge command resolved
  (`OUTPUT_TYPES_JUDGE_BIN` → `judgeCommand` in that file → `~/.config/judge/config.json` →
  i-have-audhd's profile), one call per statement that passed the mechanical stage asks whether
  the receipt licenses the sentence; `fail` and unreadable verdicts join the warning; a dispatch
  error is one line in `${XDG_STATE_HOME:-~/.local/state}/output-types/skipped.log` naming the
  source, and the check continues; so is a judge that is on with no command resolved, naming the
  malformed shared file or where it looked. Calls are clamped to the hook's 55 s budget (`timeout: 60` in
  `hooks.json`), counted from the runner's start (`HOOK_RUNNER_STARTED_AT_MS`), so stdin that
  arrives late shortens the judge's time, not the warning's; a judge still running when the
  runner's deadline fires is killed with its process group as the hook exits.
- `lib/receipts.mjs` (labels, statements, receipt shapes, the warning, the config, the judge
  stage), `lib/judge.mjs` and `lib/hook-runner.mjs` (plugin-kit 0.3.0's, vendored byte for byte).
- Tests: `test/receipts.test.mjs`, `test/stop-hook.test.mjs` (the hook as a spawned process:
  fixtures, fault inputs, the runner's deadline, the judge with fake commands, config off by
  default), the Stop step in `test/e2e.test.mjs`, and the vendored-copy check in
  `test/manifest.test.mjs`.
- `evals/manifest.json` declares the Stop hook's two outcomes, proved by
  `evals/stop-unreceipted-warns.scenario.json` (`systemMessage`) and its sibling
  `evals/stop-check-off.scenario.json` (`silent` under `OUTPUT_TYPES_CHECK=off`), so the gate's
  `evals` row covers the new hook.
- `README.md` in the plugin: what it is, a pointer to the full documentation (then in the
  root README's output-types section; since moved into this README), and a
  `## Changes in 0.3.0` entry, so ledger's `gate check` `docs` row finds the release written
  down in the plugin.

### Changed

- The root README's output-types section (now this README): "it delivers, it does not enforce"
  is now "it delivers, and it warns", with the new "The Stop check" section.

## [0.2.2]

### Changed

- The plugin meets ledger 0.3.5's five-row gate. `evals/manifest.json` declares what the
  session-start hook can return (the core as a `systemMessage`, or silence under
  `OUTPUT_TYPES_INJECT=off`), one `evals/<x>.scenario.json` proves each, and the core scenario
  carries a `session` and a `judge` rubric the nightly canary runs under `claude -p` and grades
  with `claude plugin eval`. `e2e/live-run.sh` hands off to plugin-kit's scenario runner.
  `.claude-plugin/plugin.json` declares the one state path (`$XDG_STATE_HOME/output-types`, 30
  days) and `scripts/prune.mjs` prunes it. The skill has a "When this can't run" section.

## [0.2.1]

### Fixed

- A hook fault (contract file missing, unreadable or without its markers, or the hook's own
  module failing to load or loading broken) now appends one line naming the hook file and the
  reason to `${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log`, and the one-line
  warning reaches you as well as the model and says where the reason went.
  `OUTPUT_TYPES_INJECT=off` is read first, so it silences the hook even when the install is
  broken. The hook no longer waits on a stdin pipe its caller leaves open: it reads for at most
  one second, then injects.

## [0.2.0]

### Changed

- Only receipted facts are labeled, as CLAIM or CITE. The GUESS, PMDW, ACTION and QUESTION
  labels, the `<!-- output-types … -->` envelope and the numbered degradation tiers are gone;
  unreceipted statements, actions, questions and degraded coverage are plain prose. The whole
  contract now lives in `skills/output-types/reference.md`, which the skill points at and the
  hook injects from.
