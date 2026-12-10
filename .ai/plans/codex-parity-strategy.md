# Plan: run Jo's jo-wolff-plugins, hooks and MCP servers in Codex

Shared task #1 in the Band room. Branch `codex-parity-strategy`, cut from `origin/main` at `2b9522d`.
Author: Plan Author. Status: first version, not yet reviewed.

All Codex behaviour below is for **codex-cli 0.159.3**, the version installed on this machine (`codex --version`). The source receipts refer to `openai/codex` at tag `rust-v0.159.3`, sparse-cloned to `/tmp/codexsrc/codex` during research (commit `01fc69f4`); paths below are relative to `codex-rs/` in that clone. The published docs describe 0.175 and differ in places. Where they differ, this plan follows the source.

## Scope

The ticket has no "Done when" lines. These are drawn from Jo's request ("none of my jowolff-plugins, or hooks, or mcp's run in codex - i would like us to solve that") and the manager's brief:

- **DW1.** Every plugin in this repository's marketplace either works in Codex or declares in its README what does not and why.
- **DW2.** The hooks those plugins register fire in Codex wherever Codex has an equivalent event and tool.
- **DW3.** The MCP servers Jo uses in Claude Code are available in Codex.
- **DW4.** The plan has been reviewed by the Plan Reviewer before it reaches Jo.

DW1–DW3 are proposed and have not been confirmed by the manager. D3 and D9 explain why.

## Out of scope

- **Claude.ai account connectors** (Gmail, Drive, Calendar, Figma, Vercel and the rest). They belong to the claude.ai account and are not configured on this machine. Codex has its own curated plugins for several of them, such as `linear` and `gmail` under `~/.codex/plugins/cache/openai-curated-remote/`. These would be a separate ticket if Jo wants parity.
- **Jo's own Claude Code settings hooks** under `~/.claude/orchestrator/hooks/`, the Lintel orchestrator's. They are not in this repository. The two settings hooks that matter cross-tool, moshi and herdr, are already in `~/.codex/hooks.json`.
- **Plugins from other marketplaces** (`claudex-loop`, `typesafe`, `egm`, `band-peer`). Not this repository's.
- **Upgrading Codex** past 0.159.3. See D7.

## Findings

- **F1. Codex reads this repository's Claude-format packaging as it is. No adapter or repackaging is needed to install it.**
  - Marketplace discovery includes `.claude-plugin/marketplace.json` (`core-plugins/src/marketplace.rs:20-25`).
  - The plugin manifest lookup falls back to `.claude-plugin/plugin.json` when there is no `.codex-plugin/plugin.json` (`exec-server-protocol/src/protocol.rs:49-53`).
  - Plugin hook processes get both `PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT` (`hooks/src/engine/discovery.rs:265-270`, commented "For OOTB compat with existing plugins").
  - This already happens on this machine. `newdle@contextpress` is a Claude-format plugin with only `.claude-plugin/` manifests (`~/.codex/.tmp/marketplaces/contextpress/plugins/newdle/`). It is installed from a git marketplace (`~/.codex/config.toml`, `[marketplaces.contextpress]`), and its hooks carry trust hashes (`[hooks.state."newdle@contextpress:hooks/hooks.json:…"]` in the same file).

- **F2. Jo's premise is mostly a missing install, not a missing capability.**
  - `~/.codex/config.toml` has no `jo-wolff-plugins` marketplace and no `@jo-wolff-plugins` plugin entry. `codex plugin marketplace list` shows only `openai-bundled`, `contextpress` and `openai-curated`.
  - Hooks are on (`[features] hooks = true`) and do run: `~/.codex/logs_2.sqlite` has `hook/completed` events from 2026-12-09.
  - Codex already has three of Jo's four Claude user-scope MCP servers. `~/.claude.json` `mcpServers` has `newdle-mastra`, `linear`, `ctx` and `rea`; `~/.codex/config.toml` has `[mcp_servers.newdle-mastra]`, `[mcp_servers.linear]` and `[mcp_servers.rea]`. **Only `ctx` is missing.**

