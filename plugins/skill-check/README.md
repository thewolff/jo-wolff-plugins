# Skill Check

Asks the agent to name the skills that apply before it works, and records whether it did.

## Install

On Claude Code:

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install skill-check@jo-wolff-plugins
```

On OMP, from a shell, once the plugin has its entry in `.omp-plugin/marketplace.json`:

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install skill-check@jo-wolff-plugins
```

OMP does not run `hooks/hooks.json`: on OMP only the skill loads, until the plugin ships an
extension under `omp.extensions` in its `package.json`.

## What it does

**UserPromptSubmit.** On a work prompt it adds one line for the agent: `skill-check: before your
first tool call this turn, check your skill list for skills that apply to this request…`, and
writes a marker for the turn under `${XDG_STATE_HOME:-~/.local/state}/skill-check/turns/`. Short
acknowledgements, slash commands, Stop-hook feedback, brb words, Band permission answers and
turns another agent's message opened (a subagent hand-back or a peer session's message) are
skipped (the marker says `skip` and why). Band messages from people and from agents are both
checked.

**Stop.** For a checked turn it walks the turn once and writes one verdict: `pass-skill` (a skill
was loaded), `pass-statement` or `pass-none` (a `Skills:` line in the reply or in a Band reply),
`exempt-notools` (no tool calls), `fail`, or `unchecked` (the turn could not be read). In
`observe` mode, the default, that is all. In `block` mode a `fail` turn is sent back once, only
after the block is recorded, with a reason that says how to turn blocking off.

**Config.** `~/.config/skill-check/config.json`: `{"mode": "observe"}` (`off`, `inject`,
`observe` or `block`), `minToolCalls` (default 1), `retentionDays` (default 30, minimum 14).
`SKILL_CHECK=off` turns everything off without reading the file.

**Measure.** `node scripts/measure.mjs --hours 168` prints marker and verdict coverage, the share
of usable checked Band turns that pass, Skill calls from the records and from the transcripts,
and recorded blocks. `--sample pass-none 20` prints turns with their request text for a manual
check.

**Codex.** A Codex-only recorder keeps this plugin's own tool log; the Stop hook reads it with
`last_assistant_message`. Until live captures confirm the detectors, a Codex `fail` is recorded
and never blocked.

## How it fails

Every hook runs under `lib/hook-runner.mjs` and exits 0 whatever happens; a fault is one line in
`${XDG_STATE_HOME:-~/.local/state}/skill-check/errors.log` and a `systemMessage`. The full table is
[HOW-IT-FAILS.md](HOW-IT-FAILS.md). `test/hook-contract.test.mjs` proves the five fault inputs;
`evals/manifest.json` declares what each hook can answer and `evals/prompt-work-injects.scenario.json` is the first
scenario that proves it; `e2e/live-run.sh` runs every scenario for the nightly canary; the
`state` field of `.claude-plugin/plugin.json` names what the plugin keeps outside the worktree
and `scripts/prune.mjs` removes what is older than its retention.

## Changes in 0.1.0

First release.
