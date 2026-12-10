# Codex capture (plan unit U1)

Records what Codex 0.175.0 sends to plugin hooks and MCP servers, and what it does with each
hook output the plugins in this repository emit. The fixtures it writes, under
`../fixtures/codex-0.175.0/`, are what the Codex compatibility code is tested against
(AGENTS.md item 4: parsers of another tool's output are tested against captured output).

Run by hand only, never by `node --test`. Each `.mjs` here exits at once when
`NODE_TEST_CONTEXT` is set.

| File | What it is |
|---|---|
| `capture.mjs` | `smoke` installs the probe into the throwaway Codex home and runs one turn, printing the thread id; `run --out <dir>` runs the capture sessions, writes redacted fixtures and `coverage.md`, and exits 3 when any item is missing |
| `record.mjs` | the probe plugin's hook command: saves each payload, its environment's plugin-root variables, and a copy of the transcript, then returns the output the capture assigned to that event |
| `mcp-echo.mjs` | a stdio MCP server with one read-only tool, `probe_echo`; saves every request Codex sends it, `_meta` included |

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