- **F3. Installed as they are, two plugins get no hooks in Codex at all.**
  - Codex's hooks-file type allows only `description` and `hooks` at the top level and rejects anything else (`#[serde(deny_unknown_fields)]` on `HooksFile`, `config/src/hook_config.rs:11-17`). A parse failure drops the whole file with a warning (`hooks/src/engine/discovery.rs:359-367`; the plugin path parses the same type, `core-plugins/src/loader.rs:1265`).
  - `brb` (`plugins/brb/hooks/hooks.json:2`) and `ledger` (`plugins/ledger/hooks/hooks.json:2`) both have a top-level `"modules"` key, which is Claude Code's mod registration. So neither plugin would load any hook in Codex.

- **F4. ledger's handler form would not run in Codex even if its file loaded.** It writes `"command": "node", "args": [...]` (`plugins/ledger/hooks/hooks.json:7`). Codex's command handler has no `args` field (`config/src/hook_config.rs:160-180`), so Codex would run bare `node`. The other plugins use the single-string form, for example `plugins/brb/hooks/hooks.json:9`.

- **F5. Unknown event names are dropped silently, not fatally.** The event map, `HookEventsToml` (`config/src/hook_config.rs:34-60`), has no `deny_unknown_fields`, and it lists exactly 12 events: PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Stop, Interrupt. So these entries simply never fire in Codex:
  - `PostToolUseFailure` in ctx-watch (`plugins/ctx-watch/hooks/hooks.json:25`) and ledger (`plugins/ledger/hooks/hooks.json:34`)
  - `PostModelSwitch` in coordinator (`plugins/coordinator/hooks/hooks.json:3`)
  - ctx-watch's per-handler `"if"` key (`plugins/ctx-watch/hooks/hooks.json:31`). It is ignored rather than rejected, because the command variant is not strict. That means the handler runs on every failure it matches, not only `ctx` ones. It is moot while its event does not exist.

