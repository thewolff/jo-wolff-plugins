# Visual Proof

When an agent has changed something you can see, its last message shows you a screenshot or video taken after the change, or says in one line why there is nothing to show.

## Install

On Claude Code:

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install visual-proof@jo-wolff-plugins
```

On OMP, from a shell, once the plugin has its entry in `.omp-plugin/marketplace.json`:

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install visual-proof@jo-wolff-plugins
```

OMP does not run `hooks/hooks.json`: on OMP only the skill loads, until the plugin ships an
extension under `omp.extensions` in its `package.json`.

## What it does

(One paragraph per hook and skill: the rule, the text it shows, the way out.)

## How it fails

Every hook runs under `lib/hook-runner.mjs` and exits 0 whatever happens; a fault is one line in
`${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log` and a `systemMessage`. The full table is
[HOW-IT-FAILS.md](HOW-IT-FAILS.md). `test/hook-contract.test.mjs` proves the five fault inputs;
`evals/manifest.json` declares what each hook can answer and `evals/post-tool-use.scenario.json` is the first
scenario that proves it; `e2e/live-run.sh` runs every scenario for the nightly canary; the
`state` field of `.claude-plugin/plugin.json` names what the plugin keeps outside the worktree
and `scripts/prune.mjs` removes what is older than its retention.

## Changes in 0.1.0

First release.
