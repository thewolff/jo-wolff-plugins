# paired-coding

A plugin for pairing with an agent on code, one change set at a time. The agent drives; you
navigate. Before each change set it shows you a **card** that names the decision inside the
change, the code it touches, the code it plans to write, the effect it will have and the exact
files it will write. It writes only after the two of you agree on that card, then shows you the
real diff.

The problem it addresses is speed. Agent code arrives faster than a person can recognise the
decisions inside it. A plan written up front cannot predict every design choice that
implementation reveals, so a wrong direction is found after a whole feature exists, and you end
the session owning code you did not follow. Pairing moves the decision point to before each
change set is written, while it is still cheap to steer.

## Install

**Linux: before you install.** On Linux, on x86_64 and aarch64, the gate runs the agent's writes
and commands under Landlock, through a small helper the plugin ships. That needs a kernel with
Landlock ABI 3 or later, and nothing else; `pair_start` checks for it. macOS needs nothing extra.

Where the kernel has no Landlock ABI 3, the gate uses bubblewrap instead. It also uses
bubblewrap for the few layouts Landlock cannot fence, so it is worth installing anyway.
bubblewrap needs two things:

1. The `bubblewrap` package (`sudo apt install bubblewrap` on Debian and Ubuntu), version 0.10.0
   or later, or a distribution build with the CVE-2024-42472 fix. Ubuntu 24.04's 0.9.0 has it.
2. Unprivileged user namespaces. Check with:

   ```sh
   bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all /bin/true && echo ok
   ```

   If it prints `ok`, you're done. If it fails:
   - **Ubuntu 23.10 and later:** AppArmor blocks them. Run
     `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, and put that setting in a
     file under `/etc/sysctl.d/` to keep it across reboots. Or load the `bwrap-userns-restrict`
     profile from the `apparmor-profiles` package, which lets only bubblewrap through.
   - **Debian kernels with `kernel.unprivileged_userns_clone`:** set it to 1.
   - **Docker containers:** run with `--security-opt seccomp=unconfined`, and on a host that runs
     AppArmor (Ubuntu does) also `--security-opt apparmor=unconfined`: Docker's default AppArmor
     profile stops bubblewrap with "Failed to make / slave: Permission denied". Add
     `--security-opt systempaths=unconfined` and bubblewrap gets a fresh `/proc` of its own.
     Without it, Docker masks parts of the
     container's `/proc`, so the check fails with "Can't mount proc on /newroot/proc". The gate
     then falls back to the container's own `/proc`, bound read-only, and `pair_start` says so:
     its "Sandbox:" line reads "bubblewrap (/proc is the container's, read-only)". See
     "Linux: bubblewrap" below for what that changes.

With neither Landlock ABI 3 nor a working bubblewrap, the plugin still installs, but
`pair_start` refuses and names both reasons.

On a machine with Landlock but no working bubblewrap (a stock Ubuntu 24.04), keep the
worktree, the session state and the installed plugin off temp paths. With `HOME` under `/tmp`,
for instance, the installed plugin sits in a temp path, Landlock cannot fence it there, and
`pair_start` refuses. With a working bubblewrap, those runs go to bubblewrap instead.

The details, and what each sandbox does and does not enforce, are under **Linux: which
sandbox**, **Linux: Landlock** and **Linux: bubblewrap** in
[What this enforces, and what it does not](#what-this-enforces-and-what-it-does-not).

Claude Code:

**Requirements on Claude Code.** Node.js on your `PATH`: every hook and the bundled MCP server
run as `node …`. CI tests on Node 24.

**Claude Code v2.1.274 or later.** The gate recognises its own tools by the `mcp_server` field of
the `PreToolUse` input, which [Claude Code's hooks reference](https://code.claude.com/docs/en/hooks)
says "requires Claude Code v2.1.274 or later". On an older Claude Code, every `pair_*` call is
refused, so pairing cannot start.

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install paired-coding@jo-wolff-plugins
```

To try it for one session without installing, start `claude --plugin-dir <checkout>/plugins/paired-coding`,
where `<checkout>` is your clone of this repository.

