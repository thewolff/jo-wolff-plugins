# output-types

A plugin that makes an agent label the receipted facts it returns — CLAIM for what it checked this
session, CITE for what an outside source says — and attach the receipt that earns the label.
Everything else stays plain prose, and unlabeled means not backed by a receipt, so a reader can
tell what was checked from what was assumed.

The problem it addresses: an agent's report is one stream of confident prose. A fact read out of a
file, a fact half-remembered from training, and a number nobody re-derived all read the same.
Labeling only the receipted ones separates them: the reader trusts a label and weighs the rest
themselves.

Every release is in [CHANGELOG.md](CHANGELOG.md).

## Install

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install output-types@jo-wolff-plugins
```

### Install on OMP

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install output-types@jo-wolff-plugins
```

Inside a running OMP session, use `/marketplace add thewolff/jo-wolff-plugins` and then
`/marketplace install output-types@jo-wolff-plugins`. `/plugin install` inside OMP installs
nothing: it prints the installed-plugin list and returns.

**On OMP only the skill loads.** Tested on OMP 18.4.4: OMP does not run a plugin's
`hooks/hooks.json`, so the session-start hook never fires, the core is never injected, and the
Stop check never runs. The skill is listed and loads on demand, so the contract is in force only
once the model has read it. Name the skill in your instructions if you want it from the first
turn.

## What you get

- **Two labels**, each with the receipt that earns it, and the rule that a receipt rather than
  confidence sets the label.
- **Seven rules** that catch the most: third-party semantics are never vocabulary; a receipt
  licenses only what it literally shows; a figure reused in a new context is a new claim.
- **What unlabeled prose still owes**: actions state their command, result and undo; a decision
  for the reader goes last and restates its subject; a report that could not meet the contract
  says so at the top.
- The rules for **handing a command to a person to run**.
- A **session-start hook** that emits the operative core before the first tool call, reading it out
  of the contract file so there is only ever one copy of that text. Claude Code only; see *Install
  on OMP*.
- A **Stop check** that reads the finished message and warns, in one line to you, about every
  `**CLAIM**` or `**CITE**` that carries no receipt shape; optionally, a judge model asks whether
  each receipt licenses its sentence. Warns by default; off switch and the judge's switch below.
- A **zero-label warning** on Stop: a long reply after several tool calls that labels nothing at
  all gets one line saying so.
- A **session record** for the judge: a receipt that names a command or a URL is judged against
  that call's captured result from the transcript, not against the sentence alone.
- A **subagent check** on SubagentStop: the same checks run on the report a subagent delivered,
  and a subagent that worked with tools and labelled nothing is named.
- **Band room replies are checked too**: at Stop, the text of each Band reply posted this turn
  (`mcp__jam__jam_reply_to_message`) is checked with the final reply and warned about.
- An opt-in **block mode**: the Stop check blocks a failing final reply once per turn, and a
  PreToolUse gate refuses a failing Band reply once per turn before it is posted. Off unless you
  turn it on; see *Block mode* below.

## The Stop check

Every time the agent finishes a message, the hook reads it back (the payload's
`last_assistant_message`, else the last assistant text in the transcript Claude Code names in the
payload) and looks at each labelled statement. A label is `**CLAIM**` or `**CITE**` in markdown
bold that starts a line (after any list or `>` quote marker), or that is followed by a colon or
the end of its line; prose that mentions CLAIM casually is not a label, and nothing inside a
fenced code block is, at any indentation, so a quoted example never warns about itself. A bold
label inside a sentence ("The hook never blocks (**CLAIM**), …") is checked against that sentence
and the line after it, unless it is only mentioned: joined to another label by and, or, a comma
or a slash ("**CLAIM** and **CITE** are the two labels"), quoted or in code, or followed by a word
about it such as label, means, is or needs. For a label that starts a line or takes a colon, the
statement is the text after the label up to the next such label, a heading, a rule, a bold-only
line, or a blank line, except that a fence after a blank line (a command and its output, the
usual receipt) belongs to the statement, blank lines inside the fence included.

