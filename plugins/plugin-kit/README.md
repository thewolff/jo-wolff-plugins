# plugin-kit

Start a new Claude Code plugin in this repository that meets the test bar on day one.

The repository's `AGENTS.md` test bar, as `ledger gate check` enforces it, asks six things of every plugin, kind-agnostic: it can't break the
session (every hook exits 0 inside its budget on any input, never a deny or block for its own
fault), its failures are visible (an `errors.log` line and a `systemMessage`, and the unavailable
path of every program it shells out to is tested against a real capture), its text says what
to do when it can't (every skill and agent has a "When this can't run" section; every deny text
names a command), its behaviour is proved (an `evals/manifest.json` declaring what each hook
can return and one `evals/<x>.scenario.json` per event × outcome, replayed by the nightly
canary), its state is declared and pruned (`state` in `.claude-plugin/plugin.json`, with a
prune command for anything kept for a number of days), and a release is written down (a
version bump has a `CHANGELOG.md` entry and a README release heading, and the repository
README has a row naming the plugin). `ledger gate check`, in the ledger plugin, enforces the six before a
push. This plugin makes meeting them the default rather than a retrofit.

## Install

On Claude Code:

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install plugin-kit@jo-wolff-plugins
```

On OMP, from a shell:

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install plugin-kit@jo-wolff-plugins
```

The kit has no hooks, so nothing differs by host except the agents' `model:` lines, which OMP
drops (see *Agents*).

## What it does