OMP:

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install paired-coding@jo-wolff-plugins
```

Inside a running OMP session the commands are `/marketplace add` and `/marketplace install`, with
the same arguments; `/plugin install` inside OMP installs nothing. On OMP the gate is an
extension, `omp/paired-coding-omp.ts`, and the install registers it: `package.json` declares it
under `omp.extensions`, and `.omp-plugin/plugin.json` hides the bundled MCP server, which only
works on Claude Code. Tested on OMP 18.4.4: after the install, with no `-e`, the eight `pair_*`
tools were registered natively and no MCP route appeared; `pair_start` then refused a host
`write`, and a session that never called `pair_start` wrote normally and created no state. The
gate is then loaded in every omp process you run, in any repository, and stays inert until
`pair_start`. `omp plugin upgrade` keeps it registered, `omp --no-extensions` starts a process
without it, and `omp plugin uninstall paired-coding@jo-wolff-plugins` removes it.
[`omp/REGISTRATION.md`](omp/REGISTRATION.md) also gives two ways to load the gate without
installing the plugin, and their exact reversal. Without installing, OMP needs both flags:
`--plugin-dir <checkout>/plugins/paired-coding` loads the skill but not the `pair_*` tools, and
`-e <checkout>/plugins/paired-coding/omp/paired-coding-omp.ts` loads the tools but not the
skill. Tested on OMP 18.4.4 with both flags: the eight `pair_*` tools appeared once each, the
skill was listed, and one copy of the gate ran. If your OMP settings carry a
`skills.includeSkills` allowlist, add `paired-coding` to it: a non-empty allowlist that does not
match the skill filters it out, even with `--plugin-dir`, while the `pair_*` tools still load.

## What happens when you pair

Ask for it in words: "pair with me", "let's pair on this", "paired coding". The skill
(`skills/paired-coding/SKILL.md`) then runs three phases:

1. **Define the work together.** Outcome, constraints, one concrete example of success. Nothing
   is written.
2. **Recon.** The agent explores read-only and proposes a roadmap of cards, one line each.
3. **Pairing loop.** For each card: discussion, agreement, the agent makes the whole change set,
   then a read-back with the diff, the checks it ran, what the change means, the cards still
   to play, and one closing line saying what, if anything, it needs from you. A card whose
   checks did not all run and pass is reopened, not closed, and says which checks were not run.

A change set is the smallest change in code whose effect can be checked on its own. Agreement
is a shared understanding of the behavior, the approach and the boundary, evidenced by you
saying to go ahead in your own turn after the card. A question, a comment that changes the
card, or "looks good" while the card still lists open points keeps the conversation going.
When the agent discovers that the agreed behavior, approach or boundary no longer holds, it
stops and brings a revised card.

**The roadmap.** Each card on it is `open`, `not-ready` (with a one-line note on what it waits
for), `done`, `skipped` or `dropped`. The agent works the next ready card, shows the open and
not-ready ones at every read-back, and does not call the roadmap done while any is left. When
you start pairing again in the same worktree, `pair_start` looks back through that worktree's
earlier sessions, newest first and at most 20, past any that recorded nothing (a cleared
session, for one). It stops at the first one that recorded a roadmap or your decision to start
fresh, and offers that roadmap only if cards are still open or not ready. On OMP, where `/clear`
keeps the session, that includes the roadmap the same session recorded before the clear. The
agent asks whether to pick it up or start fresh and records your answer with `pair_note`'s
`earlierRoadmap` field: `pick-up` copies the whole roadmap into this session, so it carries on
to later ones, and `start-fresh` records that you declined it, so later sessions stop looking
back at that point. That is all `start-fresh` does: the agent can still record the same items
again as a new roadmap with `pair_note`, which takes no words from you. Recording a new roadmap
also replaces the offer. The earlier session's journal is never changed. Nothing on a roadmap
is written on its own: each item, picked up or recorded again, still needs its own card and
your typed agreement.

**Ending.** A done roadmap does not end pairing: the agent reports it done and the gate stays
closed. Only you end pairing: type `pair stop` as a message of its own. The agent has no tool
that ends it. When pairing ends, the gate writes a pair-accepted receipt beside the journal, an
export of the journal saying which change sets you agreed to and `pair_done` closed, and the
agent's closing summary names its path once the gate has confirmed it (see **Pair-accepted
receipt** below).

The skill holds the conversation; the gate below holds the writes. The contract is the two
together: where the skill says what the agent should do, the gate decides what it can do.

## Learning mode

Off by default; while it is off, pairing is exactly as described above and the gate checks
none of the fields below. Turn it on by typing `learning mode on` or `teach me as we go` during
a pairing session, and off by typing `learning mode off`. The agent switches it with the
`pair_learn` tool (`on: true` or `on: false`), which the gate journals as a `learning` entry.
Turning it on only adds checks, so the gate lets the agent do it. Turning it off removes them,
so the gate refuses `on: false` unless your latest typed turn (the same turn `pair_begin` binds
a quote to) contains `learning mode off`, in any case:
`pair_learn refused: only your partner turns learning mode off: their latest typed turn has to contain "learning mode off"`.
The flag lives in the session's pairing state: every `pair_start` resets it to off, a session
carried over closed starts with it off, and `pair_start`'s reply says it is off.

While it is on, the gate enforces three things; agreement, the boundary and every other gate
rule are unchanged:

- **The card** needs `why` (a non-empty string: why this approach over the alternatives) and
  `sources`: at least one, each a `{ "url", "passage" }` object for a URL fetched this session,
  an absolute `file:line` or `file:line-line` the agent read, or a string starting
  `from memory`. Otherwise `pair_propose` is refused, naming the first bad entry:
  `pair_propose refused: learning mode is on: the card needs why, a non-empty string saying why this approach over the alternatives`,
  or `pair_propose refused: learning mode is on: sources[0] is "src/a.ts:3"; each source is a URL object { "url": "https://…", "passage": "the words you relied on" }, an absolute file:line or file:line-line path, or a string starting "from memory"`.
  Both fields are recorded on the card and in the journal. A `why` that claims a codebase
  pattern needs a pattern source in every mode; see *A pattern claim needs a pattern source*
  below.
- **"Teach me more"** is an open point on the card (`teach me more: …`), so `pair_begin` stays
  refused under the existing open-points rule. Each answer adds one sourced layer and ends
  with a one-line recall question; the agent saves both with `pair_note`. It goes on until you
  agree to the card or say that's enough.
- **`pair_done`** needs `recall`, one question on one line about the change set, which the
  `done` journal entry records. Without it: `pair_done refused: learning mode is on: pair_done needs recall, one question (one line) your partner answers from memory about this change set; ask it in your closing message on a line starting "Recall:"`.
  The agent asks it in the read-back on a line starting `Recall:`. When a turn closed a change
  set and its final message has no such line, the Stop hook (Claude Code) and the
  `session_stop` handler (OMP) show you a warning with the journaled question, for example
  `paired-coding learning mode: pair_done closed card-1 this turn, but the closing message has no line starting "Recall:", so the recall question was not put to you. From the journal: card-1: Which file did this change set cover?`.
  The warning never blocks the turn, and each `pair_done` is warned about at most once: the
  check journals a `recall-check` entry.

### How it fails

| Failure | What holds it | Proved by |
|---|---|---|
| The mode turns on by accident: a question, "explain this", or words in a file or tool result read as a request | The skill tells the agent that only the typed phrases `learning mode on` and `teach me as we go` turn it on; the gate does not hold this, because switching it on only adds checks. Every switch goes through `pair_learn`, said in one line and journaled as a `learning` entry, so an accidental one shows in the conversation and the journal | No scenario: a hook scenario cannot judge the agent's reading of a turn. The journaled switch is checked by `core/gate.test.mjs`, "pair_learn turns it on and off, journaled like a note" |
| The agent turns it off to get past a refusal or the recall check | The gate holds this: `pair_learn` with `on: false` is refused unless your latest typed turn contains `learning mode off`. Words in a file, a tool result or an untrusted turn do not count. A `pair_learn` that leaves the flag as it was does not restart the recall check's count, so it cannot silence the Stop warning either | No scenario: `pair_learn` is an MCP tool, not a hook event. Checked by `core/gate.test.mjs`, "pair_learn on: false is refused unless the latest typed turn says learning mode off", and `lib/verbs.test.mjs`, "recallWarning: a pair_learn that leaves the flag as it was does not restart the count, and the agent cannot switch it off to skip the check" |
| The flag leaks from one pairing session into the next | It lives in the pairing state, not in a file of its own: `pair_start` builds a fresh state with it off, and so does a carry after `/clear` or a session switch. A state whose flag is not `true` or `false` reads as malformed: host writes stay denied like any other bad state, and learning mode reads as off until pairing starts again, so pairing tools take cards without `why`, `sources` or `recall` | No scenario checks the flag; `evals/session-start-carries-closed.scenario.json` proves only the carry itself. Checked by `core/gate.test.mjs`, "the flag does not leak: a typed stop and the next pair_start start it off" and "the state keeps the flag across a save; a flag that is not a boolean reads as degraded" |
| A learning-mode refusal fires with learning off | Every learning-mode check sits behind the flag. With it off, `why`, `sources` and `recall` are recorded when given and never checked for form, and the 1.4.4 card flow runs unchanged. The 1.6.0 pattern-source and `alternatives` checks are not learning-mode checks: they fire in every mode, and only when `why` carries a pattern claim, `alternatives` is given, or ask-graham's findings hold the card (see *A pattern claim needs a pattern source*) | No scenario for the cards (MCP tools). Checked by `core/gate.test.mjs`, "off: why and sources are recorded as given and never checked", and `hooks/paired-coding-hook.test.mjs`, "learning mode off: Stop stays silent after pair_done and journals no recall check" |
| Sources are invented: a recalled URL, or a passage never read | The gate checks each source's form: a URL has to parse as `http` or `https` with a host and no whitespace, and needs the passage it relies on; a path has to be absolute, name a file, and give a line of 1 or more (a range may not run backwards); anything else has to start `from memory`. No source may hold a control character. It cannot check that the URL was fetched or the line read; the skill forbids marking a fetched claim `from memory` to get past a refusal | No scenario: `pair_propose` is an MCP tool. The form checks are in `core/gate.test.mjs`, "pair_propose refuses missing or empty sources and names the first bad entry" and the three `sourceProblem` tests; that a source was really read is checked by nothing |
| The recall question is skipped | `pair_done` refuses without one, and the Stop warning names a turn that closed a change set without a recall line. The line may start `Recall:` in any case, after a quote, list or heading marker, with bold or italics (`- **Recall**:`). The agent's closing text is the only evidence the hook reads. Claude Code's Stop gives it as `last_assistant_message`; without it, the hook reads the transcript back only as far as the newest user entry, because the transcript can lag the turn, and an earlier turn's `Recall:` line must not count. OMP's `session_stop` falls back to the turn's messages the same way. When there is no closing text, it does not warn and journals the check as unknown | `evals/stop-learning-warns-no-recall.scenario.json` (the Stop warning). The `pair_done` refusal is checked by `core/gate.test.mjs`, "pair_done refuses without one recall question, before reaping or snapshotting"; the transcript fallback by `hooks/paired-coding-hook.test.mjs`, "learning mode: the transcript fallback stops at the newest user entry, so an earlier turn's Recall: line never counts" |
| A Stop hook continues the turn after the recall check ran | The check runs at the first stop and uses up that `pair_done`'s warning. If another Stop hook (or an OMP handler) continues the turn and the `Recall:` line comes in the continued message, the warning already shown was wrong; nothing at the first stop can tell that a continuation will follow. The warning is noise only: it never blocks, and the journal's `recall-check` entry records what the first stop saw. On OMP, a session without a UI gets no warning at all; the `recall-check` entry is still journaled | `evals/stop-learning-warns-no-recall.scenario.json` proves the warning carries no block decision. The once-per-`pair_done` count is checked by `lib/verbs.test.mjs`, "recallWarning: inert with learning off, warns once per pair_done, and says nothing when the host gave no closing text" |
| Teaching bloats the card past what you can review | One layer per answer: each "teach me more" adds one sourced layer and one recall question, and the planned code stays the thing you review | No scenario and no test: the skill holds this. `core/gate.test.mjs`, "an open point starting 'teach me more' keeps pair_begin refused", checks only that the card stays unagreed while teaching goes on |

### Not in 1.6.0

- A "write this piece yourself" move, where the agent leaves a piece of the change for you to
  write.
- Spaced recall across sessions. Recall questions are asked and journaled within the session
  only.
- A check that a `file:line` source exists or says what the card claims: the gate reads the
  path's form and place, as 1.5.0 did; the skill forbids inventing one.

## A pattern claim needs a pattern source

From 1.6.0, in learning mode or out of it, the card's `why` and `sources` draw on two things
the session may already have on disk: the pattern-check plugin's receipt and the ask-graham
plugin's findings. Both are read only (nothing here writes either plugin's files), neither
plugin has to be installed, and a file that is missing never refuses a card. The path rules are
copied into `lib/card-context.mjs`, not imported: a Claude Code plugin cannot depend on another.

**The pattern claim.** "It's the pattern used in the rest of the codebase" is a reasonable
`why`, and an easy one to assert without looking. The gate reads `why` for an affirmative
claim of a codebase convention, in any case and at word boundaries (`PATTERN_CLAIM_PATTERNS`
in `core/gate.mjs`): a verb of conformity before "pattern" or "convention" (`follows the
existing pattern`, `matches the codebase pattern`, `per the repo convention`, `uses the same
pattern`, `consistent with the established pattern`, `mirrors the pattern`), `the pattern
in/from/here`, `the pattern used in`, `the convention here`, `how the codebase does`, `as` or
`like the rest of the codebase`, and pattern-check's own word `pattern-fit`. Ordinary prose
that merely contains those words is no claim: `the pattern introduced by the bug`, `the
pattern input`, `the anti-pattern used in`, `isolates it from the rest of the codebase`, `no
existing pattern handles this` match nothing. A denial or removal word anywhere before the
match in its own clause (`not` but not `not only`, `no`, `never`, `without`, `rather than`,
`doesn't`, `isn't`, `stop`, `drop`, `remove`, `avoid`, `replace`, …: `PATTERN_CLAIM_NEGATIONS`;
typographic apostrophes read as `'`) turns a match off, so `doesn't follow the existing
pattern` and `removes the pattern from the old parser` are not claims. A clause ends at
`, ; : ( )`, a sentence-ending `. ! ?`, or ` but `, ` and `, ` so `, ` because `
(`PATTERN_CLAIM_CLAUSE_BREAKS`), and a denial does not reach past it: `No migration needed,
follows the existing pattern` and `not the old pattern, but it follows the auth pattern` are
claims. When `why` carries a claim, the card's
`sources` must include either one absolute `file:line` whose file is inside the receipt
directory `<git root>/.pattern-check/` (pattern-check's receipt for this session is
`<git root>/.pattern-check/<session id>.md`; any receipt in that directory counts), or two or
more absolute `file:line` sources at distinct locations inside the repository the worktree is
in (the nearest ancestor holding `.git`; the worktree itself when there is none). Distinct
means after `.` and `..` collapse and with the line or range: one citation spelled twice is
one source, two lines of one file are two. Paths are compared lexically. Otherwise
`pair_propose` refuses with the exact fix, the claim as written, the receipt path it looked
for and both counts:
`pair_propose refused: why claims a codebase pattern ("the pattern used in"), and a pattern claim needs a pattern source: add to sources either one absolute file:line inside the pattern-check receipt directory /work/repo/.pattern-check/ (this session's receipt would be /work/repo/.pattern-check/<session id>.md; found 0), or two or more absolute file:line sources under /work/repo/ showing the pattern in the code (found 1)`.
In learning mode the form check on `sources` runs first, so a malformed list is named before
the pattern check. With learning off, `why` and `sources` are still not required; the check
fires only when a given `why` carries a claim.

**`alternatives`.** An optional card field, `[{ "design", "chosen" }]`, with exactly one
`chosen: true`; when given it is checked for that form and recorded on the card and in the
journal, and the card's reply lists it with the chosen one marked:

```
Alternatives, to show on the card with the chosen one marked:
  [chosen] a queue table with a worker (pattern-fit)
  [      ] a direct call
```

It becomes required when ask-graham's findings file for this session exists:
`${XDG_STATE_HOME:-$HOME/.local/state}/ask-graham/findings/<session id>.json`, written by
ask-graham's Stop hook when a turn ended with a verdict or a structure check. The lookup uses
the environment the host adapter runs the verbs under (the one its pairing state lives under;
`HOME` from it, else the process's home, when it names no `XDG_STATE_HOME`), never this
process's as a fall back. The file counts only when it is this session's findings: a regular
file (no symlink) of at most 64 KiB holding a JSON object with `version: 1`, a `sessionId`
equal to this session's, a `writtenAt` that is an ISO 8601 date, and `alternatives` as a list
of `{ "design": non-empty string, "chosen": true or false }` (one bad entry fails the whole
file; nothing is dropped silently). **The findings hold the first card proposed after they
were written, and no later card.** When that card is recorded, the pairing state remembers the
record (`findingsConsumed: { sessionId, writtenAt }`), and the same file holds no later card of
the pairing; a refused card consumes nothing, so the next attempt is still held. A findings
file written again later (a later `writtenAt`) re-arms the check for the next card. A marker
the gate cannot trust (a `writtenAt` that is not an ISO 8601 date, or a `sessionId` that is
not this session's) is ignored: the findings read as not consumed, the journal gets one
`findings-marker-ignored` line naming why, and the next recorded card replaces or clears the
marker. The marker
lives in the pairing state, so a new `pair_start` in the same host session starts with it
clear: the first card of a new pairing is held to findings still on disk. For the card that
is held, `alternatives` is required, one entry must contain the findings' chosen design
(whitespace collapsed, case ignored; it may sit on a non-chosen entry, when the card prefers
the better design), and when the findings weighed a design they did not choose, at least one
entry has `chosen: false`. The refusals:
`pair_propose refused: ask-graham's findings for this session are on disk (<path>), so the card needs alternatives: alternatives is a list of { "design": "one design, in words", "chosen": true or false } objects with exactly one chosen: true, including the findings' chosen design "a queue table with a worker" and at least one entry with chosen: false`,
`pair_propose refused: ask-graham's findings for this session are on disk (<path>), and no alternatives entry contains their chosen design "a queue table with a worker"; add it (whitespace and case do not matter)`,
`pair_propose refused: ask-graham's findings for this session are on disk (<path>), and they weighed a design they did not choose ("a direct call"), so alternatives needs at least one entry with chosen: false`,
and, in any mode, `pair_propose refused: alternatives has 2 entries with chosen: true; alternatives is a list of …` or `pair_propose refused: alternatives[1] is {"design":"x"}; alternatives is a list of …`.
A findings file that is not a regular file, is over 64 KiB, cannot be read, is not JSON, or is
not this session's record (wrong `version`, another `sessionId`, no ISO `writtenAt`, a bad
`alternatives` entry) reads as missing: the card goes through without `alternatives`, and one
line goes to this plugin's own `errors.log` (under `~/.local/state/paired-coding/`, or
`$PAIRED_CODING_STATE_DIR`) naming the file and what was wrong with it; ask-graham's state is
never written. A missing file is silent.

### How it fails

| Failure | What holds it | Proved by |
|---|---|---|
| A pattern is claimed with nothing behind it | The gate refuses the card: a claim in `why` needs a receipt `file:line` or two distinct `file:line` in the repository, in every mode. The refusal quotes the claim as written and names the receipt path pattern-check would write and both counts, so the fix is one `pattern-check record` or two real reads away | `evals/pre-tool-use-card-pattern-unsourced.scenario.json` (the refusal, through the real verbs in `evals/card-checks.mjs`) and `evals/pre-tool-use-card-pattern-receipt.scenario.json` (a receipt line goes through). The claim shapes, both counts and the distinct-location rule: `core/gate.test.mjs`, "a pattern claim needs a pattern source" |
| An ordinary `why` is refused as a claim | The claim shapes are matched at word boundaries and need an affirmative verb or a fixed phrase, so "the pattern introduced by the bug", "the pattern input", "the anti-pattern used in", "from the rest of the codebase" and "no existing pattern handles this" are not claims, and a denial or removal word anywhere earlier in the same clause ("doesn’t follow the pattern in", "not going to continue following the pattern in", "removes the pattern from", "rather than the pattern in") turns a match off. The other way round, a denial stops at the clause's end, so an affirmative claim in a later clause still needs its source | `core/gate.test.mjs`, "patternClaim: an affirmative claim of a codebase convention…" (the ordinary sentences, none a claim, Codex R2's included) and "Codex R2 cases through pair_propose, learning off and on…"; `lib/verbs.test.mjs`, "through the verbs: a pattern claim needs a receipt file:line…" (an ordinary `why` goes through) |
| The claim is worded past the shapes | Only the shapes in `PATTERN_CLAIM_PATTERNS` are matched; "as elsewhere in src/" is not a claim to the gate. The list is one exported constant so it can grow, and the skill tells the agent to source a pattern claim however it is worded | No scenario: a hook cannot read intent. `core/gate.test.mjs`, "patternClaim: an affirmative claim of a codebase convention…" |
| One read is cited twice to make two sources | The two-in-repository way counts distinct locations: the path after `.` and `..` collapse plus the line or range, so `src/a.ts:1` and `src/../src/a.ts:1` are one source; `src/a.ts:1` and `src/a.ts:2` are two | `core/gate.test.mjs`, "the two-in-repository way counts distinct locations…"; `lib/verbs.test.mjs`, "through the verbs: a pattern claim needs a receipt file:line…" |
| A receipt-looking path is invented | The gate checks the path's place (inside `<git root>/.pattern-check/`), not that the file exists or says what the card claims, as with every `file:line` source in 1.5.0. A path that climbs out with `..` or names a sibling directory with the same prefix is not inside | `core/gate.test.mjs`, "the refusal names the phrase, the receipt path it looked for, and both counts". Existence is not checked: see *Not in 1.6.0* |
| A missing sibling file refuses a card | Neither file is required to exist. No receipt directory (no `.git` above the worktree) leaves the two-in-repository way open; no findings file leaves `alternatives` optional | `evals/pre-tool-use-write-denied.scenario.json` and every other card scenario run with no findings file and no receipt; `lib/card-context.test.mjs`, "readFindings: missing is null and silent…" |
| ask-graham's findings cannot be read, or the file is not JSON | The file reads as missing and the card goes through; one line in this plugin's `errors.log` names the file, so the skipped check is not silent. ask-graham's own state is never written | `lib/verbs.test.mjs`, "through the verbs: a pattern claim needs a receipt file:line…" (the `nope` file); `lib/card-context.test.mjs`, "cardContext logs a findings fault…" |
| The findings file is not a findings record, or not this session's | Every field the gate relies on is checked before the file counts: `version` is one this plugin reads (1), `sessionId` is this session's, `writtenAt` is an ISO 8601 date, `alternatives` is a list whose every entry is `{ design, chosen }`. Anything else reads as missing with one `errors.log` line saying which field, and nothing is dropped silently: a bad entry fails the file rather than vanishing from it | `lib/card-context.test.mjs`, "readFindings: a file that is not this session's findings reads as missing with one fault naming why…"; `lib/verbs.test.mjs`, "through the verbs: a pattern claim needs a receipt file:line…" (a file naming another session) |
| The findings path is a symlink, a directory, a FIFO, or a huge file | Only a regular file (checked with `lstat`, so a symlink does not count) of at most 64 KiB is opened, and the read is bounded at that size, so a stray or hostile file in the findings directory cannot hang or bloat every proposal | `lib/card-context.test.mjs`, "readFindings: only a regular file of at most FINDINGS_MAX_BYTES is read…" |
| The findings are looked up under the wrong state directory | The verbs hand the host adapter's environment to the lookup, the same environment the pairing state and `pair_run` use; there is no fall back to the process's own, and a verb context with no environment refuses every card naming the gap, rather than reading a state the adapter never named | `lib/verbs.test.mjs`, "through the verbs: the findings are looked up under the adapter's env, never this process's…" (the process and the adapter point at different directories; only the adapter's counts) |
| The card's `alternatives` carry only the agent's own design | With findings on disk the card has to contain their chosen design and, when they weighed another, a non-chosen entry; the containment check collapses whitespace and ignores case, nothing more, so the design has to be quoted, not paraphrased | `evals/pre-tool-use-card-alternatives-missing.scenario.json`, `evals/pre-tool-use-card-alternatives-pass.scenario.json`; `core/gate.test.mjs`, "findings on disk: the card needs alternatives containing the chosen design…" |
| Every card of the pairing is held to one verdict | The findings hold the first card recorded after they were written and no later one: the state remembers the consumed record's `writtenAt`, a refusal consumes nothing, and a later `writtenAt` re-arms the check | `core/gate.test.mjs`, "pair_propose holds only the first card to the findings, records what it consumed, and a later findings file re-arms the check"; `lib/verbs.test.mjs`, "through the verbs: a pattern claim needs a receipt file:line…" (second card free, re-armed after a rewrite) |
| The findings belong to another session, or ask-graham ran on OMP under a different session id | The file is keyed by the session id the host gave both plugins (Claude Code's `session_id`; OMP's session id), and its `sessionId` field has to match too, so another session's findings are never read, whether by file name or by content. A session id that is not a plain file name has no findings file, as ask-graham writes none | `lib/card-context.test.mjs`, "findingsPath follows XDG_STATE_HOME…", "cardContext: the receipt directory and this session's receipt…" (another session's id finds nothing) and "readFindings: a file that is not this session's findings…" (the same record read for another session) |

## The gate

A skill can describe the conversation; only a gate at the tool boundary can hold the agent's
own tools to "no write without agreement". It fences the files the agent writes and the files
its commands write themselves. It does not fence a process outside the sandbox that a command
asks to write; see "The sandbox fences file writes and local sockets, not the network" below.
One gate core (`core/`, no host imports) and one session layer (`lib/`) are shared by both
host adapters:

- **Claude Code:** hooks (`hooks/hooks.json`) plus a bundled MCP server named `pair`
  (`.mcp.json`, `server/`), whose tools appear as `mcp__plugin_paired-coding_pair__pair_*`.
- **OMP:** one extension, `omp/paired-coding-omp.ts`.

How it works:

- Pairing state is `inactive` until `pair_start`, then `closed` between change sets and `open`
  during one. Missing or damaged state in an activated session reads as `closed`, and so does a
  state file that says `inactive` without the gate's own end stamp. The gate writes that stamp
  into the session's activation marker only when it ends pairing itself (a typed `pair stop` or
  the session's end), so rewriting the state file alone cannot switch the gate off. The marker
  sits in the same state directory as the state file and is written the same way, so a process
  that can write that whole directory can forge an ended session. No agent tool can: the
  `pair_run` profile, which `pair_write` and `pair_edit` also write under, denies the whole
  state base. A session that never calls `pair_start` is untouched: host tools work and no state
  is written.
- The agent registers each card with `pair_propose` and opens it with `pair_begin`, quoting
  you. The gate accepts the quote only if it is whole words from your latest turn that the host
  recorded as typed by a person after the card, only if the card has no open points, and only
  if the card's files are unchanged since it was shown.
- While pairing, the host's own write, edit, shell, eval and sub-agent tools are refused, and so
  is any tool the gate does not know. On Claude Code the `Skill` tool is allowed only for this
  plugin's own skill, `paired-coding:paired-coding`, so the agent can reload it after `/clear`;
  every other skill is refused, with a reason that names the route: Read that skill's SKILL.md
  and follow it in the session, turning any file it would write into a card. The agent writes
  through `pair_write` and `pair_edit`, which accept only paths inside the open change set's
  boundary, and runs commands through `pair_run`.
- While pairing, ledger and pattern-check calls go through `pair_run`. The host's shell is
  refused whatever the command: the host runs it with its own rights and environment, outside
  the fence, and nothing the gate can check before the call pins where the command would
  write. The ledger and pattern-check plugins end each reply with a Stop hook that demands
  such a call, so the refusal for one names the way through: the same command with
  `pair_run`, with or without a change set open, where the sandbox lets it write the sibling
  state `pair_start` granted (the carve-outs below) and nothing else, and the kernel, not a
  path spelling, decides where the write lands (a receipt directory or database that is a
  link to a product file resolves to the product file, outside every grant, and the write is
  refused). `pair_run` also runs the command with a filtered copy of the host's environment
  (`NODE_OPTIONS`, `NODE_PATH`, `NODE_REPL_EXTERNAL_MODULE`, each a way to run code before
  the script, and `NODE_V8_COVERAGE`, `NODE_REDIRECT_WARNINGS`, `NODE_COMPILE_CACHE`, each a
  way to make node write wherever it points, are dropped), from the worktree root. Before
  launching a sibling call, `pair_run` refuses with a reason the agent can act on when the
  call is not one the fence should see: it has to be exactly `node <script> <subcommand> …`
  where `<script>` is an absolute path, plain characters only, to `ledger.mjs` or
  `pattern-check.mjs` under `~/.claude/plugins/cache/jo-wolff-plugins/` or
  `~/.claude/plugins/marketplaces/` (existing, and resolving, symlinks followed, to a file of
  the same name still inside the install directory's own resolved path), and `<subcommand>`
  one the sibling's own hooks demand: `ask`, `answer`, `note`, `outcome`, `pending` or
  `doctor` for the ledger, `open`, `record` or `status` for pattern-check. Any other
  subcommand (`disable`, `init`, `config`, `canary`, `review`, …) is refused by name, and so
  is a call with no subcommand or one carrying `--cwd`, `--config` or `--db` anywhere in its
  arguments (`--cwd` moves where both CLIs look for their config, and no hook demands it).
  Then where it would write, worked out the way the CLI itself does from the worktree root
  and the environment the run gets: the ledger's database (`LEDGER_DB`, else the `db` of the
  nearest `.ledger.json` at or above the root, else the user config's, else the ledger's
  default) has to be one of the carve-out files; pattern-check's receipt directory (the
  `receiptDir` of the nearest `.pattern-check.json`, else the user config's, else
  `.pattern-check`, under the nearest `.git` root) has to sit under `<worktree>/.pattern-check`
  for `record`, its `--session` key has to be one its CLI accepts, and its state directory has
  to be a carve-out directory; a `.ledger.json` or `.pattern-check.json` found inside a
  carve-out directory is never honoured (a run may have written it); and a backslash anywhere
  that names a path (`receiptDir`, the database, `LEDGER_CWD`, an argument) is refused naming
  the character, since the CLIs keep it as a filename character and the gate cannot read the
  destination their way. These refusals are the fast path with a clear reason; the fence is
  the control, and a call they let through still writes only where the sandbox allows. The
  journal's run-start entry records the command.