**The mechanical stage** is deterministic and runs every turn. A `**CLAIM**` needs an absolute
`/`-rooted `file:line` (or `file:line-line`, or "line N of /abs/path" / "lines N-M of /abs/path",
the path optionally in backticks; a relative or `~/` path is not one, and a bare path with no line
is not one), or a command and what it gave: a fence holding the command and what it printed (or a
fenced command plus a result phrase such as `exit 0`), or a command with `→ output` after it on
the same line or opening the next, where the command is a bare `$ cmd` at the line start or inline
code that opens with `$ ` or has a space in it (`` `npm test` → exit 0, 12 passing ``). After the
command, these also count: an output word later in its sentence (printed, returned, shows, ends
with, finished with, answered, …) with the output quoted in code or in double quotes after it,
words allowed between ("printed the same hash, `682f...`"), or "has" with the quoted output right
after it; "printed nothing" or "exited N" in its sentence, or "no output" or "exit code N" right
after an observation word ("gave no output", "failed with exit code 2"); a next line whose
`Output:` or `Result:` value opens with quoted output or a number, signed or not ("Output: 46",
"Result: -1", not "Output: failed after 3 tries"); or a `-` or `*` bulleted list on the next line,
after an output word and a closing colon on the command's line or after a bare `Output:` or
`Result:` line. The command's line is read with code spans and quoted strings masked and is cut
at its first sentence end, so an output word inside quoted text, inside the command itself or in
a later sentence does not count; nor does one after a modal or an expectation ("should have
printed nothing") or in a sentence with "according to". A bare `$ cmd` line is the command to its
end: its arguments are never read as a result. A command described in words, "printed 0 lines",
and a list of paths only are not receipts. A symbol in code is not a command:
"`` `resolveJudgeCommand` returns null ``" and "`` `handle()` -> null ``" warn. A `**CITE**` needs
an `http(s)://` URL, or the words test/tested/ran/run with a command in code. A statement with
neither is named by line in one `systemMessage`, shown to you:

```
output-types: 2 labelled statements without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).
  line 3 **CLAIM** "the handler returns early.": needs an absolute file:line, or the command and its result
  line 5 **CITE** "the vendor caps it at 100.": needs the URL fetched, or the test run with its command
```

The first five are named, the rest counted (`+N more`). The shape is checked, not the content: a
path that does not exist still passes here. By default the check never blocks: a
`decision: "block"` on Stop re-prompts the model and contends with other Stop hooks, and the
contract is yours to weigh. If you want the agent made to fix its reply instead, turn on block
mode (below): that is your choice to pay the extra turn. Nothing labelled, no transcript, or `OUTPUT_TYPES_CHECK=off` → no output at all. The mechanical
path answers inside 4 s; past that the runner fails open with one line in `errors.log`.

**The judge stage** is off by default: a model call per statement adds seconds to every Stop.
Turn it on by writing `{ "judge": true }` to `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json`,
and configure the judge command once, for this and every other plugin that judges, with
`node "<plugin dir>/lib/judge.mjs" setup` (it asks for the command, makes one test call, and
writes `~/.config/judge/config.json`). The command is resolved in this order, and a skipped.log
line names which source supplied it: `OUTPUT_TYPES_JUDGE_BIN` in the environment → `judgeCommand`
(and `judgeTimeoutMs`) in the output-types config file → the shared judge file → i-have-audhd's
`enforcement.judgeCommand` in `~/.claude/i-have-audhd.json`, read-only. A shared judge file that
is not valid JSON stops the search there (the i-have-audhd profile is not used in its place);
`node lib/judge.mjs which` names the file and the parse error. With the judge on, each
statement that passed the mechanical stage is put to it once: does the receipt license what the
sentence says. A `fail`, or an answer that is neither pass nor fail (marked unverified), joins
the same warning with the judge's reason when it gave one; a judge that times out, exits
non-zero, prints no JSON, or cannot start is one line in
`${XDG_STATE_HOME:-~/.local/state}/output-types/skipped.log` and the check goes on with the
mechanical result; so is a judge that is on with no command resolved, naming the malformed
shared file or the places it looked. Every call is clamped to what is left of the hook's 55 s budget (the Stop
entry in `hooks.json` has `timeout: 60`), counted from when the hook process started, before
it read its input, so a hanging judge is killed by its own timer, never by the host. Should the
hook's own deadline fire first anyway, the judge's process group is killed as the hook exits.

