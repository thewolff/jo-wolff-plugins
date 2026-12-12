# Part 4 live run, Codex 0.175.0

Run by Jo on 2026-12-11 with `codex-part4-live.zsh` (runner SHA-256 b975ffaf…f668) at branch commit 2dbc7ee. `results.md` and `results.jsonl` are copied unchanged from the runner's output folder. They hold verdicts only: no transcript, model output or login value.

52 of 71 rows passed. The 19 others are the `U4 skill loaded` rows, each `unknown: skill read not observed` with its session found and exit 0. No structured shell call whose own output showed the skill's `name:` line was found. Code mode (`custom_tool_call` exec, as in the earlier captures) is the expected reason, but it was not checked: the session rollouts were in the throwaway home, not in these results.

The run's cleanup failed after the checks (a read-only git object stopped the whole-file wipe); that is fixed separately and does not affect these rows.