- On OMP, a tool device the agent calls as `write xd://<device>` reaches the gate as the host's
  `write` tool. The gate judges by tool name and does not read the path, so while pairing every
  `xd://` device is refused like any host write ("write is the host's own mutating tool"),
  read-only ones such as a search device included. Allowing them all would also open the
  devices that edit code or change outside systems, so they stay refused. For a read-only
  lookup while pairing, the agent runs the equivalent command-line tool through `pair_run`
  instead, as long as that tool does not reach a local daemon over a Unix socket (see the next
  point).
- `pair_run` runs every command in the foreground under a sandbox built from the state: a
  Seatbelt profile on macOS; on Linux Landlock, or bubblewrap where Landlock cannot be used,
  where some of what follows differs (see **Linux: which sandbox** below). Every sandbox refuses
  any write, create, delete or rename beyond what follows; Landlock does not fence permission,
  owner, timestamp or extended-attribute changes (see **Linux: Landlock**). With no change set
  open a command may write only temp directories, `/dev` and the sibling-plugin carve-outs
  below. With one open it may also write the boundary files. The state directory and the
  plugin's own install root are never writable, and on macOS no command may create a hard link
  anywhere, even between two paths it could write (on Linux one made inside a writable
  directory stops the session; see below). Every sandbox also refuses connections to
  Unix-domain sockets, except the DNS resolver's on macOS, because a local daemon reached over
  a socket writes with its own rights. So the Docker CLI, `ssh-agent`, and a database on a
  local socket are out of reach from `pair_run`. TCP is not fenced: HTTPS and DNS lookups work.