**The session record.** With the judge on, a statement whose receipt names a command (`$ cmd`, or
a command in inline code) or a URL is matched against the transcript's last 16 MiB: the newest
completed `Bash` call whose command contains it, or the newest `WebFetch` whose requested or final
URL is it (scheme and host compared without case, fragment dropped; for a cross-host redirect,
which WebFetch reports without following, the final URL is the redirect target it names). The judge gets that call's
result in a `<<<RECORD … RECORD <length>>>>` block, bounded (shell output 40 head and 20 tail lines,
fetched text 6000 characters, at most 4 calls and 24,000 characters) and labelled with its exit
code or `unknown`. A statement naming a command or a URL that matched no call (or with no
readable transcript, as on OMP) and carrying no `file:line` is not judged; one skipped.log line
says so. A judge that is not Jev saw such statements in 0.3.2 and no longer does. When the newest matching call has no captured result
yet, the statement is not judged either, and an older run is never used in its place. A statement
with no command or URL is judged exactly as in 0.3.2.

**The zero-label warning.** Labels only help when they are used. A reply of 600 or more characters
that holds no labelled statement at all, after 3 or more tool calls in the current turn, gets:

```
output-types: 5 tool calls this turn, 0 labelled statements. Label what you checked, or say nothing was checked.
```

The turn starts at your last message (a hook's injected text or a tool result does not start a
turn). Dispatching and bookkeeping tools are not counted: `Agent`, `Task`, `SendMessage`,
`TaskStop`, `ToolSearch`, `Skill`, `TodoWrite`, `SubagentHandback`, and the two Band delivery
tools `mcp__jam__jam_reply_to_message` and `mcp__jam__jam_no_reply`. Tune it in the config file
with `zeroLabelMinChars`, `zeroLabelMinToolCalls` and `zeroLabelIgnoreTools` (a list that replaces
the default one); `OUTPUT_TYPES_ZERO_LABEL=off` turns this rule off and leaves the rest on. No
transcript, as on OMP, means no warning.

## The subagent check

`hooks/output-types-subagent-stop.mjs` runs on `SubagentStop` with the same handler. It checks the
report the subagent delivered: the `message` of its `SubagentHandback` call from
`agent_transcript_path` when there is one (that tool's report never reaches
`last_assistant_message`, which then holds only the closing words), else `last_assistant_message`,
else the agent transcript's last assistant text. The receipts check and the judge, with session
records from the agent's own transcript, run as on Stop. The zero-label rule runs with no
character floor and the same 3-call floor, and names the agent:

```
output-types: the builder subagent ran 4 tool calls, 0 labelled statements in its report. Treat its findings as unverified until checked.
```

Claude Code's internal agents (an empty `agent_type`) skip that rule. The warning goes to you
only: nothing is fed back to the subagent and it is never kept running. skipped.log lines from
this path name `hooks/output-types-subagent-stop.mjs`. Whether OMP runs this hook has not been
checked.

## Band room replies

Under Band the agent's report usually goes to the room as a `mcp__jam__jam_reply_to_message` call,
and the final reply is only a line saying it answered. So at Stop the hook also reads the text of
every such call posted in the current turn (not in an earlier turn, not in a subagent, and not
one whose result was an error, such as a refused one) and checks it with the final reply. A
finding there is named with the reply it came from:

```
output-types: 1 labelled statement without a receipt that holds. Add the receipt or remove the label (unlabeled means unreceipted).
  jam_reply_to_message #1 line 3 **CLAIM** "the handler returns early on a missing id.": needs an absolute file:line, or the command and its result
```

Only that exact tool name and its `text` input are read, the shape seen in real Band
transcripts. `jam_send` is not checked: no transcript here has one, so its input shape is
unknown. A Band reply was already posted when Stop runs, so its findings are only ever a warning,
in block mode too. A turn with no Band call gives exactly the 0.3.3 output.

## Block mode