- **F6. Tool names and inputs differ.** Codex hooks docs (https://learn.chatgpt.com/docs/hooks, fetched this session) say:
  - Shell calls match as `Bash`.
  - `apply_patch` matches as `apply_patch`, `Edit` or `Write`.
  - `spawn_agent` also matches `Agent`.
  - Hosted tools such as WebSearch do not fire hooks.

  Three consequences for the plugins:
  - **pattern-check, paired-coding and delegation read `tool_input.file_path`.** The pattern-check comment at `plugins/pattern-check/hooks/pattern-check-pretooluse.mjs:8-10` documents that assumption. `apply_patch` carries a patch, not a path, so these gates would match the call and then see no path.
  - **Nothing in Codex is named `AskUserQuestion`,** which ledger matches (`plugins/ledger/hooks/hooks.json:20`).
  - **delegation's `mcp__ccd_session__start_session` matcher** (`plugins/delegation/hooks/hooks.json:19`) is Claude-desktop-only.

- **F7. Stop checkers read Claude's transcript, but Codex hands them the message directly.**
  - 10 of the 14 plugins read `transcript_path` outside tests (count by grep per plugin). For example, output-types reads it at `plugins/output-types/hooks/output-types-stop.mjs:72`.
  - Codex's Stop input has a required `last_assistant_message` (`hooks/schema/generated/stop.command.input.schema.json:20,53`). output-types' SubagentStop hook already falls back to that field (`plugins/output-types/hooks/output-types-subagent-stop.mjs:10`).
  - Codex's `transcript_path` format is not verified (see Unverified).

- **F8. Codex's hook output is strict.** Every generated output schema has `additionalProperties: false` (research report, schema dump over `hooks/schema/generated/`).
  - `permissionDecision: "ask"`, the legacy `decision: "approve"`, `continue: false`, `stopReason` and `suppressOutput` are parsed but not supported. A hook returning them is marked failed and the tool call proceeds (hooks docs).
  - Whether an *unknown* field fails the hook run or is ignored is unverified.
  - Deny shapes Codex honours: `hookSpecificOutput.permissionDecision: "deny"`, legacy `decision: "block"`, and exit code 2.

- **F9. Plugins cannot carry agents in Codex.** The manifest fields are `name, version, description, keywords, skills, mcpServers, apps, hooks, interface, extensions` (`core-plugins/src/manifest.rs:45-70`), with no `agents` field. Codex agents are standalone TOML files under `~/.codex/agents/` with required `name`, `description` and `developer_instructions` (https://learn.chatgpt.com/docs/agent-configuration/subagents, fetched; `agent-roles/src/agent_role_config.rs:151`). This affects delegation's 11 agents and plugin-kit's 2 (`plugins/delegation/agents/`, `plugins/plugin-kit/agents/`).

- **F10. Skills carry over unchanged.** Plugin skill roots are loaded by default from `skills/` (`core-plugins/src/loader.rs:67-70`). The parser requires only a non-empty `description` and ignores other frontmatter keys (`skills/src/parser.rs:4-20,64-84`). Skill *bodies* that tell the agent to use Claude tools (`Agent`, `AskUserQuestion`) are a content question, not a loading one.

- **F11. The OMP precedent applies only in part.** OMP needed a TypeScript extension per plugin because OMP has its own event API (`plugins/i-have-audhd/omp/REGISTRATION.md`). Codex runs the same `hooks.json` command hooks, so the per-plugin adapter module is unnecessary. What does carry over is the harness-tag pattern. Plugins already branch on `I_HAVE_AUDHD_HARNESS` and `BRB_HARNESS` (grep over `plugins/*/**.mjs`), and that is how Codex-specific behaviour should be selected.

- **F12. newdle overlaps with jo-wolff-plugins in Codex.** `newdle@contextpress` is enabled in Codex (`~/.codex/config.toml`). It ships its own `output-types-inject` and `delegation-guard` hooks (`~/.codex/plugins/cache/contextpress/newdle/0.2.175/hooks/hooks.json`). Jo's `~/.claude/CLAUDE.md` says the newdle copy is disabled in Claude Code because the jo-wolff-plugins one is the contract. Installing both in Codex would inject and check twice. See D8.

- **F13. A built-in `/import` exists, but it is a one-time copy.** https://learn.chatgpt.com/docs/import (fetched) maps Claude plugins, hooks, MCP configuration, subagents and commands to Codex equivalents. Only the desktop app keeps imported work in sync. An import has run on this machine before: `~/.codex/external_agent_session_imports.json` has 49 records, and `state_5.sqlite` `external_agent_config_imports` has two rows.

## Decisions

| id | Decision | Class | Reason / what changes if wrong |
|---|---|---|---|
| D1 | This run is plan only. Nothing in `~/.codex`, `~/.claude` or any installed plugin changes; no push, no PR. | directed (manager) | — |
| D2 | **Strategy:** install this repository's existing Claude-format marketplace natively in Codex, and fix compatibility inside the plugins. No per-plugin adapter like OMP's, and no `/import`. | recommended | F1 shows Codex loads the packaging as it is, and newdle proves it on this machine. `/import` (F13) copies once, so plugin releases would stop reaching Codex. An OMP-style adapter (F11) duplicates what Codex already does. If the U1 probe shows `CLAUDE_PLUGIN_ROOT` not expanding in command strings, the hooks files need the `PLUGIN_ROOT` form; nothing else in this decision changes. |
| D3 | **Scope:** all 14 plugins, worked in tiers (U4–U8). For each plugin, "works in Codex" means its hooks fire on Codex's equivalent event and tool, and tests pinned to captured Codex payloads prove it. Anything with no Codex equivalent gets a README line instead. | recommended | Jo said "none of my plugins", which is all of them. Tiers order the work by how little each plugin needs. If Jo wants a subset first, cut at a tier boundary. |
| D4 | **MCP scope:** add `ctx` to Codex. Leave claude.ai connectors and the existing three servers alone. | recommended | F2: only `ctx` is missing. Connectors are out of scope (see above). |
| D5 | **A Codex-only hooks file only where Claude's cannot load.** brb and ledger get a `.codex-plugin/plugin.json` whose `hooks` entry points at `hooks/hooks.codex.json`. Every other plugin keeps one `hooks.json`. | settled (by code) | Codex prefers `.codex-plugin/plugin.json` to `.claude-plugin/plugin.json` (`exec-server-protocol/src/protocol.rs:49-53`) and honours a `hooks` override in it (hooks docs). Claude Code never reads `.codex-plugin/`. The `modules` key cannot be removed, because it is how Claude Code registers the mods. |
| D6 | **ledger's `command` + `args` handlers become single command strings.** | settled (repo convention) | The other 13 plugins use the string form (F4). Claude Code accepts both, so Claude behaviour is unchanged. |
| D7 | **Target codex-cli 0.159.3.** | assumed | It is the installed version. `~/.codex/version.json` shows 0.174.0 available. If Jo upgrades, re-run the U1 probe and diff the captures. The docs list `PreModelRequest`/`PostModelRequest` events that 0.159.3 lacks. |
| D8 | **What happens to `newdle@contextpress` in Codex when jo-wolff-plugins goes in?** | **unresolved, Jo's call** | Recommended: disable newdle in Codex, matching Claude Code. Blocks U10 only, not the build. |
| D9 | **Jo's tolerance for partial parity**, such as a plugin that installs but whose gate cannot see `apply_patch` paths yet. | **unresolved, Jo's call** | Recommended: D3's definition, with a README line per gap. Doesn't block the build; it decides what ships to Jo at U10. |
| D10 | **The shared Codex-compat code is a module in `plugins/plugin-kit/lib/`, copied into each plugin that needs it.** | settled (repo convention) | plugin-kit "holds the shared libraries … the other plugins copy" (`.claude-plugin/marketplace.json`, plugin-kit entry). `hook-runner.mjs` is already distributed this way. |
| D11 | **How the U1 probe gets a Codex session without touching Jo's `~/.codex`.** | **unresolved, manager's call** | A live hook needs an authenticated Codex turn. Installing a plugin and trusting its hooks writes to config. Options: Jo runs a handed-over probe script; or an isolated `CODEX_HOME` given a copy of Jo's auth, which is a credential copy needing approval. Recommended: a handed-over script Jo runs, matching how Jo already runs Band scripts. Blocks U1. |

## Units

Units are listed in build order. Each unit lists what changes, what proves it, and what must stay true.

**Invariant for every unit:** Claude Code behaviour is unchanged. Each touched plugin's existing suite (`cd plugins/<p> && node --test`) passes on the same inputs with the same outputs. Codex-specific behaviour is selected only when the harness is detected as Codex, never by default. All hooks remain fail-open per `AGENTS.md` items 2 and 6.

### U1. Capture what Codex 0.159.3 actually sends and accepts

Blocked by D11. Measurement only; no product code.

- **Changes:** a capture script beside the tests in `plugins/plugin-kit/test/codex-capture/`, run by hand and kept out of `node --test`, per `AGENTS.md` item 4. It also adds the saved fixtures under `plugins/plugin-kit/test/fixtures/codex-0.159.3/`.
- **Proof:** fixtures exist for:
  - SessionStart, UserPromptSubmit, Stop and SubagentStop
  - PreToolUse and PostToolUse for a shell call, an `apply_patch` call and a `spawn_agent` call
  - PreCompact
  - the file at `transcript_path`, or its absence
  - the env a plugin hook sees: `PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, and whether `${CLAUDE_PLUGIN_ROOT}` inside a command string expanded
  - for each output shape the plugins emit today (one per event), whether Codex applied it, ignored it or marked the run failed
- **Must stay true:** Jo's `~/.codex` is byte-identical before and after, unless D11 rules otherwise. Repeated runs give the same captures apart from ids and timestamps.

### U2. Make every plugin's hooks load in Codex

- **Changes:**
  - ledger's handlers become single command strings (D6).
  - brb and ledger each get `.codex-plugin/plugin.json` and `hooks/hooks.codex.json`, which is their `hooks.json` minus `modules` (D5).
  - plugin-kit gains a check that, for every plugin, the hooks file Codex will load passes Codex's shape: top-level keys ⊆ `{description, hooks}`, and handler keys ⊆ the command variant's fields from `config/src/hook_config.rs:160-180`.
    - The check reports, as a warning, each event Codex lacks (F5).
    - It fails when `hooks.codex.json` has drifted from `hooks.json` other than in the allowed differences.
  - plugin-kit's release-gate version match includes `.codex-plugin/plugin.json` where one exists.
- **Proof:** the check passes for all 14 plugins and fails on a fixture carrying a top-level `modules` key. Claude Code still loads brb's and ledger's mods (existing e2e suites).
- **Must stay true:**
  - Claude Code reads exactly the files it read before.
  - A plugin without `.codex-plugin/` is loaded by Codex from `.claude-plugin/`, unchanged.

### U3. Shared Codex-compat module

Blocked by U1, because its shapes come from the fixtures.

- **Changes:** `plugins/plugin-kit/lib/harness.mjs` (D10), which:
  - detects Codex from a signal U1 shows to be present only in Codex, such as a payload field or an env var. Which signal is decided by U1's fixtures, not here.
  - returns the file paths an `apply_patch` input touches
  - returns the shell command from either harness's shell-tool input
  - returns the spawned agent's brief from `spawn_agent`'s input
  - returns the last assistant message as `last_assistant_message` on Codex, or the transcript read on Claude Code
  - strips output fields Codex does not support (F8) before printing
- **Proof:** unit tests over the U1 fixtures and the existing Claude fixtures. Each accessor returns the same answer for the equivalent Claude and Codex call.
- **Must stay true:**
  - On a Claude payload every accessor returns exactly what the plugin's current code computes.
  - On empty, malformed or unrecognised input it returns "unknown", never throws, and never selects the Codex path.

### U4. Tier A: plugins that need only loading and an install

The plugins are as2-skills, reminders-review, plugin-kit (skills), and the SessionStart and UserPromptSubmit injectors in output-types, i-have-audhd, ask-graham and coordinator.

- **Changes:**
  - Use U3's output stripping where a U1 capture shows a field rejected.
  - Add a README "Codex" section listing what does not carry over: coordinator's `PostModelSwitch` (F5), and skill text that names Claude-only tools (F10).
- **Proof:** one live Codex run per plugin that shows its injected context in the session. This is the Codex counterpart of `AGENTS.md` item 5. Its transcript is saved beside the Claude one.
- **Must stay true:** a plugin injects once per event, never twice.

### U5. Tier B: Stop and SubagentStop checkers

The plugins are output-types, i-have-audhd, ask-graham's stop check, brb and continuity.

- **Changes:** read the message under review through U3's accessor.
- **Proof:** for each checker, a test where the U1 Stop fixture carries a message the checker must flag, and the checker's output under the Codex tag is the warning or block it gives on the equivalent Claude transcript.
- **Must stay true:**
  - A block on Codex is a Stop `decision: "block"` with the reason. Codex continues with the reason as the prompt (hooks docs), so the block-loop limit each plugin already enforces must still hold.
  - Codex's `stop_hook_active` (required in `stop.command.input.schema.json:39,57`) is honoured, as on Claude Code.

### U6. Tier C: tool-boundary gates

The plugins are pattern-check, paired-coding, delegation and ledger.

- **Changes:**
  - pattern-check and paired-coding take paths from U3 for `apply_patch`.
  - delegation reads `spawn_agent` briefs through U3, and the Codex hooks file omits the `mcp__ccd_session__start_session` matcher.
  - ledger drops `AskUserQuestion` on Codex and lists it in the README (F6). U1 shows whether Codex has a question tool a hook can see. If it does, that is a follow-up, not this unit.
  - ctx-watch: `PostToolUseFailure` has no Codex event (F5). Its README says mid-session repair runs only on Claude Code.
- **Proof:**
  - A Codex `apply_patch` fixture touching a file outside the agreed set is denied by paired-coding while engaged and allowed otherwise.
  - pattern-check holds the same distinct-file count across `apply_patch` and Claude Edit/Write.
  - delegation refuses a `spawn_agent` fixture missing `## How it fails`.
- **Must stay true:**
  - A gate never denies on its own error (AGENTS.md item 6; paired-coding's engaged state is the stated exception).
  - A multi-file `apply_patch` counts every file it touches, not only the first.

### U7. Agents as Codex TOML

- **Changes:** a generator in plugin-kit writes one TOML per agent from delegation's 11 and plugin-kit's 2 agent `.md` files, carrying `name`, `description` and `developer_instructions` (F9) to a staging directory in the repository. Model: omit, so the agent inherits Codex's default. Claude model names (`opus`, `sonnet`) have no Codex meaning. *Recommended:* the alternative is a mapping table nobody has asked for.
- **Proof:** a test that every generated TOML parses and has the three required fields non-empty, and that regenerating from unchanged `.md` files is byte-identical.
- **Must stay true:** the `.md` files are the single source. A TOML is never edited by hand.

### U8. Dropped

Merged into U6: ctx-watch's only Codex gap is its `PostToolUseFailure` hook.

### U9. Add `ctx` to Codex's MCP servers

Independent of U1–U7, so it can ship first.

- **Changes:** a handed-over zsh script in `/Users/jowolff/agent-scratch/jo-wolff-plugins/` that runs `codex mcp add ctx -- <the command and args from ~/.claude.json mcpServers.ctx>`.
- **Proof:** `codex mcp list` shows `ctx`, and a Codex session can call one `ctx` tool.
- **Must stay true:** `ctx`'s Claude Code entry is untouched. The script is idempotent: a second run leaves exactly one `ctx` entry.

### U10. Install in Jo's Codex

Blocked by D8 and D9, and by U2 at minimum.

- **Changes:** a handed-over zsh script that:
  - runs `codex plugin marketplace add thewolff/jo-wolff-plugins`
  - runs `codex plugin add <p>@jo-wolff-plugins` for each plugin D9 says ships
  - applies D8
  - copies U7's agent TOML files into `~/.codex/agents/`

  It ends with the instruction to trust the new hooks in `/hooks`. Hooks run only after Jo trusts them (hooks docs; `hooks/src/engine/discovery.rs:794-811`).
- **Proof:**
  - `codex plugin list` shows each plugin installed and enabled.
  - After trust, one Codex session shows a SessionStart injection from output-types and a Stop check from i-have-audhd.
- **Must stay true:** the script is idempotent, and every step it takes has a stated undo (`codex plugin remove`, `codex plugin marketplace remove jo-wolff-plugins`, removing the copied TOML files).

### U11. Test bar and docs

- **Changes:**
  - `AGENTS.md` item 5 gains a Codex live run (`codex exec` in a throwaway repo) for any plugin that claims Codex support.
  - The marketplace description in both `.claude-plugin/marketplace.json` and `.omp-plugin/marketplace.json` says Codex as well as Claude Code and OMP.
  - Each plugin's README gains a "Codex" section (from U4–U6).
- **Proof:** release-gate passes on the changed plugins.
- **Must stay true:** nothing in a README claims Codex support that a U4–U6 proof does not show.

## Final gate

- `cd plugins/<p> && node --test` passes for every plugin touched, run from each plugin's folder (AGENTS.md).
- U2's Codex shape check passes for all 14 plugins.
- One live Codex run per plugin claiming support. Pass means its transcript shows the hook's effect: an injected context, a check's warning or block, or a gate's denial on the fixture case.
- plugin-kit release-gate passes for each version-bumped plugin.

## Unverified

- **Whether `${CLAUDE_PLUGIN_ROOT}` in a command string expands under Codex.** Codex sets the env var (F1), but whether the command is run through a shell was not read. It is settled by U1's env capture. newdle relies on it, and its hooks are trusted on this machine, but no captured run shows a newdle hook's output.
- **The format of Codex's `transcript_path`.** Rollouts on this machine appear migrated to `~/.codex/thread_history_1.sqlite`, so the path may not exist. Settled by U1.
- **Whether an unknown output field fails a Codex hook run or is ignored.** Settled by U1.
- **Whether `spawn_agent` matches the `Agent` matcher at 0.159.3.** The docs say yes; research did not find the alias in the 0.159.3 source. Settled by U1.
- **The input field names for Codex's shell and `apply_patch` tools.** Settled by U1.
- **Whether Codex's SubagentStop honours exit code 2.** Not read. Settled by U1.
- **Whether a Codex question tool fires hooks** (ledger's `AskUserQuestion` counterpart). Settled by U1.