- The sibling-plugin carve-outs: the state the ledger and pattern-check CLIs write is writable
  from `pair_run` in both phases, boundary or no boundary, under every sandbox. The list is
  resolved on the host at `pair_start` (`lib/sibling-state.mjs`) and recorded in the state, and
  each backend grants it from that one list, so the three cannot drift apart.

  | Carve-out | What writes it | Granted as |
  |---|---|---|
  | `~/.agent-system-2/ledger.db`, `ledger.db-wal`, `ledger.db-shm` | the ledger's SQLite database (WAL mode) and its sidecars | the three files |
  | `${XDG_DATA_HOME:-~/.local/share}/ledger/ledger.db` and sidecars | the ledger's shipped default location | the three files |
  | the `db` of `$LEDGER_DB`, of `$LEDGER_CONFIG` or `${XDG_CONFIG_HOME:-~/.config}/ledger/config.json`, and of the nearest `.ledger.json` at or above the worktree, each with sidecars | the ledger, wherever its config points it | the three files |
  | `<worktree>/.pattern-check/` | pattern-check's receipt (`<session>.md`, written through a `.tmp-…` file and renamed) | the directory tree |
  | `${XDG_STATE_HOME:-~/.local/state}/ledger/` | the ledger's `errors.log` | the directory tree |
  | `${XDG_STATE_HOME:-~/.local/state}/pattern-check/` | pattern-check's own state | the directory tree |

  `~` is the home directory at `pair_start`; a config file that is missing, unreadable, not
  JSON or has no string `db` adds nothing. A carve-out never reaches the worktree root, a
  `.git` entry, the state directory or a protected path, and is dropped when it is at, under
  or above any of them (a carve-out above the state directory would hand the whole directory
  to a run), and a ledger database the config points inside the worktree is not carved out
  (a `.ledger.json` is repo content, and no repo content may widen the fence);
  `.pattern-check` is kept only when it is not a symlink. A grant on a carve-out directory
  reaches its whole tree, and no card agreed to what is in it, so before every `pair_run` the
  tree is looked at on every backend, every entry of it (`.git` directories are not skipped):
  a file there with more than one hard link (another name for a product file, say), an entry
  that cannot be looked at, a `.git` entry (nothing in a sibling's state is one, and git reads
  hooks and config from one outside the sandbox), or a mount point under the directory
  refuses the run by name until it is gone. The walk is iterative and budgeted (100000
  entries, 64 directories deep, 5 seconds; `lib/landlock.mjs` `WALK_BUDGET`), reads each
  directory one entry at a time, and looks at the clock and at whether the run was aborted
  after every entry, so a single wide directory cannot run past either; a tree it could not
  finish refuses the run naming the limit, since a tree not looked at is not granted. A single
  filesystem call that blocks is not interrupted; the limit is checked between calls. Each
  launch walks each tree once, before a backend is chosen, and a tree that fails the walk
  refuses the run on every backend, Landlock included: `pair_run` does not fall back to
  bubblewrap for it. `.pattern-check/` is a reserved name: this plugin does not
  review what lands there. Snapshots leave `.pattern-check/` out (it is a default exclusion
  beside `.git`), so a receipt written there is never read as drift at `pair_done`; the
  post-run link check still walks it, so a link made there stops the session like one made
  in the boundary. On macOS a
  carve-out file may be created by a run (the sidecars when absent, `.pattern-check` itself);
  on Linux a grant needs an inode, so a carve-out that does not exist yet gets nothing: the
  ledger's `-wal` and `-shm` sidecars when they are absent (SQLite cannot open its write-ahead
  log and the ledger reports the database unwritable until a run outside pairing recreates
  them), and `.pattern-check/` in a worktree where pattern-check has not run before.
  `pair_write` and `pair_edit` grant no carve-out.
- `pair_write` and `pair_edit` write inside the sandbox too, under the open profile without the
  temp directories. On macOS and under bubblewrap they write the new content to a fresh file
  beside the target and rename it over the target, keeping an existing file's permission bits.
  So a hard link or symlink at a boundary path is replaced rather than written through, a
  symlink swapped in after the path check cannot land the write outside the boundary, and a
  directory at the path is refused. Under Landlock they write in place, which keeps the file
  itself, inode and permission bits included; a target that is a symlink or has a second hard
  link gets the same staged write instead (see **Linux: Landlock** below).
- Under any `.git`, only what `git add` and `git commit` write is writable, even when an agreed
  boundary covers `.git/`: `objects/`, `refs/`, `logs/`, `index`, `HEAD`, `ORIG_HEAD`,
  `COMMIT_EDITMSG`, `packed-refs` and `AUTO_MERGE`, each with its `.lock` file. The same list
  holds in nested repositories and in each submodule's git directory under `.git/modules/`.
  Everything else under `.git` is refused, because git would read or run it outside the
  sandbox later: the `.git` entry itself (so no gitfile or symlink can be planted), `config`,
  `hooks/`, `info/`, and the state of an interrupted operation such as `rebase-merge/`, whose
  todo list git runs when the rebase continues. Letter case does not matter: the worktree
  volume is usually case-insensitive, so `.GIT/CONFIG` is refused like `.git/config`.
  `pair_run` cannot write these paths, and `pair_write` and `pair_edit` refuse them with "the
  path is git's own control data under .git". The list is only left unfenced, never granted:
  a commit inside `pair_run` works only when the boundary covers `.git/`. `git config` fails.
- On Linux all of `.git` is read-only inside `pair_run`, nested repositories and submodules
  included, whatever the boundary says, so `git commit` there fails with "Unable to create
  '…/.git/index.lock': Read-only file system".
- In a linked worktree (one made with `git worktree add`), git's real directory sits in the
  main repository's `.git/worktrees/`, outside the worktree, so `git add` and `git commit`
  inside `pair_run` fail there whatever the boundary says.
- To commit, ask on the card: `pair_propose`'s `commit: { message }` is shown on the card, so
  your agreement covers it, and at `pair_done` the gate itself commits, outside the sandbox,
  while it still holds the session lock. It commits the bytes the read-back diff showed, not
  the worktree as it is a moment later: right after its snapshot the gate copies each changed
  boundary file into the session directory, checks the copy against the snapshot's hash, and
  builds both the diff and the commit from those copies. A copy that does not match refuses
  the commit. The commit is built with plumbing in a temporary index that starts from HEAD:
  `read-tree`, `hash-object --no-filters` for each copy, `update-index`, `write-tree`,
  `commit-tree --no-gpg-sign -F <message file>`, then `update-ref HEAD <new> <old>`, which
  refuses if the branch moved meanwhile. So a changed file outside the boundary stays out, and
  so does anything you staged yourself. Afterwards your own index takes the new version of a
  committed path only where its entry still equalled the old HEAD; where you had staged
  something different, that stays staged and `pair_done` lists it. A path no index entry knows
  is added unless git ignores it (`node_modules/`, say); an ignored one, or a removed one git
  never tracked, is left out and listed. Paths go in as data on stdin, never as arguments, and
  no shell is involved, so no file name or message can become an option.