Off by default. Turn it on by adding `"block": true` (the boolean) to
`${XDG_CONFIG_HOME:-~/.config}/output-types/config.json`; `OUTPUT_TYPES_BLOCK=off` in the
environment turns it off for one session and leaves every warning on. It does two things.

**The Stop check blocks once per turn.** When the final reply has a `**CLAIM**` or `**CITE**`
without a receipt shape, or is a zero-label reply long enough on its own to trip the zero-label rule
(600 characters and 3 counted tool calls by default; judged on the final reply's own labels, so a
labelled Band reply does not excuse an unlabeled final one), the hook returns `decision: "block"`. The reason tells the agent which lines
to fix and how, and how you turn blocking off; you get one line saying the reply was bounced. A
reply is never blocked a second time in the same turn: not when `stop_hook_active` is true, not
when the turn has already been blocked (whatever the new text says), and not when the turn cannot
be identified. The turn is identified by the payload's `prompt_id`, or, without one, by the `uuid`
of the turn's opening entry in the transcript; with neither (as on OMP), the hook only warns.
Judge verdicts never block, and a Stop that blocks skips the judge. SubagentStop is never blocked.

**The Band reply gate refuses once per turn.** `hooks/output-types-band-reply-gate.mjs` runs on
PreToolUse for `mcp__jam__jam_reply_to_message`. In block mode it checks the reply's `text` before
it is posted: the same receipt check, and the zero-label rule on that one reply (the same thresholds,
600 characters and 3 counted tool calls this turn by default; it needs the transcript). A failing reply is denied with a reason
telling the agent to rewrite it and call `jam_reply_to_message` again with the same `message_id`.
The next reply in the same turn is allowed whatever it says, so a room message is never left
unanswered by the gate, and the Stop check warns about it once posted. Outside block mode the gate
prints nothing.

**What it keeps.** Each block or deny creates one claim file,
`${XDG_STATE_HOME:-~/.local/state}/output-types/claims/<session>/<stop|reply>-<hash of the turn>.json`,
by an exclusive create, so two hooks running at once cannot both block the same turn. The `stop`
and `reply` claims are separate, so a refused Band reply does not use up the Stop block. Each
block or deny also adds one line to `blocks.log` in the same directory. Both sit under the
plugin's declared state directory, which `scripts/prune.mjs --days 30` ages out (claims after 30
days, empty session directories with them; `blocks.log` rotates past 256 KiB).

**How it fails.** A hook's own fault never blocks or denies. A claim or a `blocks.log` line that
cannot be written allows the reply with a `systemMessage` starting `output-types Stop failed open:` or
`output-types PreToolUse failed open:` and one line in `errors.log`
(`evals/band-reply-gate-failed-open-unwritable.scenario.json`). The block itself is proved by
`evals/stop-block-unreceipted.scenario.json` and `evals/stop-block-zero-label.scenario.json`, the
one-per-turn bound by `evals/stop-block-same-turn-no-prompt-id-warns.scenario.json` and
`evals/band-reply-gate-silent-second-try.scenario.json`, and posted Band text never blocking by
`evals/stop-block-band-only-warns.scenario.json`.

**What it does not do.** No `jam_send` support. No blocking on SubagentStop, and nothing fed back
to a subagent. No blocking on judge verdicts. No checking of Band messages the agent received.
Nothing runs on OMP, which does not run `hooks/hooks.json` (see *Install on OMP*). Whether a
session Band runs loads plugin hooks, and whether its PreToolUse payload carries `prompt_id`, has
not been checked live: the gate's test payload is derived, not captured
(`test/fixtures/BAND-FIXTURES.md`).

## What this does, and what it does not do: it delivers, and it warns

Three pieces, and it is worth knowing which does what before you install.

**The session-start hook puts the core in front of the model before the first tool call.** A
contract that governs every assertion cannot be delivered by a mechanism that fires in response to
an assertion, and the first assertion of a session is usually in the first turn. So the hook emits
the operative core at session start, and it is in force from turn one. It reads that text out of
`skills/output-types/reference.md`, between the markers, rather than carrying its own copy. There
is one copy of the core and it cannot drift from the contract.

