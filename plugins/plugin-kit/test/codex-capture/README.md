# Codex capture (plan unit U1)

Records what Codex 0.175.0 sends to plugin hooks and MCP servers, and what it does with each
hook output the plugins in this repository emit. The fixtures it writes, under
`../fixtures/codex-0.175.0/` (first run) and `../fixtures/codex-0.175.0-run2/` (second run), are what the Codex compatibility code is tested against
(AGENTS.md item 4: parsers of another tool's output are tested against captured output).

Run by hand only, never by `node --test`. `capture.mjs`, `record.mjs` and `mcp-echo.mjs` exit at
once when `NODE_TEST_CONTEXT` is set; `analyze.mjs` and `redact.mjs` only export functions, which
`../codex-capture.test.mjs` tests with synthetic positive and negative controls.

| File | What it is |
|---|---|
| `capture.mjs` | `smoke` installs the probe into the throwaway Codex home and runs one turn, printing the thread id; `run --out ../fixtures/codex-0.175.0-run2` (no other path; refused when it already has files) runs the capture sessions, writes redacted fixtures and `coverage.md` to a staging folder, checks them for the login's own values and the home path, then copies them in, and exits 3 when any item is missing; `dispose`, run by the runner before logout, overwrites every copy of the login's values outside `auth.json` |
| `analyze.mjs` | pure: turns the records into coverage items, separating trigger, observed result, Codex-failed hook and missing; the three plan-repair gates are read structurally (transcript call records, `_meta` ids equal to the hook's, an injected continuation's UserPromptSubmit count) |
| `redact.mjs` | redaction by key and pattern, the login's own values removed wherever they appear, and `scrubSecrets` for `dispose` |
| `record.mjs` | the probe plugin's hook command: saves each payload, its environment's plugin-root variables, and a copy of the transcript, then returns the output the capture assigned to that event |
| `live-part4.mjs` | the live checks of plan part 4 (U4 injectors and skills, U5 compaction) and part 3's R14 (each recorder in a real session), run only by the handed-over `codex-part4-live.zsh`; `smoke` runs one turn with no plugin and prints the thread id, `run --out <dir>` installs one plugin at a time and writes pass or fail per check (no transcripts) to `results.md` and `results.jsonl`, exit 3 when any check fails |
| `live-evidence.mjs` | pure readers `live-part4.mjs` judges each row by: developer messages, a reader command on a SKILL.md, a compaction then a restore, a recorded tool-call line; a row whose session failed is `unknown: session failed` |
| `mcp-echo.mjs` | a stdio MCP server with one read-only tool, `probe_echo`; saves every request Codex sends it, `_meta` included |

**Retired (2026-12-11).** Both handed-over runners that call `capture.mjs finalize`, `codex-capture-run.zsh` and `codex-part4-live.zsh`, refuse to run: the wipe can follow a hard link out of the throwaway home and overwrite a file elsewhere (Code Reviewer's receipt, `.review-10-proof/dir-final-git-integrity.json` in the review worktree). The fixtures and the part 4 results they produced stay valid; a future live run needs a new runner whose cleanup never overwrites a multiply-linked file.

It needs a logged-in Codex home that is not `~/.codex`. The handed-over runner,
`codex-capture-run.zsh` in `~/agent-scratch/jo-wolff-plugins/`, makes one, guards `~/.codex`,
and moves it to the Trash afterwards. `capture.mjs` refuses on its own (exit 2) when
`CODEX_HOME` is unset, or is `REAL_CODEX_HOME` (default `~/.codex`) or inside it.

Sessions run with `codex exec --dangerously-bypass-hook-trust`, so the probe's untrusted hooks
run for that invocation only and no trust hash is written.

## When this can't run

- `codex` missing or not 0.175.0: `capture.mjs` exits 1 naming the version. The fixtures folder
  is named for the version, so capture for another version means a new folder.
- Not logged in: every model turn fails. Lifecycle hooks that run before the model, plugin-root
  expansion, the hooks-path override and the prompt-input listing are still captured. Everything
  else is reported `missing` in `coverage.md`.
- The model does not make a requested call (no `spawn_agent`, no MCP call): that item is
  `missing`. Rerun the capture.
- Redaction leaves the home path in a file: `capture.mjs` exits 1 naming the file, and nothing
  should be committed from that run.

The MCP calls go to the probe echo server, not ctx: it saves each request exactly as Codex sent
it. ctx itself is proved by the ctx MCP script's live check (plan U9).