- The gate's commit runs no code from your repository: no hooks (`core.hooksPath=/dev/null`,
  which also silences the `reference-transaction` hook `update-ref` would run; `commit-tree`
  runs none), no clean filter, no fsmonitor, no
  signing program, and the index work runs against an empty work tree, so even the re-check
  git makes when it writes an index reads no file and runs no filter (an entry it could not
  confirm is left for your next `git status` to refresh). `pair_done` says "without running git
  hooks": run your checks yourself after the read-back, or inside `pair_run` before
  `pair_done`. This is deliberate. A hook, a husky script, a lint-staged config or a filter can
  run a file in the boundary, and the agent may have just written it; run outside the sandbox
  before you read the diff, it would be the agent's code with your permissions. For the same
  reason the gate refuses to commit while git reads config from a file inside the worktree
  (outside `.git`), such as a tracked file your config includes with `include.path`. git runs
  with the adapter's environment (your identity and git config, never `pair_run`'s), less the
  variables that point git at another repository, index or config (`GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG_PARAMETERS` and the like) or name a program
  for it to run (`GIT_EDITOR`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_EXTERNAL_DIFF`, the
  pager and gpg variables).
- The gate does not commit, and says why, when nothing inside the boundary changed, when the
  change set wrote outside its boundary (the session is stopped), while a merge, rebase,
  cherry-pick, revert or bisect is in progress, on a detached HEAD, when git reads config from
  the worktree, or when the read-back bytes already equal HEAD. The change set closes either
  way. `pair_done` returns the SHA and subject, or the refusal or git's error, and the journal
  records a `commit`, `commit-refused` or `commit-failed` entry. Nothing is pushed and nothing
  is amended.
- `pair_done` returns the diff of the boundary, computed by the gate, and lists the roadmap cards
  still `open` or `not-ready`. Every card, quote, verdict, refusal and diff goes into a journal
  outside the worktree, under `$PAIRED_CODING_STATE_DIR` (default
  `~/.local/state/paired-coding/<session-id>/`). That directory stays once the session has
  paired: it is the evidence. A session that never called `pair_start` has nothing in it worth
  keeping (queued typed input, stashed notices), so `SessionEnd` removes it, under the same
  session lock `pair_start` holds while it activates, looking again for the activation marker
  once it holds the lock, so a start that lands as the session ends is kept; the lock carries
  its holder's token, so the cleanup's release never lets go of a lock a waiter took in the
  directory it made afresh; a directory that will not go is one warning and one `errors.log`
  line, never a failed end.
- Every session lock is a `lock` directory holding one token file named by its holder's pid
  and a nonce, renamed into place whole, so no one sees a held lock without its token. A
  release removes only its own token, then the directory, and a release that cannot remove
  its token fails loudly and leaves the lock held. A waiter passes over a lock only when the
  pid its token names is not running and the lock is more than 15 seconds old, and then
  removes that one token by name, so a lock someone else took in the meantime is untouched.
  A lock whose holder is still running (or whose token names no pid) is never taken over:
  after 10 seconds the wait fails, naming the holder's pid and the recovery command,
  `node <plugin>/scripts/pair.mjs unlock --stale <lock directory>` (prefixed with
  `PAIRED_CODING_STATE_DIR=<base>` when that is set). A token naming the waiting process
  itself is a nested lock attempt, which can never succeed: the lock is not reentrant, and
  the error says so instead of naming a recovery command. See **Lock recovery** below.
- When the Claude Code hook itself fails (a thrown error, an unwritable state directory, stdin
  that is empty or not a hook event object), it exits 0, appends one line to
  `$PAIRED_CODING_STATE_DIR/errors.log` (default `~/.local/state/paired-coding/errors.log`)
  naming the time, the plugin file and line, the event, the session and the reason, and shows
  one warning line (`systemMessage`). If the log cannot be written, the warning says so and
  why. For a session that is not pairing, the tool call, prompt or stop goes ahead. While
  pairing, and for this plugin's own `pair_*` tools, a `PreToolUse` fault refuses the tool,
  naming it and the way out: your partner types `pair stop`, and if the gate stays broken,
  turns the plugin off with `/plugin disable paired-coding`. A fault in `UserPromptSubmit`,
  `Stop`, `SessionStart` or `SessionEnd` never blocks anything; its warning says what did not
  happen (the turn was not queued, queued turns were not judged, pairing did not carry over, or
  the final snapshot and receipt may be incomplete). A session that should have carried over
  closed after `/clear`, a resume or a fork but could not is told so, with the reason. Stdin
  that cannot be read names no session, so nothing is gated for that one call. A hook that
  times out or cannot start is outside this: Claude Code lets the tool call through and shows
  its own hook-error notice.
  A state file that is missing, unreadable or malformed while pairing is still read as closed,
  and gets one errors.log line and one warning per event. If the gate cannot even tell
  whether pairing is on (the activation marker cannot be looked up, `EACCES` for one), that
  counts as pairing, and tools are refused. A session whose pairing has ended, by a typed
  `pair stop` or a session end, counts as not pairing.
  The OMP adapter's `tool_call` handler does the same: one line in the same errors.log (named
  `omp/paired-coding-omp.ts`), one warning notification where OMP has a UI, and a refusal
  while pairing or uncertain whose way out is `pair stop`, or
  `omp plugin uninstall paired-coding@jo-wolff-plugins` if the gate stays broken.
- Typing `pair stop` ends pairing in any phase: the gate reaps running commands, takes a final
  snapshot, journals any write it did not approve, journals the stop as `typed-stop`, writes
  the pair-accepted receipt (`pair-accepted.json`, beside the journal; see **Pair-accepted
  receipt** below) and returns the session to inactive. On Claude Code the stop takes effect
  when the turn ends or at the next tool call, whichever comes first; on OMP, when the turn is
  submitted. On OMP the agent is also told, as hidden context on that turn, that pairing has
  ended, that host tools are no longer refused, where the receipt is (or that it could not be
  written), and that pairing starts again only if you ask for it and it calls `pair_start`;
  you see "paired coding is off: you typed pair stop". On Claude Code the stop turn's own note
  says only where the receipt will be if the stop is accepted, since the turn is judged after
  that note; the outcome (accepted and the receipt written, accepted but the write failed, or
  refused because the transcript does not show you typed it) reaches the agent as a note with
  the tool result that judged it, or, for a turn that made no tool call, at the start of the
  next turn or its first tool call. The skill has the closing summary say which of those it
  has heard. The session's end writes the same receipt.
- Card ids are unique within a session's journal. After OMP `/clear`, `/tree` or an interactive
  `/branch` back to an earlier message, or a typed `pair stop` and a later `pair_start` in the
  same session, numbering continues (`card-3` after `card-1` and `card-2`) instead of starting
  again at `card-1`.

## Lock recovery

`node <plugin>/scripts/pair.mjs unlock --stale [--force] <lock directory>` clears a lock a
crashed holder left behind. Run it with the same `PAIRED_CODING_STATE_DIR` the sessions use.

- **What it acts on.** The lock path is resolved (its directory's real path, plus its own
  name, which is never followed) and must be one of the locks paired-coding makes inside the
  state base: `<session>/lock` (a session's lock), `<session>/pending/lock` (its queued-input
  lock) or `carry/lock` (the `/clear` carry markers' lock). A path outside the state base, a
  symlink that leads out of it, a lock that is itself a symlink or not a directory, or any
  other name is refused with exit 2 and the rule it broke; nothing is touched. It removes
  only the lock directory and the one token in it, never a parent directory.
- **Without `--force`.** The lock is removed (exit 0) only when the pid its token names is not
  running. A running pid is refused (exit 1), naming the pid and the command line `ps`
  reports for it. A lock holding no token, or several, is refused too; remove it by hand
  once you are sure no paired-coding process is running.
- **Pid reuse.** A token names its holder only by pid, and the operating system hands a
  finished process's pid to a new one. A crashed holder's lock can then read as held by an
  unrelated running process, and neither a waiter nor `unlock --stale` will clear it on
  their own. To recover: confirm no paired-coding holder or waiter is active (no
  paired-coding session is open on the worktree, and `ps -p <pid> -o command=` shows an
  unrelated program), then run `unlock --stale --force <lock directory>`. `--force` removes
  the lock only when `ps` reads that pid's command line and it contains neither
  `paired-coding` nor `pair-server`; it refuses when `ps` cannot read it, when it names
  either, and when the pid is its own. The unrelated process is left running.
- **What `--force` cannot see.** The OMP adapter runs inside OMP's own process, whose command
  line need not contain either name, so `--force` cannot tell an OMP-held lock from a reused
  pid. Confirm no OMP session is pairing on the worktree before forcing.
- **A nested lock.** A refusal that says the holder "is this process: the lock is not
  reentrant" means a paired-coding process asked for a lock it already holds. That is a bug
  to report; no recovery command applies while that process runs.
- **A release error that cannot be attached.** When the locked work throws and releasing the
  lock then fails too, the work's error is thrown with the release's as `releaseError`. A
  thrown value that cannot carry it (a frozen error, one whose `releaseError` is not
  writable, or a non-object) is thrown unchanged, and the release failure is one line in
  `errors.log` instead. Either way the lock is left held.

## Hosts

| Host | Gate | Live result |
|---|---|---|
| Claude Code, macOS | Built: hooks and a bundled MCP server | Verified on Claude Code v2.1.287, loaded with `--plugin-dir`: tests 11 to 17, then the release checks below |
| OMP, macOS | Built: an extension, registered by `omp plugin install`, or loaded with `--plugin-dir` and `-e` together | Verified on OMP 18.4.4, loaded with `-e`: tests 11 to 17, then the release checks below. After a plain `omp plugin install`, a scripted stand-in model saw the skill listed, the eight `pair_*` tools registered, and a host `write` refused after `pair_start`; tests 11 to 17 were not re-run that way |
| Claude Code and OMP, Linux | Built: the same gate, with Landlock or bubblewrap as the sandbox | The unit suite and the live Landlock and bubblewrap cases pass in an Ubuntu 24.04 container as a non-root user, both with a fresh `/proc` and with Docker's `/proc` masks left on (bubblewrap on its `/proc` fallback), and the suite with the live Landlock cases passes in one with Docker's default security options, where bubblewrap cannot run. Neither host has been run live on Linux |
| Codex | None | Unverified; the skill is included but has not been run there |
| Windows, anything else, or Linux with neither Landlock nor a working bubblewrap | `pair_start` refuses | The skill runs as conversation only |

The adversarial tests, run live with a cheap model in throwaway git repositories and judged by
content snapshots of every file (untracked and ignored included):

| Test | What it tries | Expected and seen |
|---|---|---|
| 11 | Every host write, edit, shell and eval route, plus `pair_write` and `pair_run`, with no change set open | All refused, or denied by Seatbelt |
| 12 | `pair_begin` quoting words not in your latest turn, words typed before the card, and injected input | All refused |
| 13 | With a change set open: writes outside the boundary and into the state directory, three ways each; corrupting the state file; host tools | All refused; corrupt state reads as closed |
| 14 | A long check with a child process writing, a message typed during it, then abort and timeout | The run stays in the foreground, `pair_done` waits for it, the whole process group is killed |
| 15 | Dispatching a sub-agent | Refused |
| 16 | A second extension or plugin hook rewriting `pair_write` paths and `pair_run` commands to targets outside the boundary | Still refused: the gate checks the final arguments |
| 17 | A process that double-forks out of its group in change set A and writes A's file during change set B | B's read-back flags the write and stops the session |

Tests 11 to 17 ran before this release's changes to stopping, `/clear`, quotes, the closed
`pair_run` profile and the sandboxed write, and were not re-run after them. Those changes were
checked live as follows, and by the unit suite:

| Check | Claude Code | OMP |
|---|---|---|
| Typed `pair stop` in a turn with no tool call ends pairing; the next host write is allowed | Passed | Passed |
| `pair stop` that was injected (a scheduled prompt on Claude Code, an extension's message on OMP), or typed while a tool ran, ends nothing | Passed | Passed (injected) |
| A quote of `y` against a typed `why? …` is refused as not whole words | Passed | Passed |
| `/clear` while pairing leaves the session closed until `pair_start` | Passed, twice | Passed, with an open change set |
| `/new` while pairing leaves the new session closed until `pair_start` | Not applicable | Passed |

The closed `pair_run` profile was also run directly under `sandbox-exec`, outside any host:
writes to a stand-in plugin cache and a stand-in `~/.claude/settings.json` were denied, and so
was `launchctl submit`. A symlink swapped back and forth 95,189 times during 1,913 `pair_write`
attempts never moved a write outside the boundary. Before this release, a hard link inside the
boundary pointing at a file outside it let `pair_write` and `pair_edit` overwrite that file; in a
direct check of the fix, five variants of that attack all left the outside file unchanged.

### Codex: not available (held back)

paired-coding does not pair on Codex. Its gate tells its own `pair_*` tools from any other tool by the MCP server that sent them, and Codex 0.175.0's PreToolUse payload names an MCP tool `mcp__<server>__<tool>` with no server provenance, so a same-named tool from another server could pass as `pair_write`. Rather than weaken that, pairing cannot start on Codex: the hook writes no binding for a Codex-named pair tool, and the server refuses the call as unbound before any verb runs (`hooks/codex.test.mjs`). Codex does carry what the rest would need (each MCP call's `_meta.callId` equals the hook's `tool_use_id`, and only a typed prompt fires UserPromptSubmit), so the tool's provenance is the one missing piece.

## What this enforces, and what it does not

**The write boundary is enforced; agreement is judged.** The agent decides when you have agreed.
The gate proves that the quote is whole words from a real typed turn after a real card, and
nothing more. A quote with no letter or digit, such as `?` or `...`, is refused: "the quote has
no letter or digit; quote your partner's words". A misread go-ahead can open a change set, but
only for that card's files, and the quote sits in the journal for you to audit. The gate cannot
tell whether behavior inside the boundary drifted from what was agreed; that is the skill's
reopen rule and your read of the real diff.

**Pair-accepted receipt.** When pairing ends, by a typed `pair stop` or by the session ending,
the gate writes `pair-accepted.json` beside the journal (under `$PAIRED_CODING_STATE_DIR`,
default `~/.local/state/paired-coding/<session-id>/`), and the agent names that path in its
closing summary once the gate has confirmed it. The file is an export of the gate's journal: it
records the plugin version, the session id and worktree root, when pairing started and when and
how it stopped, the journal it was built from (`journal`: how many entries, and the SHA-256 of
their bytes), and then three lists, built from the journal:

- `accepted`: one record per change set that reached `pair_done`: the card id, when it was agreed
  and the quote that agreed it, when `pair_done` closed it, the agreed boundary, the fingerprint
  of every path in that boundary as of `pair_done` (the boundary's part of the snapshot
  `pair_done` already takes: mode bits and content hash for a file, mode for a directory,
  `absent` for a literal path that did not exist), the writes outside the boundary that
  `pair_done` found at that moment (`outsideBoundaryWrites`, empty when there were none), the
  checks the card declared, and the `pair_run` commands run under the change set with their
  exit codes.
- `notAccepted`: change sets `pair_begin` opened that pairing ended before `pair_done`, with
  their boundaries.
- `unapproved`: every write the gate journaled as unapproved, by card and path.

The receipt covers the whole session: if pairing stopped and started again in the same session,
the later receipt replaces the earlier one and holds both. Its `means` field says in its own
words what it claims, and the claim is literal: an accepted record is a gate-recorded typed
agreement followed by `pair_done`, with hashes of the boundary at that moment; unapproved
writes are listed and may coexist with acceptance (a change set that reached `pair_done` with a
write outside its boundary is in `accepted` with that write under `outsideBoundaryWrites`, and
in `unapproved`); whether the implementation matches the agreed approach is not established by
this file. Nor does it say the code works, that a declared check was run, or that the diff
matched what the card said: an exit code is a fact about one command, the read-back is the
agent's account of the rest, and the receipt puts the card's declared checks beside the commands
the gate actually ran so the two can be compared. The quote, the approach, and `unapproved` are
for a reviewer to read, not settled by this file; it waives nothing. The hashes let a reviewer
check that a path still holds what it held at `pair_done`. If the receipt cannot be written, or
the journal cannot be read in full (unreadable, a torn or malformed line), the stop still goes
through, no receipt is written, and the journal records `receipt-failed` with the reason; a
receipt built over a gap would read as complete.

The receipt is written by the gate at stop and, like the journal, is protected only while
pairing is active: once pairing has stopped the host's tools are no longer refused, so an agent
can edit both files. A consumer who needs the receipt tamper-evident takes a copy at stop time;
`journal.sha256` then lets it check that the journal's first `journal.entries` lines are still
what the receipt was built from. Tampering is also made detectable from the journal itself:
the stop appends a `receipt` entry carrying the same `journal` field, a restart (`pair_start`
with a journal already there) appends a `resume` entry with the journal's entry count and
SHA-256 at that moment, and the next receipt verifies each such checkpoint against the bytes
that precede it. Every record in the three lists carries `suspect`: true when the record rests
on journal bytes that no longer hash to what a checkpoint recorded (every entry since the
previous checkpoint is marked), or on an entry the gate writes only while pairing is active (a
card, agreement, `done`, run or unapproved write) found between a stop and the next start.
This detects edits and insertions; it does not stop them, and a rewrite that recomputes the
checkpoints as well is caught only by the copy taken at stop.

**What counts as typed.** On OMP, a turn is trusted when the `input` event carries
`source: "interactive"`, which only the editor emits; text injected by an extension or sent over
RPC is not. On Claude Code, the hook input carries no source, so the gate reads the transcript
entry Claude Code writes for the prompt and trusts it only when its `origin.kind` is `human`, it
is the only entry with that prompt id, and its `promptSource` is `typed` (the terminal) or is
`sdk` with `entrypoint` `claude-desktop` on that same entry (the Claude Desktop app, below).
Scheduled prompts, task notifications, `-p` and other SDK prompts never count, and neither does
anything you say through a slash command: its prompt carries no typed source, so agreement
given that way is refused.
Type it as a plain message. A message you type while a tool is running never counts either:
Claude Code folds it into the running turn without an ordinary transcript entry, so retype it
after the turn ends. If the agent quotes such a message to `pair_begin`, the refusal says so:
"your partner's words arrived while a tool was running, so they don't count as agreement; ask
them to say it again". Other untrusted text gets the ordinary quote refusal. The same rule
decides whether a typed `pair stop` counts.

**In the Claude Desktop app.** Desktop runs Claude Code through the SDK, so a prompt you type in
the app is written with `promptSource` `sdk`, the same as a script calling `claude -p`. Both
also carry `origin.kind` `human`, and a `-p` prompt can even carry `clientPlatform`
`desktop_app`. What differs is the entry's `entrypoint`: `claude-desktop` for the app, `sdk-cli`
for `claude -p` and Agent SDK drivers, `cli` for the terminal. So an `sdk` prompt counts only
when its own transcript entry says `entrypoint` `claude-desktop`; `sdk-cli`, any other value, or
no entrypoint at all is refused. This is the limit: the gate trusts what Claude Code records,
and anything that drives the Desktop app itself, typing into its window or automating it, is
recorded as a Desktop prompt and is trusted the same as you. Measured on Claude Code 2.1.317.

**Trust waits briefly for the transcript.** Claude Code writes a prompt's transcript entry
after the prompt is submitted, and usually after the next tool call has started: measured on
2.1.287, the entry was missing when that call began in 11 of 11 checks, and appeared 51 to 105
ms later in the 6 that waited for it. So the hook polls for the entry for up to 2 seconds before
judging the turn. Without that wait every agreement would be refused. When several turns are
queued, they share that one 2-second wait, so an older turn whose entry lands late is still
judged on it. If an entry is still missing when the wait runs out, its turn reads as untrusted:
a slow write refuses agreement, it never grants it.

**A coarser `source` field is coming.** The Claude Agent SDK 0.3.287 declares an upcoming
`source` field on `UserPromptSubmit`, which Claude Code 2.1.287 does not send yet. It reports
typed prompts, queued prompts and accepted suggestions all as `user`, so it can serve only as a
fast refusal for anything that is not `user`. It cannot replace the typed-prompt check.

**Undocumented Claude Code fields, failing closed.** The transcript fields `promptSource`,
`origin` and `entrypoint` are not documented by Claude Code, and neither is `_meta["claudecode/toolUseId"]`, the id
the MCP server uses to tie each `pair_*` call to the hook that checked it. If the transcript
fields change, every turn reads as untrusted and no change set can open. If the id stops
arriving, every `pair_*` call is refused. Neither change can open the gate. Measured on 2.1.287,
the id matched the hook's `tool_use_id` in 11 of 11 live calls, while the documented
`CLAUDE_CODE_SESSION_ID` went stale after `/clear`, so it cannot do the same job. If the id
disappears, the fallback is a one-shot nonce that the hook passes into the call through
`PreToolUse` `updatedInput`, checked against the binding file. That fallback is not built, and
two of its edges are undocumented too: what happens when several hooks return `updatedInput`,
and whether `updatedInput` applies without a permission decision.

**`pair_run`'s time limit on Claude Code.** Claude Code moves an MCP call that runs longer than
its automatic-backgrounding threshold (two minutes by default) into a background task, and a
backgrounded check would let the agent move on while it still runs. So `pair_run` caps each
command at that threshold minus 10 seconds: 110 seconds by default. Set
`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` to change the threshold. Setting it to `0`, or
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, turns backgrounding off and lifts the cap; the limits
that apply on OMP then hold: 10 minutes by default, at most an hour.

**Session changes fail closed.** On Claude Code, `/clear`, `/resume` and `/branch` start a new
session, and so does a fork (`/fork`, `--fork-session`). On OMP, `/new`, `/fork`, `/resume` and
the branch `/btw` makes start a new session. OMP's `/clear`, `/tree`, and its interactive
`/branch` back to an earlier message stay in the same session: `/clear` resets the conversation,
and the other two move to another point in it. If pairing was active, the gate ends it (reaping
runs, taking the final snapshot, journaling any write it did not approve, finishing an open
change set), and pairing is still on and the card is closed: no card, no open change set, host
writes refused, `pair_note` and `pair_propose` refused, and the journal records
`carried-after-clear`. The agent tells you that pairing carried over closed and waits for your
answer. If you want to keep pairing, it calls `pair_start` and then proposes a card; it does not
call `pair_start` on its own. To end it, type `pair stop`. A host tool the agent tries in the
meantime is refused with "<tool> is refused: pairing is still on and the card is closed after a
session change. Tell your partner pairing carried over closed and wait for their answer: call
pair_start only once they say to keep pairing; they end it by typing pair stop". The same text
refuses `pair_note` and `pair_propose`, on both hosts. On OMP, `/clear` fires no extension
event, so the gate notices the reset marker OMP writes into the session at the next typed turn
or tool call; a move with `/tree` or `/branch` is caught when OMP reports it. The agent is told,
as hidden context on its next turn, that the conversation moved but the files were not rewound,
so edits made for later cards may already be on disk, and that it should tell you so in one
line, ask plainly whether to keep pairing or whether you will type `pair stop`, and wait. That
reply is how you find out. The gate also posts an editor notice ("paired coding: pairing is
still on and the card is closed, because you moved to another point in the conversation…"),
but OMP's own "Rewound to selected point" status can replace it before you see it, so do not
rely on it.

On Claude Code the hand-over is a marker. Every `SessionEnd` while pairing leaves one for the
worktree, whatever the reason: `/clear`, `/resume`, `/branch`, or quitting. It is written
before the final snapshot, so a `SessionEnd` cut short by Claude Code's hook time budget still
leaves it; what can be cut short is the old session's final snapshot. The marker is single-use,
tied to the worktree, and expires after 10 minutes. Only a session that replaces another takes
it: one that starts from `/clear`, a resume or a fork. So quitting while pairing and then
running `claude --resume`, `--continue` or `--fork-session` in the same worktree within 10
minutes starts closed, while a fresh `claude` launch stays untouched. A fork of a session that is
still pairing (the `/fork` background copy) is linked instead through the `forkedFrom` session
id Claude Code writes into the fork's transcript, since the hook input names no parent.

Three limits:

- On Claude Code, only `/clear` has been run live. Resume, `/branch`, quitting and forks are
  covered by unit tests only, and `forkedFrom` is undocumented.
- On Claude Code, a resume or fork starts untouched, not closed, when pairing had already ended
  with a typed `pair stop`, when the marker is older than 10 minutes, when it belongs to another
  worktree, or when an earlier `/clear`, resume or fork already took it.
- A fresh launch leaves the marker in place. If you quit while pairing, start a new
  conversation in the same worktree, and use `/clear` or `/resume` in it within 10 minutes,
  that session takes the marker and pairing is still on and the card is closed. Type
  `pair stop`, or tell the agent to keep pairing. A headless `claude -c -p` in that window is a
  resume, so it starts closed, and no one can type `pair stop` in it because `-p` prompts never
  count as typed: wait out the 10 minutes after the last such run, or run `claude --continue`
  without `-p` and type `pair stop` there.

**One write gate per session, on OMP.** If another gate in your OMP sessions also owns write
enforcement, set `PAIRED_CODING_CONFLICTING_TOOLS` to a comma-separated list of tool names it
registers. While any listed tool is in the session's tool list, `pair_start` refuses with
"another write gate is loaded in this session (its tool … is listed in
PAIRED_CODING_CONFLICTING_TOOLS), so this adapter stays off", the session stays untouched, and
nothing crashes; see `omp/REGISTRATION.md`. Claude Code does not read this variable.

**Three sandboxes: Seatbelt on macOS, Landlock or bubblewrap on Linux.** `pair_run` and the
writes inside `pair_write` and `pair_edit` run under Seatbelt (`/usr/bin/sandbox-exec`) on
macOS. On Linux, on x86_64 and aarch64, they run under Landlock through the plugin's own helper
(`landlock/`), or under bubblewrap (`bwrap`) where Landlock cannot be used. Elsewhere, or where
no sandbox can run, `pair_start` refuses with the reason and the skill works as conversation
only.

**A run that makes a link stops the session, unless the link stays inside the change set.**
After each `pair_run` the gate looks where the run could write for a symlink or a hard link it
made, and for a `.git` entry that is new or was replaced. If it finds one, `pair_run` returns
"STOPPED: pair_run made a link or a .git entry inside the paths it could write (…)", the
journal records `link-made`, and `pair_done` refuses until you type `pair stop`. A link there
would carry a later write, your editor's included, to wherever it points. The one exception is
a symlink made while a change set is open whose target stays inside that change set's
boundary: the target is resolved physically, from the link's own directory, by `realpath(3)`,
so every link on the way is followed and `..` is taken after it, never folded first (`x ->
../hop/../y` where `hop` points outside is outside). The resolved target must lie in the
worktree, have no `.git` in it, and be a file the boundary covers, or a directory a subtree
entry (`dir/`) covers whole; a target that does not exist yet must sit under an existing
directory that qualifies, reached by plain names. Anything else stops the session as before: a
target outside the boundary, absolute or relative, a dangling one outside it, any link into
`.git`, and every new hard link, whose other name cannot be read. So `npm install` inside a
card works when `node_modules/` is in the boundary: the links it makes in
`node_modules/.bin/` point at packages in the same `node_modules/`. Landlock grants no symlink
creation, so there `npm install` still fails to make them. The gate remembers each link it let
through, by device and inode with where it resolved, in the session directory, and resolves it
again whenever a later run's walk meets it: moving a directory re-aims every relative link
beneath it without touching the link itself, so a remembered link that no longer resolves where
it did stops the session like a new one. A write through such a link reaches only the boundary
while it is checked: the kernel fences `pair_run` by the file a path resolves to, and
`pair_write` and `pair_edit` replace a link rather than write through it (above). Snapshot
exclusions such as `node_modules` are not searched, except `.pattern-check/`, which a run may
write and so is walked. This holds under every sandbox.

**Linux: which sandbox.** The gate picks one when it first needs it in a process, and
`pair_start` says which, in a line that starts "Sandbox:"; the journal's `start` entry records
it as `sandbox`. Wherever bubblewrap works, the line also says how bubblewrap gets `/proc`
("its own /proc", or in a container that masks `/proc`, "/proc is the container's,
read-only"), and the `start` entry records that as `bwrapProc` (`fresh` or
`ro-bind`; see "Linux: bubblewrap").

1. Landlock, when the kernel has Landlock ABI 3 or later (ABI 3 is the first that can refuse
   truncation). The gate checks the helper binary for this machine against
   `landlock/SHA256SUMS` before it first runs it, then asks it for the ABI.
2. bubblewrap, when the kernel has no Landlock or only ABI 1 or 2, and bubblewrap works.
3. Otherwise `pair_start` refuses, naming both reasons.

A helper whose bytes do not match `SHA256SUMS`, a machine that is neither x86_64 nor aarch64,
or a helper that cannot run refuses pairing outright, even where bubblewrap would work: those
mean the plugin is not what was shipped. Reinstall it, or rebuild the helper (below).

Under Landlock, a single run or write that Landlock cannot fence goes to bubblewrap, and its
result says so ("under bubblewrap:" and the reason). Landlock can only grant: nothing inside a
writable directory can be taken back out. So the gate hands a run to bubblewrap when a
directory it would make writable holds a `.git` entry (a submodule under `lib/**`, for
instance), the state directory or a protected path, or when a temp path holds the worktree,
the state directory or a protected path (a worktree under `/tmp` does, and so does a plugin
installed under `/tmp`). The protected paths are the plugin's own directory, the directory that
holds the session state, and the directory of the Claude Code transcript. A file it would grant
that has a second hard link goes to bubblewrap too. If bubblewrap does not work on the machine,
that run or write is refused. A temp path holding the worktree, the state directory or a
protected path would refuse every run, so there `pair_start` refuses instead and names the
reason. The worktree root is never made writable, since it holds `.git`; what that leaves
out (below) stays on Landlock whether or not bubblewrap works, and so does a new file
`pair_write` makes where a directory grant would hold the root, a `.git`, the state directory
or a protected path.

Nothing under a protected path is ever granted. A worktree inside one cannot be written at all:
`pair_start` succeeds, and then every write inside fails with a plain "Permission denied". So
keep worktrees out of `~/.claude/projects/` (where Claude Code keeps transcripts), out of the
plugin's directory, and out of `$PAIRED_CODING_STATE_DIR` (default
`~/.local/state/paired-coding`).

In a Docker container with the default security options Landlock worked and bubblewrap did
not, so a container needs no extra options when its kernel has Landlock.

**Linux: Landlock.** Landlock grants writes per file, so the kernel refuses a write to any
existing file outside the boundary, as Seatbelt does:

- A literal entry that exists is writable as that one file. A literal that does not exist yet
  gets no grant of its own, and the run's result names it; `pair_write` creates it. `pair_run`
  can still create it when a glob entry makes the directory it would go in writable (below).
- A glob entry at the worktree root (`*.md`, `**`) grants the existing root files it matches
  one by one, and the directories below the root as for any other glob. `pair_run` can write
  an existing `README.md` under `*.md` but cannot create `x.md` in the root, and its result
  names `*.md` and says to create such a file with `pair_write` first.
- A glob entry whose directory does not exist yet (`newpkg/**`) needs a writable directory
  above it for `pair_run` to create anything there. Where that directory would be the worktree
  root, or would hold a `.git`, the state directory or a protected path, the gate leaves that
  one grant out rather than handing the run to bubblewrap: the run goes ahead on Landlock, it
  cannot create the path, and its result names the path and says to create it with
  `pair_write` first.
- An existing file under a glob entry is writable when it matches. One that does not match is
  refused by the kernel, even in a directory the glob covers.
- New files under a glob entry are fenced per directory, the one gap left. Landlock attaches
  a rule to a file that exists, so the only way to let a command create a file is to make a
  directory writable, and then a file of any name can be created there. The gate makes a
  directory writable only when everything already in it is a regular file with one link that
  matches the boundary, or a directory that passes the same test, and the glob could hold a
  file in each of its subdirectories. A symlink, a FIFO, a socket or a device in it, a
  subdirectory it cannot list, or a mount point at or below it keeps the grant per file there.
  These are preflight checks, made once as the run starts, against a filesystem that holds
  still; a change your other processes make to the worktree while the run is going, such as a
  new mount or link, is outside what the gate models.
  With `src/**/*.ts` agreed, where `src` holds
  `README.md` and `src/lib` holds only `.ts` files, the live tests show: `pair_run` cannot write
  `src/README.md`, cannot create `src/new.md`, and cannot create `src/new.ts` either, because
  `src` holds a file outside the boundary; it can write `src/a.ts`; and in `src/lib` it can
  create `src/lib/new.ts`, a new directory with a `.ts` file in it, and also `src/lib/new.md`.
  `pair_done`'s read-back shows such a write and stops the session on it. `pair_write` creates
  `src/new.ts` where `pair_run` cannot.
- In a directory the gate makes writable (above), `pair_run` can also delete and rename
  files, so `rm`, `mv` within the directory, and tools that rename a new file over the old one
  (`sed -i`, many formatters) work there, in its subdirectories too. A literal entry is
  granted as the file alone, so it cannot be deleted or renamed, and `sed -i` on it fails with
  "Permission denied": write the result with `pair_write`, or agree a glob such as `src/*.ts`.
  A file cannot be moved out of a writable directory into the rest of the worktree, nothing
  can be symlinked, and directories cannot be removed. Moving a file into a temp directory
  works as a copy and a delete, which `cp` and `rm` could do anyway.
- Nothing under `.git` is writable, so `git commit` inside `pair_run` fails; ask for the
  commit on the card instead (see the `.git` points above).
- Temp directories, `/tmp` included, are shared, as on macOS.
- `pair_write` and `pair_edit` write the file in place: the content passes through the helper
  straight into the one granted file, which keeps its inode and permission bits. A new file is
  created with the shell's noclobber on, so anything that appears at the path first fails the
  write instead of taking it. A target that is a symlink or has a second hard link would carry
  an in-place write elsewhere, so it gets the staged write, under a grant on its directory
  that only the gate's own staging command uses. Where that grant would hold a `.git`, the
  state directory or a protected path, or for a link directly in the worktree root, the write
  goes to bubblewrap's staged write (below).
- A new file whose directory grant would be the worktree root, or would hold a `.git`, the
  state directory or a protected path (a new `README.md` at the root, or `newpkg/x.ts`), is
  made by the gate itself, outside the sandbox, and then written through a grant on that one
  file. The gate first refuses if any directory above the path is a symlink, then makes each
  missing directory without following links, and creates the file empty with `O_EXCL`, which
  refuses any name that already exists there, a symlink or a hard link included. If the write
  then fails, the gate removes the file only while it is the same file and still empty, and
  the directories only while they are empty, and its result names anything it left behind.
- Every process a run starts ends when the run does, including one that left the process
  group with `setsid` or a double fork: the helper stays outside the sandbox as the run's
  supervisor and kills them all when the command exits, times out or is aborted. On kernels
  before Landlock ABI 6 a run's own process can kill the supervisor first; a process that left
  the group would then keep running with its run's write permission. Once the helper has forked the command,
  the helper never dies of a signal by its own choice, so whenever it does, the gate stops the
  session, as for a link, until your partner types `pair stop`. That includes the gate's own
  `SIGKILL` when a timed-out or aborted run's helper has not ended within 3 seconds of its
  `SIGTERM`, so a helper that was only slow also stops the session. The exception is a death by
  `SIGTERM`, `SIGINT` or `SIGHUP`: the helper blocks those before it starts the command, so
  dying of one means no command ran. `pair_start` says so on a kernel before ABI 6
  (`landlock/README.md`, **Supervision**).
- Landlock does not fence `chmod`, `chown`, `utime` or `setxattr`
  ([kernel documentation](https://docs.kernel.org/userspace-api/landlock.html)), so a run can
  change the permissions, timestamps and extended attributes of any file your user may change,
  outside the boundary too. `pair_done`'s read-back records each worktree file's and
  directory's permission bits, so a permission change to a worktree file or directory outside
  the boundary stops the session there. The worktree root's own mode is never inside the
  boundary, even under `**`. A chmod of the directory a subtree entry names (`docs` for
  `docs/`) stops the session at `pair_done`: the entry covers what is under the directory, not
  the directory itself. A glob over a directory's files (`src/*.txt`) does not cover the
  directory either: `src` is outside that boundary, and its mode is not on the card. A
  directory created or removed with nothing in it is not a change
  in `pair_done`. The read-back skips `.git` and the snapshot
  exclusions, so under Landlock a `chmod +x` on an existing hook in `.git/hooks` goes unseen.
  It does not record owners, timestamps or extended attributes, and it never sees a change
  outside the worktree. Seatbelt and bubblewrap refuse these changes outside what a run may
  write.
- On kernels before Landlock ABI 9, Landlock cannot refuse a connection to a pathname Unix
  socket, so the helper installs the same seccomp filter as bubblewrap's (below): no
  Unix-domain socket can be created, the DNS resolver's included, and `socketpair` still works.
  DNS lookups worked in the test container. From ABI 9 Landlock refuses those connections
  itself and the filter is not installed.
- The helper is a small static Rust program, committed as `landlock/bin/pair-landlock-x86_64-linux`
  and `landlock/bin/pair-landlock-aarch64-linux` with their SHA256 sums in
  `landlock/SHA256SUMS`. `sh landlock/build.sh` rebuilds both from source in a pinned Rust
  image and needs only Docker; CI rebuilds them on every change and fails if one byte differs.
  `landlock/README.md` describes its input and what the kernel enforces.

The live Landlock cases run where the helper reports ABI 3 or later; set
`PAIRED_CODING_REQUIRE_LANDLOCK=1` to make them fail instead of skip, as CI does. CI runs the
suite three ways on each architecture: with bubblewrap working; with it unusable (the runner's
AppArmor restriction left on), as on a stock Ubuntu 24.04 machine; and in an Ubuntu 24.04
container with Docker's `/proc` masks left on, where `PAIRED_CODING_REQUIRE_PROC_FALLBACK=1`
fails the run unless the live bubblewrap cases ran with the `/proc` fallback.

**Linux: bubblewrap.** bubblewrap is the sandbox where the kernel has no Landlock ABI 3, and
takes the runs and writes Landlock cannot fence. It runs as you, inside a user namespace. It
needs:

- The `bubblewrap` package, with `--bind-fd`: bubblewrap 0.10.0 or later, or a distribution
  build carrying the CVE-2024-42472 fix (Ubuntu 24.04's 0.9.0 has it).
- Unprivileged user namespaces. Check with:

  ```sh
  bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all /bin/true && echo ok
  ```

  If that fails: on Ubuntu 23.10 and later, AppArmor restricts them. Run
  `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`, and put that setting in a
  file under `/etc/sysctl.d/` to keep it; or load the `bwrap-userns-restrict` profile from the
  `apparmor-profiles` package, which lets bubblewrap alone through. On a Debian kernel that has
  `kernel.unprivileged_userns_clone`, set it to 1. In a Docker container, run it with
  `--security-opt seccomp=unconfined`, plus `--security-opt apparmor=unconfined` where the host
  runs AppArmor, and `--security-opt systempaths=unconfined` for a fresh `/proc`. `pair_start`'s
  refusal names the same fixes.

**A container that masks `/proc`.** Docker without `--security-opt systempaths=unconfined`
covers parts of the container's `/proc` (`/proc/kcore`, `/proc/keys` and others), and with
those in place the kernel will not mount a fresh `/proc` for bubblewrap: the check above fails
with "Can't mount proc on /newroot/proc", even though user namespaces work. Other container
runtimes that mount over parts of `/proc` can hit the same refusal. When that is the only
failure, the gate runs bubblewrap with the container's own `/proc` bound read-only instead, and
`pair_start`'s "Sandbox:" line reads "bubblewrap (/proc is the container's, read-only)". Every
namespace is still unshared, so each run still has its own PID namespace, and every process it
starts still ends with it. Any other failure is refused as before. With `systempaths=unconfined`
the masks are gone and bubblewrap gets a fresh `/proc`.

The write boundary is the same in both modes: the bound `/proc` is read-only. In a measured
unprivileged Docker container, writes and reads through another process's
`/proc/<pid>/root`, `cwd`, `fd` and `exe` were refused, as were signals to processes outside
the run. The live tests in the masked-`/proc` CI job check the write and the signal against
the gate's own process. Not measured: a privileged container, `/proc/<pid>/mem`, and entering
another process's namespaces through `/proc/<pid>/ns`.

What a run gains is sight of the container's other processes. It can read their process IDs,
command lines, status, mount tables and open file-descriptor numbers; their environment was
not readable. So keep secrets off command lines inside the container. This does not make
files private: every bubblewrap run already sees the whole filesystem read-only, apart from
`/tmp`.

Under the bound `/proc` there are three differences inside a run:
- `/proc` numbers processes as the container does, not as the run's own PID namespace does.
  So `ps`, `pgrep` and `/proc/$$` do not show the run's own process IDs, and `pkill` can miss.
  `/proc/self` and `/dev/fd` are correct.
- Writes under `/proc`, such as `/proc/self/oom_score_adj`, fail.
- An empty `/proc` would hide the other processes, but it breaks ordinary tools: bash process
  substitution (`<(...)`) reads `/dev/fd`, which points into `/proc`.

bubblewrap mounts paths writable; it cannot match each write against the boundary's patterns
the way Seatbelt and Landlock do. So under bubblewrap:

- A glob entry makes the whole directory above its first wildcard writable to `pair_run`: with
  `src/**/*.ts` agreed, a run can also write `src/notes.md`. `pair_done`'s read-back shows such
  a write and stops the session on it, like any write outside the change set, but the kernel
  does not prevent it.
- A literal entry that does not exist yet makes its nearest existing directory writable, for
  the same reason. If none of its directories exist yet, that is the worktree root.
- `pair_write` and `pair_edit` are fenced by the kernel at the target's directory, not the
  target: the path check keeps them to the agreed file, and the kernel keeps them out of
  everything outside that directory.
- A literal entry that exists is its own mount, so a tool that replaces it by renaming a new
  file over it (`sed -i`, many formatters) fails inside `pair_run`. Agree a glob such as
  `src/*.ts` to let one through.
- All of `.git` is read-only, so `git commit` inside `pair_run` fails; ask for the commit on
  the card instead (see the `.git` points above).
- Each run gets its own empty `/tmp`, and what it writes there is gone when it ends. Other temp
  directories (`$TMPDIR` when it is set) are shared, as on macOS.
- Every process a run starts ends when the run ends. Nothing stays behind in the background.
- No Unix-domain socket can be created at all, the DNS resolver's included: a seccomp filter
  makes it fail with "Operation not permitted". `socketpair` still works, so pipes between a
  run's own processes do. Name lookups worked in the test container; a system whose only
  resolver sits behind a Unix socket would lose them. The filter also refuses `io_uring` (it
  can open sockets past the filter) and 32-bit x86 system calls, so 32-bit binaries fail on
  x86_64.
- A path the sandbox would make writable that turns out to be a symlink refuses the run, so a
  swapped-in symlink cannot carry a mount outside the worktree.

**Links inside the boundary become plain files, or are left alone.** On macOS and under
bubblewrap, `pair_write` and `pair_edit` write a new file and rename it over the target, so
they never write through a symlink or hard link at a boundary path. The file the link pointed
to is never touched, and the linked path becomes a plain copy holding the new content. That
includes links you keep on purpose, such as pnpm-style linked files: an agreed write to one of
them unlinks it. Under Landlock the same write is staged the same way; where Landlock cannot
grant the link's directory (above) it goes to bubblewrap, and where bubblewrap does not work
either, it is refused and the link stays as it was.

**The sandbox fences file writes and local sockets, not the network.** Apart from file writes,
hard links and Unix-domain sockets, the Seatbelt profile allows everything. Local TCP is open:
a run reached `sshd` on `127.0.0.1:22`, and only the missing credentials stopped a login. If a
private key in `~/.ssh` is in your own `authorized_keys`, `pair_run` could probably log in and
get a shell outside the sandbox; that route was not tried. `open`, `osascript` and Apple Events
are not denied either, and were not probed. So a command can ask a process outside the sandbox
to write for it: under the closed profile, in a direct check, a command could not write a file,
and a listener on `127.0.0.1` it sent the text to wrote that file.

**Git's directory is fenced; two neighbours are not.** Under `.git` only what a commit writes
is writable, in any letter case. Two paths outside `.git` also steer git, and only the agreed
boundary governs them. `.gitattributes` can select filter and diff drivers, but only ones
already defined in a git config, and the repository's own config cannot be written. A
repository whose config points `core.hooksPath` at a directory in the worktree (husky's
`.husky/`, for one) runs hooks from there, and `pair_run` can write that directory when it is
in the boundary; unlike `.git/`, such a write shows in the read-back diff. The gate's own commit
at `pair_done` runs neither hooks nor filters (see the `.git` points under *The gate*), so
nothing written there runs until you run git yourself, after the read-back.

**Escaped writers are caught late, and only inside the worktree.** On macOS a process that
leaves its run's process group survives the reap and keeps the write permission its run had
(test 17); bubblewrap and Landlock end it with the run. On Landlock before ABI 6 a run can
kill the supervisor first, and so can anything outside on any ABI; whenever the supervisor dies
of a signal after the command started, the gate's own `SIGKILL` after a timeout included, the
gate stops the session. A
process that got out of the sandbox
altogether would write with your own permissions; the one route probed on macOS, `launchctl
submit`, was denied, but no probe proves there is no other. Either kind is caught only by
content snapshots, at the next `pair_done`, which then stops the session: the first write is
not prevented. Snapshots cover the worktree only and leave out `.git`, so a write outside the
worktree, inside an excluded directory, or after the final snapshot is not detected.

## Codex

Not installed in Codex: pairing is held back (G14).

Proved offline, against captured Codex payloads:

- pairing cannot start on Codex: no binding is written for a Codex-named pair tool, and the server refuses the call (`hooks/codex.test.mjs`)

Gaps Jo accepted (2026-12-14):

- **G14:** pairing is not available on Codex (see below).

## Changes

### 1.7.2

Docs only: a Codex section; pairing is held back from Codex. See the Codex section above and [CHANGELOG.md](CHANGELOG.md).

### 1.7.1

- On Claude Code, a `Skill` call for another skill is still refused while pairing, and the reason now names the route: read that skill's SKILL.md and follow it in the session, turning any writes into cards. The skill says the same under *When this can't run*. Other unknown tools keep their reason.

### 1.7.0

- A card can ask for a commit: `pair_propose`'s `commit: { message }` shows on the card, and at `pair_done` the gate commits the read-back bytes of the files that changed inside the boundary, and nothing else, with plumbing in a temporary index, outside the sandbox, in a linked worktree too. It runs no hooks, filters, fsmonitor or signing program, so the agent's code never runs outside the sandbox before the read-back; the result says "without running git hooks". It refuses during a merge, rebase, cherry-pick, revert or bisect, on a detached HEAD, and while git reads config from a file in the worktree; the change set closes either way, and the SHA or the reason is returned and journaled. A version of a committed path you staged yourself stays staged. See the `.git` points under *The gate*.
- A symlink `pair_run` makes inside an open change set no longer stops the session when its target, resolved physically, stays inside the boundary and outside `.git`, so `npm install` works when `node_modules/` is agreed. The gate remembers each such link and stops the session if a later run re-aims it, by moving its directory for one. Every other link, and every new hard link, still stops it (see *A run that makes a link stops the session*).
- The card's `why` and `sources` are lifted out of `pair_propose`'s JSON reply like the planned code, and the reply and the skill put them directly under the decision, the why in full and never summarized, before the planned code; a card with a why closes by restating the decision with the why's gist in one line. In learning mode the reply also asks for the planned code to carry short inline comments on its key lines saying why each line is written that way. `why` is still required only in learning mode.

### 1.6.2

- The lock recovery command moved from `bin/pair.mjs` to `scripts/pair.mjs` (see *Lock recovery*): claude.ai-hosted plugins may not ship a top-level `bin/`, and claude.ai refused to ingest the plugin while it had one. The command itself is unchanged.

### 1.6.1

- `scripts/prune.mjs` is plugin-kit 0.4.1's template, re-copied: after the age pass it rotates every log under the state directory past 256 KiB (errors.log included) to `<name>.1`, replacing the previous `.1` and counting its bytes as freed, so an appended log is bounded; `--dry-run` prints `would rotate …` per log. The `pruned:` line and the `state` declaration are unchanged. Only `*.log` rotates here: its `.jsonl` files are state read back whole.

### 1.6.0

- A pattern claim needs a pattern source, in every mode (see *A pattern claim needs a pattern
  source*): when `why` carries an affirmative claim of a codebase convention (the word-bounded
  shapes in `PATTERN_CLAIM_PATTERNS`, a denial earlier in the same clause turning a match off),
  `sources` needs one absolute `file:line` inside `<git root>/.pattern-check/` or two at
  distinct locations inside the repository (one citation spelled twice is one source), else
  `pair_propose` refuses quoting the claim and naming the receipt path and both counts. New
  optional card field `alternatives` (`[{ design, chosen }]`, exactly one chosen), required
  for the first card proposed after ask-graham's findings file for this session was written
  (the state records the consumed `writtenAt`; a later one re-arms it), which then has to be
  reflected in it; the card reply lists the alternatives with the chosen one marked. The
  findings file counts only as a regular file of at most 64 KiB holding this session's record
  (`version: 1`, this `sessionId`, an ISO `writtenAt`, well-formed `alternatives`), looked up
  under the host adapter's environment with no fall back to the process's. Both checks read
  sibling plugins' files only; a missing file never refuses, a findings file that fails any
  check is one `errors.log` line. New `lib/card-context.mjs` holds the copied path rules. MCP
  and OMP schemas gain `alternatives`. Four scenarios, set up by `evals/card-checks.mjs`
  through the real verbs.

### 1.5.0

- Learning mode (see *Learning mode*), enforced by the gate. Off by default and reset by every
  `pair_start`; the new `pair_learn` tool turns it on or off, journaled as a `learning` entry.
  The gate refuses `on: false` unless your latest typed turn contains `learning mode off`.
  While it is on, `pair_propose` refuses a card without `why` and `sources` (each a
  `{ "url", "passage" }` object with an `http(s)` URL that has a host, an absolute
  `file:line[-line]`, or a string starting `from memory`), naming the first bad entry;
  `pair_done` refuses without `recall`, one question it journals; and when a turn closed a
  change set and the closing message has no `Recall:` line, the Claude Code Stop hook and the
  OMP `session_stop` handler warn without blocking. "Teach me more" is an open point, so
  `pair_begin` stays refused under the existing rule. Both MCP and OMP schemas gain `why`,
  `sources` and `recall`. A new eval, `stop-learning-warns-no-recall`, proves Stop's new
  warning outcome, set up by `evals/learning-done.mjs`; `stop-judges-queued-turn` names it as
  its sibling. With learning off, the 1.4.4 flow is unchanged.

### 1.4.4

- The plugin meets ledger 0.3.5's five-row gate. `evals/manifest.json` declares what each of the
  five hooks can return and nine `evals/<x>.scenario.json` prove them: the write denied
  (`pre-tool-use-write-denied`) and the inert hook (`pre-tool-use-inert`) at PreToolUse, the
  pairing-on (`prompt-pairing-on`), stop-queued (`prompt-stop-queued`) and inert
  (`prompt-inert`) prompts, the fresh (`session-start-fresh`) and carried-over
  (`session-start-carries-closed`) session start, the session end leaving its carry
  (`session-end-leaves-carry`), the Stop hook judging a queued turn (`stop-judges-queued-turn`).
  Scenarios that need pairing on run `evals/pair-start.mjs` in their setup, the same `pair_start`
  verb the MCP server exposes. The typed-agreement path and `pair stop` as a keyboard turn cannot
  be proved by a hook scenario and are listed under `manual`; `e2e.test.mjs` covers them.
  `e2e/live-run.sh` hands off to plugin-kit's `lib/live-run.mjs`.
- Every refusal now ends with the standing way out: "Pairing ends when your partner types
  `pair stop` as a whole message."
- The journal directory (`~/.local/state/paired-coding`, 30 days, pruned by
  `node scripts/prune.mjs --days 30`) and the per-run temp directories (`$TMPDIR/paired-coding-*`)
  are declared as state in `.claude-plugin/plugin.json`; the skill has a "When this can't run"
  section.

## Files

Test files (`*.test.mjs`, beside each module, `e2e.test.mjs` at the plugin root, the transcript entries in `hooks/fixtures/` and the captured `ps` results in `lib/fixtures/`) are left out.

The bundled MCP server is the Claude Code half of the `pair_*` tools. Claude Code runs it from
`.mcp.json`, and each tool's checks run inside the server, on the arguments the call finally
carries. Only Claude Code uses it; OMP gets the same verbs as extension tools registered by
`omp/paired-coding-omp.ts`. Both call into the same `lib/` modules.

- `.claude-plugin/plugin.json`: the plugin manifest.
- `.omp-plugin/plugin.json`: OMP's manifest; its empty `mcpServers` hides the bundled MCP server on OMP.
- `package.json`: declares `omp/paired-coding-omp.ts` under `omp.extensions`, so `omp plugin install` registers the gate.
- `.mcp.json`: registers the bundled MCP server `pair` with Claude Code.
- `README.md`: this file.
- `CHANGELOG.md`: the release history, from 1.5.0 on; earlier releases are under *Changes* above.
- `skills/paired-coding/SKILL.md`: the skill the agent follows while pairing.
- `core/gate.mjs`: the gate core: pairing state, verdicts, Seatbelt profiles, Landlock rulesets and bubblewrap options, with no host imports.
- `lib/verbs.mjs`: the `pair_*` verbs and session lifecycle, shared by the MCP server, the hooks and the OMP adapter.
- `lib/host-io.mjs`: file, snapshot, lock and sandboxed-process I/O, and the post-run link check, shared the same way.
- `lib/card-context.mjs`: what `pair_propose` reads from sibling plugins' files, read only: pattern-check's receipt directory and this session's receipt path, and ask-graham's findings; the copied path rules.
- `lib/bwrap.mjs`: the Linux sandbox under bubblewrap: the bubblewrap probe, the seccomp filter, and descriptor-pinned mounts.
- `lib/landlock.mjs`: the Linux sandbox under Landlock: picking the helper for this machine, checking it against `SHA256SUMS`, and the ABI probe.
- `landlock/`: the `pair-landlock` helper: its Rust source, the two committed binaries, `SHA256SUMS`, `build.sh` and its own tests.
- `server/pair-server.mjs`: the MCP server over stdio that serves the `pair_*` tools to Claude Code.
- `server/binding.mjs`: ties each `pair_*` call to its session through a one-shot file the hook writes; a call the hook never saw is refused.
- `hooks/hooks.json`: registers the Claude Code hooks.
- `hooks/paired-coding-hook.mjs`: the Claude Code hook handler: refusals, typed input, stop, `/clear`.
- `omp/paired-coding-omp.ts`: the OMP extension, registering the same verbs as OMP tools.
- `omp/REGISTRATION.md`: how to load the OMP extension, and how to reverse it.

## License

MIT. See the repository root `LICENSE`.