**The skill points at the full contract and loads on demand**, matched against its description:
receipts, the seven rules, rendering, degraded reports, handed-over commands. Once read, the text
stays in context for the rest of the session.

**The Stop check reads what the agent sends back, and warns** (or, in block mode, which you turn
on, makes the agent fix it once per turn). It catches one failure: a label
with no receipt shape, and with the judge on, a receipt that does not say what the sentence says.
It does not catch the other one: a fact left bare, with no label at all, is exactly what the
contract says an unreceipted statement should look like, and nothing here can tell a deliberate
omission from a forgotten receipt. The zero-label warning narrows this only for a long reply, or
a subagent report, that follows tool calls and labels nothing. So do not read an installed copy as a guarantee: a report that
comes back with every fact unlabeled comes back exactly that way. What you get is a contract the
model has read, held to the half of it that is checkable.

Two things help in practice. Name the skill in the delegation prompt for any agent you dispatch,
and say so in your own instructions if you want more than the core in force from the start.

If you want the injection off without uninstalling the plugin, set `OUTPUT_TYPES_INJECT=off` in the
environment; the hook then emits nothing and the skill still loads on demand.

If the core did not load, the session still starts and shows one line saying so. The reason is in
`${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log`, one line per failure, or in the warning
itself when that log cannot be written. The Stop check's own faults go to the same file, as
`<iso> Stop <reason>`, with a `output-types Stop failed open: …` line to you; a judge it could not
use goes to `skipped.log` beside it.

## The Codex tool log

Codex only. `hooks/codex-tool-log.mjs` is registered in `hooks/hooks.codex.json`, which only Codex reads (`.codex-plugin/plugin.json`); Claude Code never runs it. It records each completed tool call (PostToolUse) to `${XDG_STATE_HOME:-~/.local/state}/output-types/codex-tools/<session_id>.jsonl`, through `lib/harness.mjs`, for the Codex Stop checks to read in place of a transcript.

- **Fail-open:** a write fault, stdin that is not JSON, or no answer at the deadline is one line in `errors.log` and exit 0 with nothing on stdout.
- **Permissions:** the `codex-tools` folder is 0700 and its files 0600, whatever the umask.
- **Disk bound:** every log line is at most 32 KiB serialized (JSON in UTF-8, every field). Ids and names over 256 characters become their first 200 characters plus a 32-character SHA-256 prefix, so distinct ids stay distinct, and the response, input or prompt is shortened until the line fits, marked `truncated`. A file is rotated once it reaches 1 MiB, and at least one more MiB of rotated history is kept. Writers decide on their own whether the file is full, so concurrent writers can pass the cap by at most 32 KiB each.
- **Cleanup:** at SessionStart, log files not written for more than 7 days move to `~/.Trash`. **Known limit:** on Linux, where the Trash is `${XDG_DATA_HOME:-~/.local/share}/Trash` and `~/.Trash` does not exist, nothing is moved, so expired logs stay on disk.
- **The Stop check on Codex:** the zero-label rule counts this turn's calls (by `turn_id`) from this log, and the judge's evidence for a statement that names a command or URL is the logged call's response. Codex's transcript is never read for tool calls. SubagentStop on Codex is unverified: no capture has a subagent's calls.
- Rarely, when two rotated log files start in the same millisecond, one recent tool call can drop from the history. The worst case is missing evidence for a labelled claim. Accepted by Jo (2026-12-11); the skipped KNOWN LIMIT test in `plugins/plugin-kit/test/harness.test.mjs` reproduces it.

## Developing output-types

The tests run with `node --test` from inside `plugins/output-types/`. `lib/judge.mjs` and
`lib/hook-runner.mjs` are plugin-kit's, copied byte for byte; change them there and copy again
(the kit's `test/judge.test.mjs` and this plugin's `test/manifest.test.mjs` both fail on drift).

## Codex

Supported on Codex 0.175.0, within the limits below.