`/plugin-kit:new-plugin` (skill `new-plugin`) runs the scaffolder:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/new-plugin.mjs" <name> --events PreToolUse,Stop --description "<one sentence>" [--judge]
```

run from inside the repository the plugin is for, which writes `plugins/<name>/` under that
repository's git toplevel (`--dest <plugins dir>` names another destination; a cwd in no git
repository is refused naming `--dest`, so the kit's own checkout and the marketplace cache it is
installed from are never where a plugin lands):

| File | What it is |
|---|---|
| `lib/hook-runner.mjs` | a copy of this plugin's [`lib/hook-runner.mjs`](lib/hook-runner.mjs): `runHook(event, import.meta.url, { plugin, quiet })` reads stdin, parses it (empty is `{}`), runs the module's exported `handle(input, { env })` on a worker thread, prints its JSON, exits 0 once stdout has taken the whole answer (an answer past one 64 KiB pipe buffer is drained, not cut short; the wait ends at the same deadline, and an undrained answer is one errors.log line). Stdin not JSON, a thrown error, or no answer in 4 s (inside the host's 5 s budget, so the host never kills the hook and loses the message; the one timer lives on the main thread, which does nothing but wait, so it fires whatever the handler is doing: a stdin the host holds open, a promise that never settles, a synchronous loop that never yields; at the deadline the thread is terminated and an answer that would have come later is never printed as a late block) → one line in `${XDG_STATE_HOME:-~/.local/state}/<plugin>/errors.log` and `{ systemMessage: "<plugin> <event> failed open: <why>" }` (not on SessionEnd, whose output the host discards). The handler's `env` carries `HOOK_RUNNER_STARTED_AT_MS` (when the runner started, before stdin) and `HOOK_RUNNER_DEADLINE_MS`, so a handler that budgets its own work counts from the runner's clock; a process group the handler registers (`lib/judge.mjs` does, through `{ kitReap }` messages) is killed when the runner exits. A hook never exits 2. |
| `lib/judge.mjs` | with `--judge`: a copy of this plugin's [`lib/judge.mjs`](lib/judge.mjs), the shared judge dispatch (see "Shared judge" below); the kit's `test/judge.test.mjs` diffs every shipped copy against the kit's |
| `hooks/hooks.json` | one entry per event, `node "${CLAUDE_PLUGIN_ROOT}/hooks/<event>.mjs"`, timeout 5; tool events get a matcher |
| `hooks/<event>.mjs` | one handler per event, `handle(input, { env })` returning null (allow) until the rule is written; the header comment says what the runner does and what the handler owes. The handler runs on a worker thread (that is what makes the deadline hold), so it returns a plain JSON-able object or null and nothing else: never `process.exit()` (the thread ending is "ended without an answer", a logged fault), never its own stdout writes (only what the runner prints is the answer), a subprocess gets its `cwd` passed explicitly from `input.cwd` (the thread's `process.cwd()` is the runner's), and a child's environment goes on the spawn's `env`, not `process.env` |
| `test/hook-contract.test.mjs` | per hook: empty stdin, malformed JSON, an unknown event, an unwritable state directory, no config → exit 0 inside 5 s, no deny/block/`continue: false`; malformed JSON → one errors.log line and a systemMessage |
| `test/fixtures/README.md` | the rule that every captured `<x>.txt` has an `<x>.unavailable.txt` sibling, and how to capture one |
| `e2e/live-run.sh` | the nightly canary's live run, under the canary contract (exit 0 pass, exit 75 unavailable with the reason on the last line, stdout kept); hands off to `lib/live-run.mjs` |
| `lib/live-run.mjs` | a copy of this plugin's [`lib/live-run.mjs`](lib/live-run.mjs), the scenario runner: replays every `evals/*.scenario.json` against the plugin's hooks in a sandbox (an empty HOME, XDG dirs and TMPDIR, a `git init`ed work directory; the caller's `LEDGER_*` and the plugin's own `<NAME>_*` env keys dropped), classifies the hooks' stdout as one outcome (`deny`, `ask`, `allow`, `systemMessage`, `silent`) and compares it with `expect`; then, when `claude` is on PATH, the pinned CLI-contract session and every scenario with a `session` under `claude -p` (`--setting-sources ""`, temp XDG dirs, `SHELL=/bin/bash`), and a `judge` rubric graded by `claude plugin eval`. Files the run left outside its work directory are printed as `wrote: <placeholder path>` for the gate's retention row. `--no-live` replays the hook phase only; `--only a,b` narrows the scenarios |
| `evals/manifest.json` | each registered event → `["silent"]` until the handler does more; `manual` for what no scenario can prove |
| `evals/<event>.scenario.json` | one stub per event, `"stub": true` with the event's well-formed input as `stdin` and `expect: "silent"`; `ledger gate check` fails the `evals` row naming it until the stub is filled |
| `scripts/prune.mjs` | the retention verb the `state` declaration names: `node scripts/prune.mjs [--days 30] [--dry-run]` removes files under `$XDG_STATE_HOME/<name>` older than that (errors.log kept), rotates every `*.log` / `*.jsonl` past 256 KiB to `<name>.1`, and prints `pruned: <n> file(s), <bytes> bytes freed` last; the canary records the bytes. The prune contract is below |
| `skills/<name>/SKILL.md` | frontmatter, steps, and the "When this can't run" section with the two bullets every plugin shares, naming the first event's scenario |
| `HOW-IT-FAILS.md` | the receipt: piece, fails how, visible where, the person does; rows for the scenarios, the live run and the prune verb |
| `.claude-plugin/plugin.json`, `package.json`, `README.md`, `CHANGELOG.md` | manifests at 0.1.0, with a `state` declaration (`$XDG_STATE_HOME/<name>` kept 30 days and pruned by `scripts/prune.mjs`; `$XDG_CONFIG_HOME/<name>/config.json` kept by design), a README with the install block, a "How it fails" paragraph and a `## Changes in 0.1.0` section, and a Keep a Changelog `CHANGELOG.md` with the `## [0.1.0]` entry: the two release texts ledger's `gate check` `docs` row reads from the plugin |

The scaffold passes its own `node --test` and five of the six `ledger gate check` rows as
written (`survives`, `visible`, `says`, `retention`, and `docs` once the repository README's
plugin table has a row for the plugin); the `evals` row fails naming every unfilled
stub, which is the shape it is meant to have until the author fills the scenarios. What is left
is the author's: the rule in each hook, the skill's steps, the receipt's rows, the scenarios'
real inputs and expectations, the fixtures for any program shelled out to. The root README
row for the plugin (its name and one sentence; the root README never names a version) goes in
by hand before the first `gate check`: the `docs` row fails a new plugin without it. The
marketplace entries are added by hand when the plugin is ready to publish, one in each of
`.claude-plugin/marketplace.json` and `.omp-plugin/marketplace.json` with the same sentence:
OMP reads the second file when it exists, so a plugin missing there cannot be installed on OMP.

The two runners are copied, not imported across plugins, on purpose: an installed plugin never
depends on a sibling being installed, and a change to the kit's copy reaches a plugin only when
someone copies it again and runs that plugin's tests. The plugins in this repository resolve
`lib/live-run.mjs` from `../plugin-kit/` (the template `e2e/live-run.sh` looks in the plugin's
own `lib/` first, then there), so one runner serves them all and a scaffold outside the
repository carries its own; they keep their own hook runners.

## Writing a mod

`/plugin-kit:new-mod` (skill `new-mod`) is the visual guide for a Claude Code mod in a plugin
here: which surface carries which signal (the band above the prompt for anything standing, a
toast for a moment, the status line only as a fallback until the band has been asked for once
in the session, then cleared), what the terminal and Claude Desktop each do to it, how to make
it readable in both, the `register(on, options)` shape the engine validates, and how to test it
with the payloads each host really sends (Desktop starts a session as `surface: null,
isInteractive: false`, so a mod that gates on the surface draws nothing there). The per-surface
lookup tables, with their receipts, are in
[`skills/new-mod/reference.md`](skills/new-mod/reference.md); a hooks module to start from,
with the poll, the band, the fallback status line and the fault logging already in place, is
[`templates/mod/register.mjs`](templates/mod/register.mjs) (`{{name}}` is the plugin's name; the
scaffolder does not copy it). A terminal user who collapses the band is not detectable by the
mod, so once the status line is cleared they see only the mod's toasts until they expand it.

## Shared judge

`lib/judge.mjs` is the one judge dispatch for every plugin that asks a model to grade something
(i-have-audhd's Stop checks, ledger's "is this finding resolved", output-types' receipts check).
A plugin vendors a byte-identical copy (`--judge` on the scaffolder, or copy the file by hand);
`test/judge.test.mjs` fails when any `plugins/*/lib/judge.mjs` or `plugins/*/judge/judge.mjs`
differs from the kit's, outside an explicit allowlist of the plugins that have not switched yet.
Nothing is allowlisted since ledger 0.3.7 vendored the kit's copy. i-have-audhd vendors
`lib/judge.mjs` since 1.7.0 and is scanned; its `judge/ask.mjs` keeps only what is its own (the
prompt, the strict verdict shape, the cache, the harness budget and the `cause=` failure line)
and calls the vendored copy for resolution and dispatch, with its `enforcement.judgeCommand`
passed as the plugin's own key.

**The command.** One string, run through `/bin/sh` as the leader of its own process group: with a
literal `{prompt}` in it, every occurrence is replaced by the shell-escaped prompt; without one,
the prompt is piped to stdin. `codex exec --skip-git-repo-check -` and
`claude -p --output-format json` both work. Stdout only is read: the last JSON object on it in
`json` mode (a `{"type":"result","result":"…"}` envelope is unwrapped), the first word of the last
non-empty line in `yesno` mode.

**Configure it once.** `node lib/judge.mjs setup` (from any plugin's copy, or the kit's) asks for
the command, makes one test call, shows what it will write and, after a yes, writes
`${XDG_CONFIG_HOME:-~/.config}/judge/config.json` as `{ "command", "timeoutMs" }`, atomically,
other keys kept. A failed test call is refused unless `--force`; `--command <cmd>`, `--timeout-ms
<n>` and `--yes` make it scriptable. An existing shared file that is not valid JSON (or not an
object) is refused too, before the test call, because its other keys cannot be kept: fix it by
hand, or `--force` replaces it whole. `node lib/judge.mjs which [--env-var <NAME>]` prints the
command, timeout and source as a plugin would resolve them, after a
`malformed: <path>: <error>` line when the shared file is malformed.

**Resolution order**, `resolveJudgeCommand({ pluginKey: { envVar, command, timeoutMs, source }, env })`,
first found wins, and the result names its `source` so a warning can say which one supplied the
command: the plugin's env var (`LEDGER_JUDGE_BIN`, `OUTPUT_TYPES_JUDGE_BIN`: tests and one-off
overrides) → the plugin's own setting, passed in by the caller → the shared file → i-have-audhd's
`enforcement.judgeCommand` in `~/.claude/i-have-audhd.json` (`$I_HAVE_AUDHD_PROFILE`), read-only,
for a profile written before the shared file existed. The timeout is the plugin's own, else the
shared file's, else 30 s. Nothing configured anywhere is `null`, and a plugin treats that as "the
judge is off". A shared file that exists but is malformed ends the search there: the env var and
the plugin's own setting still win, but the legacy profile is not used in its place, so a typo
never quietly swaps in an older command (`readSharedConfig()` returns `{ path, config, malformed }`
for a caller that wants to say why).

**It never throws.** `runJudge(prompt, { command, timeoutMs, mode })` returns, in `json` mode, the
object or `{ error, detail, stderr }` with `error` one of `timeout`, `nonzero`, `unparseable`,
`spawn-failed` (`isJudgeError()` tells the two apart); in `yesno` mode, `"yes"`, `"no"`, or
`"unverified"` for every failure. A timeout kills the whole process group, so a pipeline stage or a
wrapper's child cannot hold the hook open. Inside the kit's hook runner the group is also
registered with the runner, so a runner that gives up at its deadline kills it as it exits.
`dispatch()` underneath returns the raw `{ ok, stdout, stderr, code, error, detail }` for a caller
that needs the reason with a yes/no.

## Codex shape check

Codex (checked against codex-cli 0.175.0) loads this repository's Claude-format plugins as they
are, but reads their hooks files more strictly than Claude Code. `lib/codex-shape.mjs` reads the
hooks file Codex will load for a plugin, which is the `hooks` path in `.codex-plugin/plugin.json`
when there is one and `hooks/hooks.json` otherwise, and applies four rules in order:

1. A top-level key other than `description` and `hooks` fails: Codex drops the whole file.
2. An event Codex does not have (`PostToolUseFailure`, `PostModelSwitch`, …) is a warning, and
   its handlers are not read further, because Codex never runs them.
3. For an event Codex has, a handler key outside Codex's command-handler fields fails. `args`
   fails because Codex would run the bare command; `if` fails because Codex would run the handler
   on every match. A field of the wrong type fails, because Codex drops the whole file over it.
4. A Codex-only hooks file that differs from `hooks/hooks.json` other than by dropping the
   top-level keys rule 1 rejects fails.

```
node plugins/plugin-kit/lib/codex-shape.mjs plugins/<name> [plugins/<other> ...]
```

run from the repository root, prints `pass` or `fail` per plugin with each failure and warning,
and exits 1 on any failure. A plugin folder that does not exist is a failure; an existing plugin
with no hooks file passes with nothing to check.
`test/codex-shape.test.mjs` covers each rule and the three failing fixtures under
`test/fixtures/codex-shape/`; the repository test `scripts/codex-shape.test.mjs` runs the check
over every marketplace plugin and pins the warnings. A plugin whose `hooks/hooks.json` needs a key
Codex rejects (brb and ledger keep `modules` for their Claude Code mods) ships
`.codex-plugin/plugin.json` with `"hooks": "./hooks/hooks.codex.json"` and that file beside it.
The check says whether Codex will load the file and run what it says. It does not say the hooks
behave correctly under Codex.

## Agents

Two agents load from `agents/` (by the plugin-agent convention; nothing registers them), as
`plugin-kit:cross-lab-reviewer` and `plugin-kit:release-gate`. Name one in a prompt or
@-mention it to run it for certain; otherwise Claude routes by the description.

| Agent | When | What it does | Tools, model |
|---|---|---|---|
| `cross-lab-reviewer` | a plugin branch is built and its suites pass, before a PR | needs a `Threat model:` line in the invoking prompt and asks for it otherwise; runs a preflight (execute authorization, permission, containment, output path), reviews one snapshot of the head commit written blob by blob with `git cat-file`, and sends the range `<base>..<head sha>` to OpenAI Codex with `codex exec --sandbox read-only` and the release review brief: security first inside the threat model (hook command parsing, fail-open paths), each prior finding marked closed, partial or open, the env-only failure set (tests failing in the credential-free run, stated as `exact` or `same major` to the CI node pin), the `/Users/<name>` path scrub, a `worst_case` and a `new-mechanism` line per finding, and a `Verdict: ship`, `ship-with-limits` or `fix-first` line under the review budget (see "Review budget"); writes `~/agent-scratch/<repo>/<plugin>/REVIEW-<version>-codex.md` (a `-round<N>` suffix when one exists) with its triage of each finding and the effective verdict | Read, Grep, Glob, Bash, Write; sonnet |
| `release-gate` | before a version bump, PR or publish | runs a preflight (execute authorization, permission, containment) and checks one snapshot of the head commit written blob by blob with `git cat-file`, reporting pass, fail or unavailable per check with command and output: the CI node pin from the workflow job that runs the plugin's tests, the path scrub, the version across `plugin.json`, `.omp-plugin/plugin.json` and `.codex-plugin/plugin.json` where present, `package.json` and both marketplace entries (`.claude-plugin/marketplace.json` and `.omp-plugin/marketplace.json`; a plugin missing from either fails) plus the three release texts ledger's `gate check` `docs` row wants for it (a `CHANGELOG.md` entry, a README release heading, the root README naming the plugin, never its version), `node --test` in a credential-free environment, and the README against the plugin's hooks, skills and agents. `ledger gate check` is reported `unavailable` and never run: it checks live `HEAD`, not the captured sha, so the gate line is `fail` until ledger takes a pinned sha | Read, Grep, Glob, Bash; haiku |

Both agents run code from the checkout (the suites) only when the prompt
that invokes them carries `execute: <sha>` naming the full head sha, which the agent derives
again with `git rev-parse HEAD` and refuses on any mismatch, for example:

```
Run plugin-kit:release-gate on this checkout, plugin plugin-kit, base origin/main.
execute: <the full 40-character sha printed by git rev-parse HEAD>
```

The reviewer also needs the threat model, one line naming the attacker and the trusted
surfaces:

```
Run plugin-kit:cross-lab-reviewer on this checkout, plugin plugin-kit, base origin/main.
Threat model: a hostile repository author; trusted: my shell environment, CLI flags, ~/.claude settings
execute: <the full 40-character sha printed by git rev-parse HEAD>
```

The commands that run it then run under `env -i` with a fresh `HOME` and `XDG_CONFIG_HOME` and
a `PATH` of the node folder, `/usr/bin` and `/bin`, so no `GH_TOKEN`, API key or
`SSH_AUTH_SOCK` reaches them; there is no second run in the caller's own environment. That
containment strips credentials but not network access, and a test can still read any file you
can read by its path. So the authorization is your statement that this commit is yours to run
on this machine; write permission on `origin` (checked with `gh repo view` as well) says who may
push, not who wrote the commit, and never stands in for it. Without a matching authorization,
or with a failed permission or containment check, the run is static only: every executable
check is `unavailable: no execute authorization for <sha>` (or the reason), the reviewer's
verdict is at best `ship-with-limits` with the first limit `no executable check ran`, and the
gate line is `fail`.

Every git command either agent runs, `status` and `log` included, goes through one pinned `g`
function: `env -i` keeps only `PATH`, so no inherited `GIT_*` setting, `GIT_DIR` or global or
system config applies, and its command line turns off hooks, the pager, the `core.fsmonitor`
helper and signature verification (`log.showSignature`, which runs `gpg.program`), whatever the
repository's own `.git/config` names. A plain `git status` or `git log` runs those helpers
before any execute authorization, so the agents never run `git` another way.

Every check reads a snapshot of the captured head sha: `git ls-tree -r -z <sha>` lists every
entry and `git cat-file blob` writes each one's committed bytes into a plain file tree with no
`.git`, made without a checkout, so no checkout hook runs. Neither command reads attributes, so
no `filter` driver, `ident`, end-of-line or `export-*` conversion applies, whatever the
committed `.gitattributes`, `$GIT_DIR/info/attributes` or `core.attributesFile` says, and even
when one of them changes mid-run. Earlier drafts snapshotted with `git archive` behind an
attribute check; `git archive` rereads those sources when it runs, so a change after the check
could still start a driver, and there is no attribute check any more. `git cat-file` does not
check a blob's hash, so one `git hash-object --no-filters` over every written file must give
back each entry's blob id: a rewritten loose object, or an `objects/info/alternates` store that
answers for an id with other bytes, is `refused: hash mismatch`, not snapshotted. Last, the
sorted paths of the listing must equal, byte for byte, the sorted files on disk: a
case-insensitive volume such as default APFS puts `Docs/a.txt` and `docs/b.txt` in one folder
and cannot hold that commit, so it is `refused: name mismatch`. The block also refuses a
symlink, a submodule, a path with an empty, `.`, `..` or `.git` component, and any git or write
failure; a refused snapshot reviews nothing. On this repository (1222 files) the block took
23 s in bash and zsh, against 18 s for the earlier block without the hash and name checks: one
`cat-file` and one `mv` per blob, one `hash-object` for all of them. What can still make
the snapshot wrong is a wrong sha: it is exactly the commit `$head` names, verified blob by
blob, so both agents report that sha. Uncommitted changes are listed, never inspected. The CI
node pin comes from the one workflow job that runs the plugin's tests and is reported as
`exact` or `same major`, never as a CI result; a different major, or no single job, is
`unavailable` and fails the gate, as does a run that skips cases while the CI job sets `env:`
variables this run lacks. plugin-kit itself
has no workflow yet, so the gate fails on it until one exists. The reviewer refuses an output
path whose `<repo>`, `<plugin>` or `<version>` is not `[A-Za-z0-9._-]+`, is `.` or holds `..`,
and checks that each existing folder of `~/agent-scratch/<repo>/<plugin>/` is a real directory
(no symlink) resolving inside `~/agent-scratch/` before it creates any of them.

Neither edits product source, pushes, merges or installs: the reviewer's Write is for its review
file, and the gate has no Write at all. A plugin agent cannot block a single Bash command (plugin
agents ignore `hooks` and `permissionMode`), so these limits are the agents' text plus their tool
lists; a push block belongs in settings deny rules. The reviewer sends the diff and the source
Codex reads to OpenAI on the account `codex` is logged in to. OMP loads both from the plugin but
drops their `model:` lines. Each agent's "How it fails" section covers the unavailable paths: no
matching `execute: <sha>` or a failed permission or containment check runs nothing from the
checkout; a refused snapshot reviews nothing, whether the refusal is a link, a git failure, a
blob that does not hash to its id or a name the volume folds; a helper named in the
repository's own config never runs, because every git call goes through `g`; no `codex` on PATH
stops the review before a brief exists, a `codex` failure after launch keeps the brief and hands
over the retry line, and neither falls back to a Claude-only review; no CI pin or a sandbox
refusal marks that check unavailable, never passed, and the gate's ledger check is always
unavailable.
`test/agents.test.mjs` checks each file's frontmatter, the contract, that section, that no
`/Users/<name>` other than exactly `example` appears, and that each agent carries the
`execute: <sha>` authorization sentence and the `git cat-file` snapshot block and never
`git archive` or `git worktree add`. It also runs each agent's snapshot block, as written, in
bash and zsh against throwaway repositories: a clean one and a hostile one (committed
`filter=evil`, `ident`, `eol=crlf` and `export-subst`, a configured smudge driver,
`$GIT_DIR/info/attributes`, a global config with its own `core.attributesFile`, and
`GIT_CONFIG_PARAMETERS`) both give a snapshot whose names, bytes and executable bits equal the
committed blobs, with the driver's marker file never written, while `git archive` in the same
repository writes it. A fake `git` that points `core.attributesFile` at a filter, writes
`info/attributes` and configures the driver between the block's `ls-tree` and its first
`cat-file` changes nothing either. A symlink, a submodule, a crafted `../` path and a `.GiT`
entry are refused, and an `ls-tree` that dies, answers nothing or cuts an entry short, or a
`cat-file` or `hash-object` that fails, stops the block with a named reason. An
`objects/info/alternates` store that answers for a committed blob id with other bytes (so
`git cat-file` hands those bytes back) is `refused: hash mismatch` with nothing placed, and on a
case-insensitive volume a commit holding `Docs/a.txt` and `docs/b.txt`, or `README` and
`readme`, is `refused: name mismatch` (on a case-sensitive one it snapshots exactly). Every
inline `g` command in each agent (`status`, `log`, `diff`, `show`, `grep`, `rev-parse`,
`remote`), run as written in both shells against a repository whose own config sets
`core.fsmonitor` and `gpg.program` with `log.showSignature` to a marker helper, never runs it,
nor does the snapshot block, while a plain `git status` and `git log` in that repository run
both; and neither agent contains `git -C` outside that one `g`.

## Review budget

The reviewer has three verdicts. `ship`: no in-scope finding is open. `ship-with-limits`: no
in-scope finding is `blocking`; every open should-fix and nit is listed with one line of README
or HOW-IT-FAILS wording that states the limit. `fix-first`: at least one in-scope finding is
`blocking`, and it is allowed only then. A finding is `blocking` only when its worst case is
data loss, a write to live state outside the plugin's own state, a crash or hang, delivery to
the wrong recipient, or a security boundary violation inside the stated threat model. Every
finding carries `worst_case: <one sentence>`; an unclear severity is `should-fix`, never
`blocking` by doubt.

The invoking prompt carries `Threat model: <attacker, trusted surfaces>`, and the brief carries
it verbatim. The repository default, which the brief template shows prefilled, is:

```
Threat model: none — every input is Jo's own; review for correctness and fail-safety, not adversarial inputs
```

The literal `none` plus a reason is a valid threat model, not a missing one: it names no
attacker, so every finding that needs an adversarial input goes under `Out of scope`, and
correctness and fail-safety findings stay in scope. Only a prompt with no `Threat model:` line,
or one with nothing after the colon, makes the reviewer ask and stop. A review of something
other people feed names them, for example:

```
Threat model: untrusted PR authors; trusted: CI secrets
```

A finding that needs an attacker the line does not name, or a surface it calls
trusted, goes under `Out of scope` and leaves the verdict alone. A finding whose fix adds a new
mechanism (a lock, a token file, a hash check, a migration) is tagged `new-mechanism: true`,
and the reviewer's report lists it under `Held for Jo`, so the dispatcher holds it for a person
instead of sending it to a builder.

The round is counted from the prior review file: one more than its highest `## Round N`
heading or `-round<N>` file name. Every review opens with its own `## Round <R>` heading, so
the next one can count it. From round 2 the review only verifies the prior findings
(closed, partial or open) and runs no new probes unless the prompt carries
`new probes: "<Jo's words>"`. From round 3 on it is blocking-only and its header says
`Mode: blocking-only (round <R>)`; prior should-fix items still open become limits of
`ship-with-limits`. The agent quotes the standard it follows: OpenAI's Codex rubric ignores
nits in its verdict and Codex on GitHub posts only P0 and P1; Google approves a change that
improves code health even if it is not perfect and labels the rest `Nit:`, `Optional` or
`FYI`; Sourcery caps re-reviews at five, Bugbot autofix at three attempts, OpenAI's repair-loop
cookbook at `max_iterations = 3`, and Harel's inspections found one new fault each in
iterations 4 and 5. None of them raises the bar at a fixed round; that rule is this
repository's, after the plugin-kit agents, paired-coding and ctx-watch took five, six and four
rounds this week, each round's blocker the previous round's fix.

`test/agents.test.mjs` pins the verdict table, the `fix-first` guard sentence and the blocking
definition (and that every line naming `fix-first` names the blocking condition), the brief
template's `Threat model:` default, `Round:`, `worst_case`, `new-mechanism`, `Out of scope` and verdict
lines, the refusal without a threat model, that `none` with a reason is documented as a valid
threat model (in the agent and here), the round-cap and verification-only sentences and
the cited sources. It also renders a report from the template's output shape and feeds it to
the documented round reader: a first review gives round 2 next, a `-round2` review gives 3, and
an unreadable one gives 1 with its `Round count unreadable:` line. Two rules are checked
against an in-memory copy with the rule's meaning reversed, which must fail: the round is one
more than the prior one, and `fix-first` needs an in-scope blocking finding.

## How it fails

The scaffolder refuses an existing directory, a name that is not lowercase kebab, an unknown
event, or no events, with the reason on stderr and exit 1; nothing is written on refusal and
nothing is ever overwritten or deleted. A template missing from the kit (a broken install) is the
same: exit 1 naming the file. The hook runner's own failure modes are in the table above; its
test (`test/hook-runner.test.mjs`) drives each one, including the deadline in a spawned process: a
handler holding a timer that never answers, a stdin held open, a synchronous `Atomics.wait` of
6 s under the default 4 s deadline (exit inside 4.5 s wall clock), a judge process group still
running at the deadline (dead after the hook exits), a 300,000-byte answer read by a host that
pauses after every chunk (arrives whole, exit 0 inside the deadline), and an 8 MiB answer to a
host that never reads (exit 0 at the deadline, one `stdout not drained` line). The scenario runner: a
scenario that does not parse, names an unregistered event or an undeclared outcome, has no
stdin, or is still a stub is a `fail` naming the file (the gate says the same offline); `claude`
missing → the hook phase still runs and prints, then exit 75 with `unavailable: claude not found
on PATH` last; a live session whose result cannot be read, a model that never tried the
behaviour, or a `claude plugin eval` that could not run, log in or reach the API is
indeterminate, never a pass, and a judge scenario left indeterminate makes the whole run exit
75 whatever else passed (the gate's `evals` row trusts a canary pass to mean every rubric was
graded). `test/live-run.test.mjs` drives each of these against a fixture plugin and a fake
`claude`, and `test/scaffold.test.mjs` runs a scaffold end to end in a fresh repository: the
stub fails the live run and the gate, the filled scenario passes both. The kit's tests are a
bare `node --test` (the contract-test template carries a `.template` suffix so the runner does
not pick it up: it has no plugin to test until it is scaffolded).

The reviewer's review budget fails these ways:

| Failure | What happens |
| :- | :- |
| No `Threat model:` line in the invoking prompt, or one with nothing after the colon | The reviewer asks one sentence, which `Threat model:` line to use (an attacker and the surfaces it trusts, or `none` with a reason), and stops before the preflight; nothing is snapshotted, sent to Codex or written. A threat model in a file, a commit message or a prior review does not count. A line that says `none` with a reason is not this case: the review runs and adversarial-input findings go under `Out of scope`. |
| A round count that cannot be read (the prior review cannot be read, a `## Round` heading is not followed by a number, or it has neither a `## Round N` heading nor a `-round<N>` file name) | The review is round 1, a full review, and the line under its `## Round 1` heading says `Round count unreadable: <reason>`. |
| A severity that is unclear (marked `blocking` with a worst case outside the five, or no worst case) | The finding is `should-fix`; the triage says `disagree` and names the definition it misses. Doubt never makes a finding `blocking`, so it never makes the verdict `fix-first` by itself. |
| Codex writes `Verdict: fix-first` with no in-scope blocking finding | The triage states `Effective verdict: ship-with-limits`; Codex's text stays as written beside it. |
| A later edit reverses a budget rule other than the round increment or the `fix-first` guard | The tests pin vocabulary and selected sentences; a reversal of the `new-mechanism` classification or the rule that holds those findings for Jo, of the limit that a follow-up reports new findings only in lines the fixes changed, or of the statement that blocking-only from round 3 is this repository's own rule (not the cited sources') passes them. Read the diff of `agents/cross-lab-reviewer.md` against those rules. |

## The prune contract

Every plugin that declares a `state[]` path with a retention declares a `prune` command for it,
and ledger's canary runs each one (nightly after the live runs, and daily on its own as
`canary run --prunes-only`). The command a plugin ships, the template's `scripts/prune.mjs` or
its own, meets this:

- `--dry-run` counts what would go and removes nothing, and its totals are the real run's on the
  same files (a `.1` the age pass would remove is not counted again as replaced by a rotation);
  `--days N` is the retention. Anything else on the line is usage on stderr, exit 1.
- Only regular files count: a symlink (to a file or a directory) is never aged, rotated or
  counted, so a linked `x.log` never replaces its `.1`.
- The last stdout line is `pruned: <n> file(s), <bytes> bytes freed`, with ` (dry run)` after
  it on a dry run and `; kept <k>` allowed after that; the canary reads the bytes from it, and
  ledger's `gate check` `retention` row runs every declared command once with `--dry-run` and
  fails naming one that exits non-zero, cannot start, or ends with any other line.
- Exit 0 whatever happened to the files: a file that cannot be removed is counted as kept and
  named on stderr. The canary reads a non-zero exit as a failed prune, and a stuck file is not
  that. Exit 75 means the prune could not run at all (no store); the canary records it
  `unavailable`.
- `errors.log` is kept whatever its age (it is the record), and rotated like any other log.
- Logs rotate rather than grow: a `*.log` or `*.jsonl` file past 256 KiB is renamed to
  `<name>.1` (the previous `.1` replaced, its bytes counted as freed), so a writer that only
  appends is bounded at 256 KiB plus one `.1`, and the `.1` ages out like any other file on a
  later run. A `.1` never rotates again. A plugin whose `.jsonl` is state it reads back whole
  (delegation's `guard/<session>.jsonl`, paired-coding's `journal.jsonl`) rotates `*.log` only
  and says so at the top of its copy.
- A plugin with its own cap on a directory (i-have-audhd's judge cache: 2,000 files or 7 days)
  runs that cap inside the prune too, and counts its removals in the line.

The template is the reference copy: `test/prune-template.test.mjs` drives it, imports every
template-following `plugins/*/scripts/prune.mjs` to check the symlink skip and the dry-run
totals, and its drift guard checks every copy for the contract line, the usage line and the
rotation.

## Codex

Supported on Codex 0.175.0, within the limits below.

Proved live on Codex 0.175.0 (Jo's run, 2026-12-11; results in `plugins/plugin-kit/test/fixtures/codex-0.175.0-part4-live/`):

- the `new-mod` and `new-plugin` skills are listed

Proved offline, against captured Codex payloads:

- the Codex shape check (`lib/codex-shape.mjs`)
- the shared Codex module and tool log (`lib/harness.mjs`)
- the agent generator writes one Codex agent file per agent (`lib/codex-agents.mjs`, `codex-agents/`)

Gaps Jo accepted (2026-12-14):

- **G7:** agents run on Codex's default model: Claude model names mean nothing to Codex.
- **G9:** Codex runs a hook only after you trust it in `/hooks`, and again after its file changes.

Known limits:

- an agent description written as YAML `null` or `~` becomes that literal text (none of the 13 agents has one)

## Changes in 0.5.1

Fix: the live canary scrubs the bare `PLUGIN_KIT` key and `PLUGIN_ROOT` from the environment it hands to hooks and sessions, as it already did `PLUGIN_KIT_*`. `lib/live-run.mjs` is also the copy `new-plugin.mjs` writes into every scaffolded plugin, so new plugins start with the fix. See [CHANGELOG.md](CHANGELOG.md).

## Changes in 0.5.0

Codex support: the shape check, the shared Codex module (`lib/harness.mjs`) with its tool log, and the Codex agent generator. See the Codex section above and [CHANGELOG.md](CHANGELOG.md).

`lib/codex-shape.mjs` checks the hooks file Codex will load for a plugin (see *Codex shape
check*). The `release-gate` agent's version match reads `.codex-plugin/plugin.json` when the
plugin has one.

## Changes in 0.4.3

The scaffold's manifest template is `templates/plugin.json.template`, no longer
`templates/.claude-plugin/plugin.json`: claude.ai refuses to ingest a plugin with a
`.claude-plugin/plugin.json` anywhere but at its root. The scaffold still writes
`<plugin>/.claude-plugin/plugin.json`, unchanged.

## Changes in 0.4.2

The kit names both marketplace files. OMP reads `.omp-plugin/marketplace.json` when it exists,
so a plugin listed only in `.claude-plugin/marketplace.json` cannot be installed on OMP. The
scaffolder's closing line and header comment, the `new-plugin` skill's last step and this
README now say to add the entry to both. The `release-gate` agent's version match (check 4)
reads both catalogs and fails a plugin missing from either, and also compares the version in
`.omp-plugin/plugin.json` when the plugin has one; its path scrub (check 3) covers
`.omp-plugin`. The template README has an OMP install block. The README's `release-gate` row
no longer says the root README names the version: it names the plugin, never a version. The
`new-plugin` skill says what the `scripts/` parity suite catches (a plugin in one catalog only,
or differing descriptions) and that a plugin in neither is the release gate's check 4. See
[CHANGELOG.md](CHANGELOG.md).

## Changes in 0.4.1

`templates/scripts/prune.mjs` rotates logs: every `*.log` / `*.jsonl` under the state
directory past 256 KiB, errors.log included, is renamed to `<name>.1` (the previous `.1`
replaced and counted as freed) after the age pass; `--dry-run` prints `would rotate …` for
each. The contract line is unchanged. The contract itself is written down above, and
`test/prune-template.test.mjs` drives the template and checks every plugin's copy for drift.
brb, delegation, output-types, ask-graham, continuity, paired-coding and i-have-audhd carry the
re-copied template (delegation and paired-coding rotate `*.log` only, their `.jsonl` being
state).
Symlinks are skipped (`lstat`, regular files only) and a dry run with an expired `.1` prints the
real run's totals; every re-copied prune carries both.
## Changes in 0.4.0

A `new-mod` skill (see "Writing a mod") with a reference of every surface by host and a
`templates/mod/register.mjs` to start from. The brb badge and the ledger pane drew nothing in
Claude Desktop because both gated on the session's surface, which Desktop reports as `null`; the
status line Desktop does draw is a 32-character grey footnote; and no public guide says how a
mod looks in either host. The skill and the template follow brb 0.4.0's rule: the status line
is a fallback only until the `AbovePrompt` render hook has been called once in the session, and
is cleared after that. The scaffolder, the runners, `lib/judge.mjs` and the agents are
unchanged.

## Changes in 0.3.2

`test/judge.test.mjs`'s `NOT_YET_VENDORED` allowlist is empty: ledger 0.3.7 ships the kit's
`lib/judge.mjs` byte for byte, so every `plugins/*/lib/judge.mjs` is now diffed against the
kit's. `lib/judge.mjs` itself is unchanged.

## Changes in 0.3.1

The hook runner waits for stdout to drain before it exits. 0.3.0 wrote the answer and exited at
once, so on macOS, where a pipe write is asynchronous, an answer larger than one pipe buffer
(64 KiB) reached the host cut at 65,536 bytes: invalid JSON, and the hook's output lost. The
answer is now written with a completion callback and the exit waits for it, bounded by the same
deadline (at least 50 ms, so the deadline's own message gets its write); a host that never reads
gets exit 0 at the deadline and one errors.log line, `stdout not drained within <n> ms: …`, and a
host that closed the pipe (EPIPE) gets exit 0 and a `stdout write failed` line, never exit 1.
The fix is reminders-review 0.2.0's, ported on top of 0.3.0's handler env and process-group
reaping, which are unchanged. `test/hook-runner.test.mjs` adds both cases as spawned processes;
the in-process tests' injected `write(text, done)` now calls `done`.

## Changes in 0.3.0

`lib/judge.mjs`, the shared judge dispatch (see "Shared judge"): i-have-audhd's `judge/ask.mjs`
contract (one command through `/bin/sh` in its own process group, the prompt on stdin or in place
of `{prompt}`, stdout only, a hard timeout that reaps the group, never a throw) with ledger's
one-word yes/no answer folded in as a mode, the command resolved once for every plugin (env var →
the plugin's own key → `${XDG_CONFIG_HOME:-~/.config}/judge/config.json` → i-have-audhd's profile,
legacy; a malformed shared file stops the search before the legacy profile, `which` names it,
and `setup` will not overwrite it without `--force`), and a `setup` and `which` CLI in the file
itself so any plugin's copy can configure the judge with one test call. `test/judge.test.mjs`
drives the resolution order, each failure class, both parsers and the CLI, and fails when any
shipped copy under `plugins/*/lib/judge.mjs` or `plugins/*/judge/judge.mjs` differs from the
kit's (ledger's `lib/judge.mjs` is allowlisted until its next release; i-have-audhd's
`judge/ask.mjs` had a different name and was not scanned until i-have-audhd 1.7.0 shipped
`lib/judge.mjs`). The scaffolder takes `--judge` to copy it into a new plugin. The hook runner
tells the handler thread its start time and deadline (`HOOK_RUNNER_STARTED_AT_MS`,
`HOOK_RUNNER_DEADLINE_MS`) and kills any process group the thread registered when it exits, so a
judge still running at the deadline does not outlive the hook. The agents and the rest of the
scaffold are unchanged.

## Changes in 0.2.2

The scaffold writes a `CHANGELOG.md` (Keep a Changelog, with the `## [0.1.0]` entry) beside
the README's `## Changes in 0.1.0`, so a scaffolded plugin's first version is written down in the
two places ledger 0.3.6's `gate check` `docs` row reads; the third, the repository README's
bullet for the plugin, is the author's and goes in before the first `gate check`, since the row
fails a new plugin without it (20 files, from 19). The marketplace entry stays for publish
time. The `release-gate` agent's version-match step (check 4) now wants the same three things,
read by the row's rule: a release heading for the version with text under it in
`CHANGELOG.md` and in the README, where a release heading is a heading at any level whose text
starts with `<version>`, `[<version>]`, `Changes in <version>` or `<date> — <version>` (so
`## [<version>]`, `## <version>`, `## Changes in <version>`, `### <version>` and
`### <date> — <version>` count in either file), and the root README naming the version in a
`-` or `*` bullet starting with the plugin's name, on a `Changes in <name> <version>` line, or on
a `Changes in <version>` line under `## <name>`. The checklist is stricter than the row in one
place: it also fails a README heading for a version newer than `plugin.json`'s. The reviewer,
the scaffolder's other files and the runner are unchanged.

## Changes in 0.2.1

The cross-lab reviewer has a review budget (see "Review budget"), so a review loop ends. Three
verdicts, `ship`, `ship-with-limits` and `fix-first`, and `fix-first` only on a finding whose
worst case is data loss, a live-state write outside the plugin's own state, a crash or hang,
wrong-recipient delivery, or a security boundary violation inside the threat model. The
invoking prompt carries a `Threat model:` line, and the reviewer asks for it and stops without
one; findings outside it are `Out of scope`. The repository default is `Threat model: none —
every input is Jo's own; review for correctness and fail-safety, not adversarial inputs`, which
the brief template shows prefilled. Each finding has a one-sentence worst case and a
`new-mechanism` tag, and fixes that add a mechanism are held for Jo. Round 2 verifies the prior
findings only; from round 3 the review is blocking-only. Without an in-scope blocking finding, a
static-only review is now `ship-with-limits`, with `no executable check ran` as its first limit;
an in-scope blocking finding still makes it `fix-first`. Each review opens with a
`## Round <R>` heading, the form the next review's round count reads (a `Round: <R>` line
alone reset the count to round 1), and a prior review with no round heading or `-round<N>` file
name counts as unreadable, so the reset is stated. The release gate, the scaffolder and the
runner are unchanged.

## Changes in 0.2.0

The scaffold meets the five-row gate ledger 0.3.5 runs, not the three-row one. New in the
scaffold: `evals/manifest.json`, one `evals/<event>.scenario.json` stub per event,
`scripts/prune.mjs` and a `state` declaration in `plugin.json`, and `lib/live-run.mjs`, the
scenario runner `e2e/live-run.sh` now hands off to (19 files, from 13). The runner replays
every scenario's hook phase in its own sandbox with no model, then under `claude -p` runs the
pinned CLI-contract session and every scenario with a `session`. A `judge` rubric is graded by
`claude plugin eval`: the runner writes a `case.yaml` (the 2.1.318 case schema, JSON body) and
a `scaffold.sh` from the scenario's `setup` under `<plugin>/live-run-cases-<pid>/` (the CLI
takes only a relative `--eval-dir` inside the plugin), runs the eval with `--no-publish --json`
and reads the verdict from the JSON, never the exit code (a case that fails to load exits 0),
and removes the directory whatever happened; the operator-gated tools the scenario's
`allowedTools` names (Bash, Write, Edit, WebFetch, `mcp__*`) are granted with `--allow-tools`.
Live sessions run with `SHELL=/bin/bash` pinned: the CLI snapshots the user's shell at startup
and sources its rc, and given `sh` it falls back to zsh (measured on 2.1.318: `$SHELL` inside
the Bash tool was `/bin/zsh`, with `ZDOTDIR` unset and set alike), so a zsh rc that writes under
the sandbox's `XDG_CONFIG_HOME` (thefuck's settings, measured) read as the plugin's own write;
bash with no rc writes nothing. A judge scenario the eval could not grade (no `claude`, not
logged in, an API error) leaves the run `unavailable` (exit 75), never a pass, even when the
contract session passed. The scaffolder's CLI guard compares real paths on both sides
(`realpathSync` of `argv[1]` and of the module), the fix ledger 0.3.5 and the other plugins
carry for their hooks: node resolves the main module through symlinks, so the earlier string
compare made the scaffolder a silent no-op when reached through one (macOS's `/var/folders`
tmpdir included), exiting 0 with nothing written. `test/live-run.test.mjs` is new; the scaffold
test runs a scaffold end to end in a fresh repository through `ledger gate check` and `ledger
canary run`.

## Changes in 0.1.2

Two agents, `cross-lab-reviewer` and `release-gate` (see "Agents"): the Codex review brief and
the release checklist that were written by hand for each plugin release, as files. Neither runs
code from the checkout unless the invoking prompt says `execute: <sha>` for the exact head sha,
and then only in a credential-free `env -i`; both check one snapshot of the head sha, written
blob by blob with `git cat-file` and checked blob by blob against its id, so no hook, filter
driver or attribute conversion runs, even when attributes or config change mid-run, and a
substituted object or a name the volume folds is refused. Every git call, `status` and `log`
included, goes through one pinned function, so no fsmonitor, gpg or pager helper from the
repository's config runs. The release gate reports `ledger gate check` unavailable rather than
run it against live `HEAD`. The scaffolder and the runner are unchanged.

## Changes in 0.1.1

The scaffold lands in the `plugins/` of the git repository the cwd is in (`git rev-parse
--show-toplevel`), never beside the kit: from the marketplace install 0.1.0 wrote into the plugin
cache, and from a checkout into whichever checkout held the kit. A cwd in no git repository is
refused before anything is written, naming `--dest`. The template `e2e/live-run.sh` unsets
`LEDGER_DB`, `LEDGER_CONFIG` and `LEDGER_ENABLED` before setting its own state directory, so a
caller's store is never the one a canary run touches.

## Changes in 0.1.0

First release, with ledger 0.3.3's plugin gate.