Proved live on Codex 0.175.0 (Jo's run, 2026-12-11; results in `plugins/plugin-kit/test/fixtures/codex-0.175.0-part4-live/`):

- the SessionStart rules reach the model
- the tool-log recorder writes a line with only output-types installed
- the `output-types` skill is listed

Proved offline, against captured Codex payloads:

- the Stop check's zero-label rule and the judge's evidence read Codex tool calls from the tool log (`test/codex.test.mjs`)

Gaps Jo accepted (2026-12-14):

- **G8:** tool history starts at the first call the hook recorded in a session; history from before it is not available.
- **G9:** Codex runs a hook only after you trust it in `/hooks`, and again after its file changes.

Known limits:

- Rarely, when two rotated tool-log files start in the same millisecond, one recent call can drop from the tool log.

## Changes in 0.5.1

The mechanical stage accepts seven more `**CLAIM**` receipt shapes: an output word with words
before the quoted output; a next line whose `Output:` or `Result:` value opens with quoted output
or a number; output in double quotes; "printed nothing", "no output", "exited N" or "exit code N"
after the command; "has", "ends with", "finished with" and "answered" as output words; "line N
of /abs/path" and "lines N-M of /abs/path"; and a command's output as a bulleted list on the next
line. Each is read in the command's own sentence with code spans and quoted strings masked, and
never from a bare `$ cmd` line's own arguments. A bare path with no line,
a command described in words, "printed 0 lines" and a list of paths only are still rejected. See
[CHANGELOG.md](CHANGELOG.md) for each shape.

## Changes in 0.5.0

Codex support: the Stop check reads tool calls from a Codex-only tool log, recorded by `hooks/codex-tool-log.mjs`. See the Codex section above and [CHANGELOG.md](CHANGELOG.md).

## Changes in 0.4.0

Block mode is new and off by default: with `"block": true` in the config file, the Stop check
blocks a failing final reply once per turn and a new PreToolUse gate refuses a failing Band room
reply once per turn before it is posted (see *Block mode*). In every mode, the Stop check now also
reads the text of Band replies posted this turn and warns about them; a turn with no Band reply
gives the same output as 0.3.3. The two Band delivery tools no longer count toward the zero-label
rule's tool calls. `jam_send` is not supported.

## Changes in 0.3.3

The zero-label warning, the session record and the subagent check above are new; all three read
the transcript through `lib/transcript.mjs`, which reads at most the last 16 MiB. Prompts that
carry a session record need the matching judge-side `shape.ts`; update that first (see
`CHANGELOG.md`). The old subagent guard's repost-the-report feedback, loop brakes, allowlist and
exemptions are not carried over.

## Changes in 0.3.2

`scripts/prune.mjs` is plugin-kit 0.4.1's template, re-copied: after the age pass it rotates every log under the state directory past 256 KiB (errors.log included) to `<name>.1`, replacing the previous `.1` and counting its bytes as freed, so an appended log is bounded; `--dry-run` prints `would rotate …` per log. The `pruned:` line and the `state` declaration are unchanged.

## Changes in 0.3.1

`lib/hook-runner.mjs` is plugin-kit 0.3.1's, byte for byte (was 0.3.0's): the runner waits for
stdout to drain before it exits, bounded by the hook's deadline (4 s, or 55 s with the judge on),
so a Stop warning larger than one 64 KiB pipe buffer is no longer cut short; a host that never
reads gets exit 0 at the deadline and one `stdout not drained` line in errors.log. What the Stop
check says is unchanged.

## Changes in 0.3.0

The Stop check. Mechanical, every turn: each `**CLAIM**` without an absolute `file:line` or a
command and its result, and each `**CITE**` without a URL or a test run with its command, is named
by line in one `systemMessage`, the first five, then `+N more`. Never `decision: block`. A judge
stage, off by default, runs when `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json` has
`"judge": true` and a judge command resolves. The judge dispatch is plugin-kit 0.3.0's
`lib/judge.mjs`, vendored byte for byte, and the command is configured once for every plugin with
`node lib/judge.mjs setup`. New files: `hooks/output-types-stop.mjs`, `lib/receipts.mjs`,
`lib/judge.mjs`, `lib/hook-runner.mjs`, and this README. `OUTPUT_TYPES_CHECK=off` turns the check
off.
