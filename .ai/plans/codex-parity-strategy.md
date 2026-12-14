# Plan: run Jo's jo-wolff-plugins, hooks and MCP servers in Codex

Shared task #1 in the Band room. Branch `codex-parity-strategy`, cut from `origin/main` at `2b9522d`.
Author: Plan Author. Status: v6, the plan repair cycle (shared task #6). v2 applied the R1 ruling, v3 the Plan Reviewer's R2–R5, v4 R6 and the D11 ruling, and v5 corrected R2 and R7. v6 replaces transcript-read tool history with a hook-recorded tool log (Jo's decision, 2026-12-10, "Record calls from hooks"), records the rulings made since `f6fce2e`, and marks the U1 questions the captures settled. Changed lines are marked (v6). v7 (Jo's second revision, scoped to the Plan Reviewer's R8–R14 on task #6) is marked (v7, Rn).

(v6) **The target is codex-cli 0.175.0** (D7, ruling since `f6fce2e`). Codex behaviour that later units rely on is settled by the U1 captures of 0.175.0, cited by fixture file under **U1 results** below. The paragraph that follows is the v1 basis, kept for its source receipts. Where a capture contradicts it, the capture wins.

v1 basis: all Codex behaviour below was for **codex-cli 0.159.3**, the version installed on this machine at the time (`codex --version`). The source receipts refer to `openai/codex` at tag `rust-v0.159.3`, sparse-cloned to `/tmp/codexsrc/codex` during research (commit `01fc69f4`); paths below are relative to `codex-rs/` in that clone. The published docs describe 0.175 and differ in places. Where they differ, this plan follows the source.

## Scope

The ticket has no "Done when" lines. These are drawn from Jo's request ("none of my jowolff-plugins, or hooks, or mcp's run in codex - i would like us to solve that") and the manager's brief:

- **DW1.** Every plugin in this repository's marketplace either works in Codex or declares in its README what does not and why.
- **DW2.** The hooks those plugins register fire in Codex wherever Codex has an equivalent event and tool.
- **DW3.** The MCP servers Jo uses in Claude Code are available in Codex.
- **DW4.** The plan has been reviewed by the Plan Reviewer before it reaches Jo.

- **DW5** (v2, from the manager's ruling on R1). Every hook registered in `~/.claude/settings.json` has a disposition in this plan: it carries to Codex and how, it does not apply in Codex and why, or it is a proposed exclusion. A proposed exclusion is open for Jo.

DW1–DW3 are proposed and have not been confirmed by the manager. D3 and D9 explain why. DW5 is directed.

## Out of scope

- **Claude.ai account connectors** (Gmail, Drive, Calendar, Figma, Vercel and the rest). They belong to the claude.ai account and are not configured on this machine. Codex has its own curated plugins for several of them, such as `linear` and `gmail` under `~/.codex/plugins/cache/openai-curated-remote/`. These would be a separate ticket if Jo wants parity.
- (v2) The v1 bullet that put Jo's `~/.claude/settings.json` hooks out of scope is withdrawn by the manager's scope ruling on R1. Those hooks are in scope; each one has a disposition in **Settings hooks** below.
- **Plugins from other marketplaces** (`claudex-loop`, `typesafe`, `egm`, `band-peer`). Not this repository's.
- (v6) **Codex versions other than 0.175.0.** See D7.

## Findings

- **F1. Codex reads this repository's Claude-format packaging as it is. No adapter or repackaging is needed to install it.**
  - Marketplace discovery includes `.claude-plugin/marketplace.json` (`core-plugins/src/marketplace.rs:20-25`).
  - The plugin manifest lookup falls back to `.claude-plugin/plugin.json` when there is no `.codex-plugin/plugin.json` (`exec-server-protocol/src/protocol.rs:49-53`).
  - Plugin hook processes get both `PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT` (`hooks/src/engine/discovery.rs:265-270`, commented "For OOTB compat with existing plugins").
  - This already happens on this machine. `newdle@contextpress` is a Claude-format plugin with only `.claude-plugin/` manifests (`~/.codex/.tmp/marketplaces/contextpress/plugins/newdle/`). It is installed from a git marketplace (`~/.codex/config.toml`, `[marketplaces.contextpress]`), and its hooks carry trust hashes (`[hooks.state."newdle@contextpress:hooks/hooks.json:…"]` in the same file).

- **F2. Jo's premise is mostly a missing install, not a missing capability.**
  - `~/.codex/config.toml` has no `jo-wolff-plugins` marketplace and no `@jo-wolff-plugins` plugin entry. `codex plugin marketplace list` shows only `openai-bundled`, `contextpress` and `openai-curated`.
  - Hooks are on (`[features] hooks = true`) and do run: `~/.codex/logs_2.sqlite` has `hook/completed` events from 2026-12-09.
  - Codex already has three of Jo's four Claude user-scope MCP servers. `~/.claude.json` `mcpServers` has `newdle-mastra`, `linear`, `ctx` and `rea`; `~/.codex/config.toml` has `[mcp_servers.newdle-mastra]`, `[mcp_servers.linear]` and `[mcp_servers.rea]`. **Only `ctx` is missing.** (v3, R3: this is configuration presence, not proof that any of the three answers a call; U9 proves availability.)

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
  - (v6) ~~`spawn_agent` also matches `Agent`.~~ Superseded: on 0.175.0 the subagent tool's hook name is `collaborationspawn_agent` (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json`, `"tool_name": "collaborationspawn_agent"`). Per the ruling since `f6fce2e`, neither `Agent` nor `spawn_agent` matches it.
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

- **F14 (v2). `~/.claude/settings.json` registers 22 hook entries.** Command: `node` over `settings.json` `hooks`, printing event | matcher | command. They fall into three groups:
  - **moshi-hook (9 entries).** Codex already runs `moshi-hook codex-hook` on PermissionRequest, SessionStart, Stop and UserPromptSubmit (`~/.codex/hooks.json`).
  - **herdr-agent-state.sh (1 entry).** Codex already runs a herdr script on SessionStart. `~/.codex/hooks.json` registers two of them, `~/.codex/hooks/herdr-agent-state.sh` and `~/.codex/herdr-agent-state.sh`, so herdr may fire twice per Codex session. That is a pre-existing Codex config issue, not caused by this plan; it is recorded here so it is not lost.
  - **Lintel orchestrator hooks (12 entries) under `~/.claude/orchestrator/hooks/`.**
    - **(v5, R7) The actual guards, read in each file.** The v2–v4 claim that 11 of 12 were session-gated rested on a grep for `session-gate|SESSION GATE|LINTEL`. That match is not a receipt; `LINTEL` matches environment-variable names. It is withdrawn. Each hook's guard:
      - **Session-id gate (8 hooks).** Each acts only when the payload's `session_id` equals the marker `~/.claude/orchestrator/state/.session-id`. That marker holds a Claude Code session id, so a Codex session id never matches it, and as written the hook does nothing in Codex.
        - Through `inOrchestratorSession` (`~/.claude/orchestrator/hooks/session-gate.mjs:37-45`):
          - `staging-guard.mjs:93`
          - `ledger-write-guard.mjs:228`
          - `savepoint-guard.mjs:88`
          - `publish-stop.mjs:84`
          - `phantom-claim-stop.mjs:98`
          - `intake-capture.mjs:32`
        - The same comparison written inline:
          - `evals-touch-post.mjs:77-81`
          - `savepoint-restore.sh:30`
      - **Path gate only, no session gate.** `judgement-fit-posttool.sh:31-32` acts in **any** session whose write targets `~/.claude/orchestrator/state/JUDGEMENT.md`. It reads the path from `tool_input.file_path` or `tool_input.path` (lines 22-28). A Codex `apply_patch` carries neither, so ported as it is, it would never fire.
      - **Working-directory gate only, no session gate.** `brief-clause-guard.mjs:259-261` acts on any dispatch made from a working directory under `~/.claude` (`BRIEF_CLAUSE_ROOT`). It reads Claude's dispatch fields, `tool_input.subagent_type`/`description` (line 275).
    - **`pr-notify.mjs` has no gate reference (grep count 0),** so it fires in every session.
    - **The registered `savepoint-restore.sh` has a header that says "JSON-RETURN CANDIDATE, NOT REGISTERED ANYWHERE"** (`~/.claude/orchestrator/hooks/savepoint-restore.sh:2`), yet `settings.json` registers that path. That is a discrepancy in Jo's setup, outside this repository.

## Settings hooks

Each `~/.claude/settings.json` hook entry gets one disposition (D12):
- **carries**: it is already in Codex, or it ports, and the table says how.
- **does not apply**: Codex has no equivalent event or tool, and the table says which.
- **proposed exclusion**: a recommendation to Jo. Open until Jo answers.

| id | Event / matcher | Hook | Disposition |
|---|---|---|---|
| SH1 | Notification / permission_prompt | moshi-hook | **does not apply.** Codex has no Notification event (F5's 12-event list). Codex's PermissionRequest moshi entry covers the same prompt. |
| SH2 | PermissionRequest / * | moshi-hook | **carries.** Already in `~/.codex/hooks.json` as `moshi-hook codex-hook`. |
| SH3 | PostToolUse / Bash | `orchestrator/hooks/pr-notify.mjs` | **carries (port).** Codex PostToolUse matches shell as `Bash` (hooks docs). The `tool_response` field it reads is unverified; U1 settles it. Port in U12. |
| SH4 | PostToolUse / Write\|Edit\|MultiEdit | `orchestrator/hooks/judgement-fit-posttool.sh` | **(v5, R7) proposed exclusion, open for Jo.** It is **not** session-gated. It fires in any session that writes `~/.claude/orchestrator/state/JUDGEMENT.md` (F14). In Codex it would fire only if ported with `apply_patch` path extraction, because it reads `file_path`/`path`. Recommended: exclude unless Jo edits the judgement file from Codex. If Jo does, port it in its own unit with U3's `apply_patch` path accessor, proved by a Codex `apply_patch` to that file producing its cap verdict and a patch to any other file producing nothing. |
| SH5 | PostToolUse / Bash | `orchestrator/hooks/evals-touch-post.mjs` | **proposed exclusion.** Session-id gate inline (`evals-touch-post.mjs:77-81`, F14). It cannot match a Codex session as written. |
| SH6 | PostToolUse / AskUserQuestion | moshi-hook | **does not apply, pending U1.** No hookable Codex question tool is known (see Unverified). |
| SH7 | PostToolUse / ExitPlanMode | moshi-hook | **does not apply.** Codex has no `ExitPlanMode` tool. Unverified beyond the hooks docs' tool table; U1 settles it. |
| SH8 | PreToolUse / Bash | `orchestrator/hooks/staging-guard.mjs` | **proposed exclusion.** Session-id gate (`staging-guard.mjs:93`). |
| SH9 | PreToolUse / Bash | `orchestrator/hooks/ledger-write-guard.mjs` | **proposed exclusion.** Session-id gate (`ledger-write-guard.mjs:228`). |
| SH10 | PreToolUse / Agent\|Task | `orchestrator/hooks/brief-clause-guard.mjs` | **(v5, R7) proposed exclusion, open for Jo.** It is **not** session-gated. It guards every dispatch whose working directory is under `~/.claude` (`brief-clause-guard.mjs:259-261`), and it reads Claude dispatch fields (line 275). (v6) As registered (matcher `Agent|Task`), it never fires in Codex: the subagent tool's hook name is `collaborationspawn_agent`, which neither `Agent` nor `spawn_agent` matches (plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json). Ported, it would need the matcher `collaborationspawn_agent` and U3's brief accessor. Recommended: exclude unless Jo dispatches Codex subagents from `~/.claude`. If Jo does, port it in its own unit, proved by a `spawn_agent` from under `~/.claude` missing a required clause being refused, and the same call from elsewhere being allowed. |
| SH11 | PreToolUse / AskUserQuestion | moshi-hook | **does not apply, pending U1.** As SH6. |
| SH12 | PreToolUse / ExitPlanMode | moshi-hook | **does not apply.** As SH7. |
| SH13 | SessionEnd / * | moshi-hook | **carries (port).** Codex has SessionEnd, but `~/.codex/hooks.json` registers no moshi SessionEnd. Whether `moshi-hook codex-hook` handles SessionEnd is unverified. Port in U12. |
| SH14 | SessionStart / * | `~/.claude/hooks/herdr-agent-state.sh` | **carries.** Already in `~/.codex/hooks.json`, twice (F14). |
| SH15 | SessionStart / * | `orchestrator/hooks/savepoint-restore.sh` | **proposed exclusion.** Session-id gate inline (`savepoint-restore.sh:30`). Header discrepancy in F14. |
| SH16 | SessionStart / * | moshi-hook | **carries.** Already in `~/.codex/hooks.json`. |
| SH17 | Stop / * | `orchestrator/hooks/savepoint-guard.mjs` | **proposed exclusion.** Session-id gate (`savepoint-guard.mjs:88`). |
| SH18 | Stop / * | `orchestrator/hooks/publish-stop.mjs` | **proposed exclusion.** Session-id gate (`publish-stop.mjs:84`). |
| SH19 | Stop / * | `orchestrator/hooks/phantom-claim-stop.mjs` | **proposed exclusion.** Session-id gate (`phantom-claim-stop.mjs:98`). |
| SH20 | Stop / * | moshi-hook | **carries.** Already in `~/.codex/hooks.json`. |
| SH21 | UserPromptSubmit / * | `orchestrator/hooks/intake-capture.mjs` | **proposed exclusion.** Session-id gate (`intake-capture.mjs:32`). |
| SH22 | UserPromptSubmit / * | moshi-hook | **carries.** Already in `~/.codex/hooks.json`. |

**Why the orchestrator hooks are proposed exclusions (v5, R7).** There are two different reasons.

- **SH5, SH8, SH9, SH15, SH17–SH19 and SH21** act only when the payload's session id equals the orchestrator's Claude Code session marker, so as written they do nothing in a Codex session. **Recommended:** exclude them unless Jo intends to run the orchestrator seat in Codex. If Jo does, they become a separate ticket, because the marker would need to hold a Codex session id.
- **SH4 and SH10** are not session-gated. Their recommendations depend on what Jo does from Codex, as their rows say.

All ten are open for Jo (D12).

## Partial parity

Each item is a place where Codex parity would be partial. Accepting any of them is Jo's decision (D9), and each stays open until Jo answers.

| id | Plugin / hook | What is lost in Codex | Recommendation |
|---|---|---|---|
| G1 | coordinator `PostModelSwitch` | The nudge after a model switch. Codex has no such event (F5). | Accept. No Codex event exists to hook. |
| G2 | ctx-watch `PostToolUseFailure` | Mid-session ctx repair after a failed `ctx` call. | (v6) U1 settled the fact: Codex PostToolUse fires for a failed shell call (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/015-PostToolUse-m=_.json`, `ls /nonexistent-probe-path`). Its `tool_response` is the output text only, with no exit-status field. Moving the hook to PostToolUse therefore means recognising failure from the text. Recommendation unchanged: accept for now, or move it if Jo answers "move". Open for Jo. |
| G3 | ledger `PostToolUseFailure` | Recording of failed Bash calls. | Same as G2. |
| G4 | ledger `AskUserQuestion` matcher | Recording a question at the moment it is asked. | Accept, pending U1. If Codex has a hookable question tool, map it. |
| G5 | brb mod (`modules`, `plugins/brb/hooks/hooks.json:2`) | Hiding Claude Code's output while away. Codex has no mod system (F3). | Accept. brb's hooks still carry through `hooks.codex.json` (D5). |
| G6 | ledger mod (`modules`, `plugins/ledger/hooks/hooks.json:2`) | The ledger pane. | Accept. The CLI and hooks still carry. |
| G7 | delegation and plugin-kit agents (U7) | Per-agent model pinning. Agents inherit Codex's default model. | Accept. Claude model names mean nothing to Codex. |
| G8 | Any Stop check that needs more than the last message | (v6) Resolved by Jo's decision "Record calls from hooks". Codex's transcript exists (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/042-SessionEnd-claude-root.json`), but it records every tool call as an `exec` call whose input is JavaScript naming the real tool (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/coverage.md`, "By hand: ctx transcript item", line 35). History now comes from the hook-recorded tool log (U3, U5). What remains lost: history from before the first recorded call, for example after an install mid-session. | Accept. Open for Jo. |
| G10 (v3, R2) | paired-coding session binding | (v6) U1 settled the fact: an MCP `tools/call`'s `_meta` carries `sessionId`, `threadId`, `callId` and `x-codex-turn-metadata`, and names the hook's session (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/mcp/005-tools_call.json`; coverage row `gate2.mcp-binds-to-hook-session`, observed yes). The gap does not arise. U6b binds through `_meta.sessionId`. | No longer a gap. |
| G11 (v3, R2) | paired-coding human-prompt trust | (v6) U1 settled the fact: only the session's own user prompt fires UserPromptSubmit. An exit-2 Stop continuation ran a second model request and a second Stop without a UserPromptSubmit (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-exit2/`: 004 is the only UserPromptSubmit, before 007 and 010 Stop). A spawned subagent's task likewise fired none (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/`: 004 is the only UserPromptSubmit, before SubagentStart 012). The gap does not arise. U6b treats a UserPromptSubmit on Codex as human-typed. | No longer a gap. |
| G9 | Hooks before Jo trusts them | Nothing runs until Jo trusts each hook in `/hooks` (`hooks/src/engine/discovery.rs:794-811`), and again after any hook file changes its hash. | Accept. This is Codex's security model, not a choice this plan makes. Stated so Jo is not surprised. |
| G12 (part 4, manager's ruling 2026-12-11) | i-have-audhd `report-what-you-did-not-do` (unfinished-todo trigger, `plugins/i-have-audhd/triggers/todo-unfinished.mjs:124`) | The warning that a reply ends with todo items still open. The trigger reads the last TodoWrite list from Claude Code's transcript; Codex has no TodoWrite, so on Codex the trigger never fires. The rest of the Stop checker runs on Codex through `last_assistant_message`. | Accept for now, no workaround in this ticket. If Codex's plan tool is later recorded by a tool log, the trigger could read it there; that is a new ticket. |
| G13 (part 5, manager's ruling 2026-12-11) | delegation spawn-brief check on `collaborationspawn_agent` | The check of a subagent's brief. The captured PreToolUse carried `tool_input.message` as a `gAAAA…` encrypted value (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json:88`, redacted by `plugins/plugin-kit/test/codex-capture/redact.mjs:24`), so no hook can read it. Inferred from the redacted capture; no raw record was kept. | Accepted by Jo (D9, 2026-12-14). No Codex entry for delegation; no workaround. |
| G14 (part 5, manager's ruling 2026-12-11) | paired-coding on Codex | Pairing. The gate tells its own `pair_*` tools apart by MCP server provenance, and Codex's PreToolUse names an MCP tool `mcp__<server>__<tool>` with no server field (`records/main/030`), so a same-named tool from another server could pass as `pair_write`. | Accepted by Jo (D9, 2026-12-14). Held back from Codex and not installed there (U10). |

## Decisions

| id | Decision | Class | Reason / what changes if wrong |
|---|---|---|---|
| D1 | This run is plan only. Nothing in `~/.codex`, `~/.claude` or any installed plugin changes; no push, no PR. | directed (manager) | — |
| D2 | **Strategy:** install this repository's existing Claude-format marketplace natively in Codex, and fix compatibility inside the plugins. No per-plugin adapter like OMP's, and no `/import`. | recommended | F1 shows Codex loads the packaging as it is, and newdle proves it on this machine. `/import` (F13) copies once, so plugin releases would stop reaching Codex. An OMP-style adapter (F11) duplicates what Codex already does. If the U1 probe shows `CLAUDE_PLUGIN_ROOT` not expanding in command strings, the hooks files need the `PLUGIN_ROOT` form; nothing else in this decision changes. |
| D3 | **Scope:** all 14 plugins, worked in tiers (U4–U8). For each plugin, "works in Codex" means its hooks fire on Codex's equivalent event and tool, and tests pinned to captured Codex payloads prove it. Anything with no Codex equivalent gets a README line instead. | recommended | Jo said "none of my plugins", which is all of them. Tiers order the work by how little each plugin needs. If Jo wants a subset first, cut at a tier boundary. |
| D4 | **MCP scope:** add `ctx` to Codex. Leave claude.ai connectors and the existing three servers alone. | recommended | F2: only `ctx` is missing. Connectors are out of scope (see above). |
| D5 | **A Codex-only hooks file only where Claude's cannot load.** brb and ledger get a `.codex-plugin/plugin.json` whose `hooks` entry points at `hooks/hooks.codex.json`. Every other plugin keeps one `hooks.json`. | settled (by code) | Codex prefers `.codex-plugin/plugin.json` to `.claude-plugin/plugin.json` (`exec-server-protocol/src/protocol.rs:49-53`) and honours a `hooks` override in it (hooks docs). Claude Code never reads `.codex-plugin/`. The `modules` key cannot be removed, because it is how Claude Code registers the mods. (v6, manager's ruling) output-types and ctx-watch also get a Codex-only hooks file, here to carry the tool-log recorder (U3), with the entry declared for U2b. |
| D6 | **ledger's `command` + `args` handlers become single command strings.** | settled (repo convention) | The other 13 plugins use the string form (F4). Claude Code accepts both, so Claude behaviour is unchanged. |
| D7 | **(v6) Target codex-cli 0.175.0.** | settled (ruling since `f6fce2e`) | The U1 captures were taken on 0.175.0 (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/coverage.md`, line 3: "codex-cli 0.175.0"). A later Codex version means re-running the capture and diffing it against these fixtures. |
| D8 | **What happens to `newdle@contextpress` in Codex when jo-wolff-plugins goes in?** | **unresolved, Jo's call** | Recommended: disable newdle in Codex, matching Claude Code, once U10's author has listed what newdle provides that jo-wolff-plugins does not (its other skills, agents and hooks), so Jo decides with that list in front of them. Blocks U10 only, not the build. |
| D9 | **Jo's tolerance for partial parity.** (v2, per the manager's ruling: a README line records a gap; it does not authorize it.) Each place Codex parity would be partial is listed in **Partial parity** (G1–G9), with what is lost and a recommendation. Each one stays open until Jo answers. | **unresolved, Jo's call, per gap** | Doesn't block U1–U7. It decides what U10 installs and what each README says. A gap Jo rejects becomes a unit or holds that plugin back from U10. |
| D13 (v3, R4) | **Which source U10 installs from.** | recommended | Install from the GitHub marketplace only after Jo has merged the tested commit to `main` (merging is Jo's, always), pinned to that commit, and U10 verifies installed files against it. The alternative is a local marketplace pointing at a clean checkout of the tested commit, which needs no merge but stops receiving releases until it is re-pointed. If Jo wants Codex before merging, the local source is the fallback. |
| D12 | **Settings hooks get a disposition each** (SH1–SH22 in **Settings hooks**). Proposed exclusions are recommendations to Jo and stay open. | directed (manager's ruling on R1) | — |
| D10 | **The shared Codex-compat code is a module in `plugins/plugin-kit/lib/`, copied into each plugin that needs it.** | settled (repo convention) | plugin-kit "holds the shared libraries … the other plugins copy" (`.claude-plugin/marketplace.json`, plugin-kit entry). `hook-runner.mjs` is already distributed this way. |
| D11 | **How the U1 probe gets an authenticated Codex session.** (v4, manager's ruling: this concerns Jo's credentials and Jo's `~/.codex`, so it is Jo's decision. It does not block agreeing the plan, because nothing is captured in this run.) | **unresolved, Jo's call** | Options, what each touches, and how "`~/.codex` unchanged" is proven, are in **D11 options** below. Recommended: option B. Blocks U1. |

## D11 options (v4)

**What is not possible under any option.** `~/.codex` cannot be held byte-identical as a whole while the probe runs. Codex writes session state into its home during every session: `~/.codex/logs_2.sqlite` had rows up to 2026-12-09 16:15:35 when I read it this session, and `sessions`, `state_5.sqlite`, `thread_history_1.sqlite` and `history.jsonl` live there too. Jo's own Codex sessions also write there concurrently.

So the plan no longer claims whole-tree byte identity. What can be proven is narrower:
- **(a)** the probe never ran with `CODEX_HOME` set to `~/.codex`
- **(b)** the configuration files a plugin install or hook trust would change are unchanged

Those files are `config.toml`, `hooks.json`, `plugins/`, `agents/` and `skills/`. **Unchanged** means each has the same sha256 before and after, and a recursive listing of each directory with sizes and hashes is identical.

| Option | What it touches | Credentials | How "`~/.codex` unchanged" is proven |
|---|---|---|---|
| **A. Isolated `CODEX_HOME`, given a copy of `~/.codex/auth.json`** | A new temporary directory only. | **Copies Jo's credential** to a second location. If Codex refreshes tokens there and the provider rotates the refresh token, Jo's original `~/.codex/auth.json` may stop working and need a fresh `codex login`. Whether rotation happens is **unverified**. | (a) and (b). (b) holds unless rotation forces a re-login, which rewrites `~/.codex/auth.json`, so this option cannot guarantee `auth.json` is unchanged. The temporary home, including the copy, is moved to the Trash when the probe ends. |
| **B. Isolated `CODEX_HOME`, with a fresh `codex login` inside it** *(recommended)* | A new temporary directory only. | No copy. Jo completes one interactive login into the temporary home. Whether a second login affects the existing session's tokens is **unverified**. | (a) and (b), including `auth.json`'s sha256. The temporary home is moved to the Trash afterwards, and the login can be revoked from the account if Jo wants. |
| **C. Jo's real `~/.codex`, probe script run by Jo** | `config.toml` (marketplace, plugin entries, hook trust hashes), `plugins/cache`, plus session state. | None copied. | **Cannot be guaranteed.** The script can back up and restore `config.toml` and `hooks.json` and diff them after restore, but the plugin cache, trust state and session rows are written into Jo's live home, and restoring them races Jo's own sessions. |

**Recommendation: B.** It is the only option that copies no credential and needs no writes to `~/.codex`. Its cost is one interactive login by Jo.

**Also unverified for A and B:** whether the shared local app-server daemon (`codex --help`: "agents  Browse all agent sessions on the shared local app-server daemon") is per-`CODEX_HOME`. If it is not, an isolated session may still register with Jo's daemon. The probe confirms this first, by checking that the probe's thread id appears nowhere in `~/.codex/state_5.sqlite`, and aborts if it does.

## Units

Units are listed in build order. Each unit lists what changes, what proves it, and what must stay true.

**Invariant for every unit:** Claude Code behaviour is unchanged. Each touched plugin's existing suite (`cd plugins/<p> && node --test`) passes on the same inputs with the same outputs. Codex-specific behaviour is selected only when the harness is detected as Codex, never by default. All hooks remain fail-open per `AGENTS.md` items 2 and 6.

**Proof rule (v3, R3).** A plugin is proved per surface, never by one effect for the whole plugin. Its surfaces are each hook it registers, each skill, each agent, and each MCP server it ships. Every surface claimed for Codex gets its own distinguishing proof. A distinguishing proof is one that would fail if the surface were absent or wrong.

### U1. Capture what Codex 0.159.3 actually sends and accepts

Blocked by D11. Measurement only; no product code.

- **Changes:** a capture script beside the tests in `plugins/plugin-kit/test/codex-capture/`, run by hand and kept out of `node --test` (`AGENTS.md` item 4). It also adds saved fixtures under `plugins/plugin-kit/test/fixtures/codex-0.159.3/`.
- **Proof:** fixtures exist for each item below.
  - **Lifecycle events:** SessionStart for each source (`startup`, `resume`, `compact`), UserPromptSubmit, Stop, SubagentStop, SessionEnd.
  - **Tool calls:** PreToolUse and PostToolUse for a shell call, an `apply_patch` call touching two files, a `spawn_agent` call, and an MCP tool call. Plus PostToolUse for a shell call that exits nonzero, which settles G2/G3.
  - **(v3, R3) A full compact/restore cycle:** PreCompact input, what Codex does with the PreCompact output, then the `compact`-source SessionStart that follows.
  - **(v3, R3) Transcript:** the file at `transcript_path`, or its absence. If present, one capture after a turn containing a shell call, a ctx MCP call and an assistant message, so tool-call records can be parsed from it.
  - **Plugin env:** the env a plugin hook sees, namely `PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, and whether `${CLAUDE_PLUGIN_ROOT}` in a command string expanded. The source runs commands through a shell (`hooks/src/engine/command_runner.rs:384`, `build_command`), so expansion is expected; the capture confirms it.
  - **Output handling:** for each output shape the plugins emit today (one per event), whether Codex applied it, ignored it, or marked the run failed.
  - **(v3, R2) MCP request context for paired-coding:**
    - What `_meta` (or any other request context) a Codex MCP tool call carries to the server.
    - Whether any field ties an MCP call to the hook payloads' `session_id`/`turn_id`.
    - What Codex's UserPromptSubmit carries that distinguishes a human-typed prompt from an injected one.
  - **(v3, D7) Docs-only claims:** each docs-only claim listed in Unverified gets a pass/fail capture: `Bash` matching, `apply_patch` matching `Edit`/`Write`, `spawn_agent` matching `Agent`, Stop `decision:"block"` continuing the turn, the `.codex-plugin` `hooks` override, and `/skills` and `/agents` listing plugin skills and installed roles.
- **Must stay true (v4):** what "`~/.codex` unchanged" means here is exactly the proof listed for the option Jo picks in **D11 options**. For option C it is not guaranteed, and the plan does not claim it. Repeated runs give the same captures apart from ids and timestamps.

**Plan-repair gate (v3, R3).** U3–U7 rest on what U1 finds. If U1 shows any of the following, the implementer stops after U1 and reports to the manager, who decides whether to open the plan repair cycle. No unit after U2 starts on an assumption U1 contradicted.

- `transcript_path` missing or unparseable for tool-call records. This affects U3's history accessor, U5 and G8.
- No MCP request context usable for session binding. This affects U6b, which is then presented as gap G10 for Jo.
- No way to tell a human prompt apart. This affects U6b's trust rule, which is G11.
- `${CLAUDE_PLUGIN_ROOT}` not expanding. This affects every hooks file.

### U1 results (v6)

U1 ran twice on codex-cli 0.175.0. Run 1 is `plugins/plugin-kit/test/fixtures/codex-0.175.0/` and run 2 is `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/`. Each run's `coverage.md` is the index. Every question a later unit depended on, and the capture that settles it:

| Question | Answer | Fixture |
|---|---|---|
| `${CLAUDE_PLUGIN_ROOT}` and `${PLUGIN_ROOT}` in a command string expand, and both vars are set | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/smoke/001-SessionStart-plugin-root.json`, `002-SessionStart-claude-root.json` |
| `.codex-plugin` `hooks` path replaces `hooks/hooks.json` | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/coverage.md`, row `claims.codex-plugin-hooks-override` |
| `additionalContext` applied at SessionStart | yes, as developer-message content | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/001-SessionStart-plugin-root.json`; transcript line 12 of `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/024-SessionEnd-claude-root.transcript.jsonl` |
| `additionalContext` applied at UserPromptSubmit | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/004-UserPromptSubmit-claude-root.json`; same transcript, line 17 |
| `additionalContext` applied at PostToolUse | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/019-PostToolUse-m=Bash.json`; same transcript, line 32 |
| Matcher `Bash` matches the shell tool, and its input is `tool_input.command` | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/008-PreToolUse-m=_.json`, `009-PostToolUse-m=_.json` |
| Matchers `Edit`/`Write` match `apply_patch`, and its input is the patch text in `tool_input.command` | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/021-PreToolUse-m=_.json` |
| Matcher `mcp__.*` matches an MCP tool, and `tool_name` is the full `mcp__<server>__<tool>` | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/029-PreToolUse-m=_.json`, `035-PreToolUse-m=_.json` (`mcp__ctx__status`) |
| PostToolUse fires for a failed shell call (G2/G3) | yes; `tool_response` is text, with no exit status | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/015-PostToolUse-m=_.json` |
| The subagent tool's hook name | `collaborationspawn_agent` (ruling: `Agent` and `spawn_agent` do not match) | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json` |
| MCP `_meta` carries the hook's session id (G10) | yes: `sessionId`, `threadId`, `callId`, `x-codex-turn-metadata` | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/mcp/005-tools_call.json` |
| Only user prompts fire UserPromptSubmit (G11) | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-exit2/` (004 only, then Stop 007 and 010); `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/` (004 only, before SubagentStart 012) |
| Stop `decision:"block"` JSON (brb's Stop shape) | fails: hook status Failed, no continuation | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-block/007-Stop-claude-root.json` |
| Stop exit 2 continues the turn | yes: hook status Blocked, then a second model request and Stop | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-exit2/007-Stop-claude-root.json`, `010-Stop-claude-root.json` |
| SubagentStop exit 2 continues | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/015-SubagentStop-claude-root.json` |
| An unknown output field fails the hook open: the hook is marked Failed and the call proceeds | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/012-PreToolUse-m=Bash.json` |
| A compaction runs PreCompact, then SessionStart with source `compact` in the same thread | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/compact/011-PreCompact-claude-root.json`; `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/compact-2/` |
| A plugin skill and an installed agent role reach the model's prompt | yes | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/prompt-input.extract.json` |
| The transcript records tool calls structurally | no: each call is an `exec` call whose JavaScript input names the real tool. Replaced by the hook-recorded tool log (Jo, 2026-12-10). | `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/coverage.md`, "By hand: ctx transcript item"; `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/041-Stop-claude-root.transcript.jsonl`, lines 35 and 38 |
| A signal only Codex sends, for U3's detection | (v7, R8) `turn_id` is **not** on every payload: SessionStart and SessionEnd lack it (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/smoke/001-SessionStart-plugin-root.json`, `records/main/042-SessionEnd-claude-root.json`). The `PLUGIN_ROOT` environment variable is set for every captured Codex hook, across all 12 events in both runs (each record's `envNames`; for example `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/smoke/001-SessionStart-plugin-root.json`). | as listed |

**Still open after U1, not reopened here:**
- the interactive `/skills` and `/agents` screens, which `exec` cannot run (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/coverage.md`, rows `claims.slash-*`, "not captured"). They are owed to U4 and U7's live checks.
- whether `collaborationspawn_agent`'s `tool_input.message` reaches a hook as readable text. It is `<redacted-encrypted>` in the fixture (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json`), and delegation's brief check needs it. U6a's first step settles it.

**Plan-repair gate outcome.** The gate fired on its first condition: the transcript is unusable for tool-call records. Jo decided to record tool calls from hooks, and v6 is the repair. The other three conditions did not fire: MCP binding is present, prompt provenance is settled, and `${CLAUDE_PLUGIN_ROOT}` expands.

### U2. Make every plugin's hooks load in Codex

- **Changes:**
  - ledger's handlers become single command strings (D6).
  - brb and ledger each get `.codex-plugin/plugin.json` and `hooks/hooks.codex.json`, which is their `hooks.json` minus `modules` (D5).
  - plugin-kit gains a Codex shape check over the hooks file Codex will load for each plugin. (v3, R5) It applies these rules, in order:
    1. Top-level keys ⊆ `{description, hooks}`. Anything else **fails**, because Codex drops the whole file (F3).
    2. An event Codex does not have (F5) is a **warning**, and its handlers are not validated further, because Codex never reads them. This is what keeps ctx-watch's `PostToolUseFailure` entry with `"if"` passing.
    3. For an event Codex has, the rules are:
       - handler keys ⊆ the command variant's fields (`config/src/hook_config.rs:160-180`), otherwise it **fails**
       - an `args` key **fails**, because Codex would run the bare command (F4)
       - an `if` key **fails**, because Codex would ignore the condition and run the handler on every match, which broadens its behaviour silently
    4. `hooks.codex.json` drifting from `hooks.json` beyond the allowed differences **fails**.
  - plugin-kit's release-gate version match includes `.codex-plugin/plugin.json` where one exists.
- **Proof:**
  - The check passes for all 14 plugins, with ctx-watch's retained `PostToolUseFailure`/`if` entry reported as a warning.
  - It fails on three fixtures: a top-level `modules` key; `if` on a PostToolUse handler; `args` on a SessionStart handler.
  - Claude Code still loads brb's and ledger's mods (existing e2e suites).
- **Must stay true:**
  - Claude Code reads exactly the files it read before.
  - A plugin without `.codex-plugin/` is loaded by Codex from `.claude-plugin/`, unchanged.

### U2b (v6). Extend U2's drift rule for declared Codex-only entries

This is a change to already-built U2, made by the manager's ruling in the plan repair cycle.

- **Changes:** rule 4 in `plugins/plugin-kit/lib/codex-shape.mjs` (line 196: "a Codex-only file is hooks.json with only the top-level keys Codex rejects removed") gains one allowed difference. The Codex-only file may add hook entries that the plugin declares by event, matcher and command in `hooks/codex-only-entries.json`. Any other difference still fails, including:
  - an entry added but not declared
  - a declared entry that is missing from `hooks.codex.json`
  - a change to an entry `hooks.json` already has
- **Proof, written failing first:**
  - Before the change, a fixture whose `hooks.codex.json` adds one declared entry fails rule 4.
  - After the change, that fixture passes.
  - A fixture adding an undeclared entry fails.
  - A fixture declaring an entry that `hooks.codex.json` lacks fails.
  - brb and ledger, which declare nothing, give the same rule 4 result as before.
  - output-types and ctx-watch pass with the recorder declared.
  - (v7, R14) A declared entry whose script path is not a file in the plugin fails.
- **Must stay true:**
  - U2's rules 1–3 and their existing fixtures are unchanged.
  - A plugin without `codex-only-entries.json` is checked exactly as before.

### U3. Shared Codex-compat module

Blocked by U1 and its plan-repair gate. (v6) Its recorder registration needs U2b.

- **Changes:** `plugins/plugin-kit/lib/harness.mjs` (D10), with these accessors:
  - **Detection (v7, R8):** Codex is detected by the `PLUGIN_ROOT` environment variable being set for the hook process, not by a payload field. `turn_id` is absent from Codex SessionStart and SessionEnd payloads (**U1 results**). `PLUGIN_ROOT` is set for every captured Codex hook on every event.
    - *Unverified:* that Claude Code does not set `PLUGIN_ROOT` for plugin hooks. U3's first step settles it with a negative control: one captured Claude Code plugin hook environment for SessionStart, a tool event, Stop and SessionEnd, from the `claude -p --plugin-dir` live run `AGENTS.md` item 5 already requires.
    - If Claude Code does set it, U3 stops and reports to the manager. No other signal is guessed.
  - **`apply_patch`:** the file paths a call touches, every one of them.
  - **Shell:** the command from either harness's shell-tool input.
  - **(v6) `collaborationspawn_agent`:** the spawned agent's brief, from `tool_input.message`, once U6a's first step shows it is readable.
  - **Last message:** `last_assistant_message` on Codex, or the transcript read on Claude Code.
  - **(v6) History:** on Codex, the session's recorded tool calls, read from the tool log below. Each is normalised to one record shape: tool name, input, response text, `tool_use_id`, `turn_id`, and whether it was an MCP call and to which server. It no longer reads Codex's transcript. On Claude Code the existing transcript parsers keep doing this job unchanged, and the accessor is never called on the Claude path.
  - **(v6) Tool-log recorder**, `recordToolCall(payload)`, used by the recorder hook below.
  - **Output (v7, R10, restored from v1–v5):** strips the output fields Codex does not support before printing. That covers an unknown field (**U1 results**: it fails the hook open), and the parsed-but-unsupported `ask`, `continue:false`, `stopReason` and `suppressOutput` (F8). U4 and U5 call it. Its two controls:
    - **Stripped:** an output shaped like `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/outputs/012-PreToolUse-m=Bash.json`'s (a deny plus an unknown field) has the unknown field removed. The deny then applies as the supported deny at `records/outputs/007-PreToolUse-m=Bash.json` did, where no PostToolUse followed for that command.
    - **Not stripped:** the same output with stripping bypassed fails open, as captured: `012`'s command is then recorded in PostToolUse at `records/outputs/013-PostToolUse-m=_.json`.

**The hook-recorded tool log (v6, Jo's decision "Record calls from hooks").**

- **Who registers it.** Only the plugins whose Codex behaviour needs tool history:
  - **output-types**, for `zeroLabel` and `withRecords` (U5)
  - **ctx-watch**, for its missing-ctx warning (U5). (v7, R9) It also records user prompts, from a second declared Codex-only entry on UserPromptSubmit.

  No other plugin reads tool history. ledger keeps its own rows from its own Bash hooks.
- **Event and matcher.** One PostToolUse entry, matcher `*`. In Codex it fires for every tool call that completes: shell, `apply_patch`, MCP and `collaborationspawn_agent` (U1 results, under the `m=*` tag), including a failed shell call. PreToolUse is not used, because a call refused before running is not a call made.
- **Codex-only registration (v6, manager's ruling).** The recorder entry exists only in a Codex-only hooks file. Claude Code never runs it.
  - **What output-types and ctx-watch get:** each gets `.codex-plugin/plugin.json`, whose `hooks` entry points at `hooks/hooks.codex.json`. This is the same pattern as brb and ledger (D5), and Codex prefers this manifest (`.codex-plugin` override, U1 results).
  - **What `hooks/hooks.codex.json` holds:** the plugin's `hooks.json` plus the recorder entry.
  - **What the plugin declares:** the entry by name, in `hooks/codex-only-entries.json`, a list of `{ "event", "matcher", "command" }` that U2's check reads (see U2b). The file name is *recommended*. Neither harness reads it.
  - **Claude Code's files for these two plugins stay byte-identical:** `.claude-plugin/plugin.json` and `hooks/hooks.json` have the same git blob hash before and after this work.
- **Where it lives.** `${XDG_STATE_HOME:-~/.local/state}/<plugin>/codex-tools/<session_id>.jsonl`. That is the state directory `hook-runner` already uses for `errors.log` (`plugins/output-types/lib/hook-runner.mjs:67-68`). Each plugin keeps its own log, because each installs independently.
- **Keyed to the session.** The file name is the payload's `session_id`. A `session_id` that is not `[A-Za-z0-9-]+` is not recorded, so a payload can never pick a path.
  - A resumed session keeps its `session_id` (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json` carries the main session's id). Its history therefore continues in the same file.
  - Each line carries `turn_id`, so `zeroLabel` counts the current turn only.
- **What a line holds.** `ts`, `session_id`, `turn_id`, `tool_use_id`, `tool_name`, `tool_input`, and `tool_response` as text.
- **How it is bounded.**
  - `tool_input` and `tool_response` together are cut to output-types' existing `RECORD_MAX_CHARS` (24,000; `plugins/output-types/lib/receipts.mjs:480`), with a `truncated: true` mark.
  - (v7, R13) **No read-check-write, and no in-place rewrite.**
    - Each recorder process only appends one line, with a single `O_APPEND` write.
    - When the current file passes 1 MiB, a writer renames it to `<session_id>.1.jsonl`. A rename is atomic and replaces any older `.1`. A writer whose rename finds the file already gone (another writer rotated first) just appends to the new current file.
    - The reader reads `.1` then the current file.
  - (v7, R13) **Dedup is at read time:** the reader keeps the first line for each `tool_use_id` and drops later ones. Two writers racing on one id therefore yield one record.
  - **Explicit loss (v7, R13; G8, open for Jo):** a rotation discards the previous `.1` segment, so history older than two segments is lost. Lines written to a file in the instant it is renamed land in `.1` and are kept. The 1 MiB figure is *assumed*: 40 or more full-size calls per segment.
- **How it is cleaned up.** At SessionStart, each plugin moves to the Trash its own log files whose newest write is more than 7 days old. The 7 days is *assumed*. The log is not deleted at SessionEnd, because a resumed session would lose its history (resume keeps the `session_id`, above).
- **Fail-open.**
  - The recorder runs through the shared `hook-runner`, so a fault is one `errors.log` line and exit 0.
  - It never prints a decision or `additionalContext`, because PostToolUse `additionalContext` is applied (U1 results) and must not be added by accident.
  - Each line is written with a single append, and the reader skips any line that does not parse.
  - A missing or unreadable log makes the history accessor return `null`. Each reader then takes its existing no-history path:
    - output-types' `withRecords` skips with its "no transcript was readable" line (`plugins/output-types/hooks/output-types-stop.mjs:174-176`)
    - `zeroLabel` returns `null`
    - ctx-watch returns `null` (`plugins/ctx-watch/hooks/stop.mjs:65`)
- **The Claude Code path stays unchanged (v6, manager's ruling).** Claude Code reads `.claude-plugin/plugin.json` and `hooks/hooks.json`, and neither names the recorder, so it never runs on Claude Code. (v7, R8) The `PLUGIN_ROOT` detection inside the recorder stays as a second guard. The Stop readers keep reading Claude's transcript through their existing parsers, and never call the tool-log accessor on Claude Code.
- **Proof:**
  - Unit tests over the U1 fixtures and the existing Claude fixtures. Each accessor returns the same answer for the equivalent Claude and Codex call.
  - (v6) **The recorder and history accessor are proved per property:**
    - **Records:** feeding `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/` PostToolUse fixtures 009, 015, 026, 031 and 037 in order (shell, failed shell, `apply_patch`, MCP probe, ctx) yields five lines. The accessor returns them in that order, with `mcp__ctx__status` recognised as an MCP call to server `ctx`.
    - **Claude never runs it:** for output-types and ctx-watch, `git diff --quiet f6fce2e -- plugins/<p>/.claude-plugin/plugin.json plugins/<p>/hooks/hooks.json` passes, and neither file contains the recorder's command. As the second guard, feeding every existing Claude PostToolUse fixture in the repository to the recorder writes no file.
    - **Codex runs it (v7, R14).** In a live Codex session (D11's option), with **only** output-types installed, one shell call produces its line in output-types' log, and the same with **only** ctx-watch installed. Two controls produce no line:
      - the same session with the declared recorder entry removed from `hooks.codex.json`
      - the same session with the entry kept but its script path pointing at a missing file

      U2b's check also fails a declared entry whose script path, after `${PLUGIN_ROOT}` substitution, is not a file in the plugin.
    - **Keying:** two fixtures with different `session_id`s write two files. A `session_id` of `../x` writes nothing.
    - **Turn scoping:** lines from an earlier `turn_id` are not counted for the current turn.
    - **Bounds:** a 30,000-character `tool_response` is stored cut, with `truncated: true`.
    - **Concurrency (v7, R13).** Each case uses real separate recorder processes:
      - **Overlap:** 20 recorders run at once on one session, with distinct ids, plus 2 more sharing one id. The reader returns exactly the 21 distinct ids, once each.
      - **Rotation:** recorders writing across the 1 MiB boundary at once, two of them crossing it together. Every id written after the last completed rotation is returned, and the lost set is exactly the ids from the segment before `.1`. A test sets the cap small, so this runs in seconds.
      - **Retry:** the same payload replayed (a retried hook) is returned once.
    - **Cleanup:** a log whose newest write is 8 days old is moved to the Trash at SessionStart, and one 6 days old is kept.
    - **Fail-open:** an unwritable state directory, empty stdin and malformed JSON each exit 0 with no stdout, per `AGENTS.md` item 2. A log with one corrupt line still yields the other lines.
- (v7, R8) **Detection proof.** These must route to Codex, each with the `env` its fixture records:
  - startup: `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/smoke/001-SessionStart-plugin-root.json`
  - resume: `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/compact-2/005-SessionStart-plugin-root.json`
  - compact: `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/compact-2/010-SessionStart-plugin-root.json`
  - end: `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/042-SessionEnd-claude-root.json`
  - a tool event: `records/main/009-PostToolUse-m=_.json`

  The Claude negative control above, for the same four lifecycle events and a tool event, must route to Claude.
- **Must stay true:**
  - On a Claude payload every accessor returns exactly what the plugin's current code computes.
  - On empty, malformed or unrecognised input it returns "unknown", never throws, and never selects the Codex path.

### U4. Tier A: injectors and skills

Covers the SessionStart and UserPromptSubmit injectors in output-types, i-have-audhd, ask-graham, coordinator, reminders-review, brb and continuity, and the skills of every plugin, including skills-only as2-skills and plugin-kit.

- **Changes:** use U3's output stripping where a U1 capture shows a field rejected.
- **Proof (v3, R3), per surface:**
  - **Each injector:** one live Codex run in which that injector's own marker text appears in the session's context, and does not appear with the plugin disabled.
  - **Each skill:** Codex lists it, by `/skills` or the session's skill list as U1 established, and one live run in which the agent loads that skill by name, shown by its body being read.

    as2-skills has 22 skills and plugin-kit 2, and every one is listed. Invoked-by-name proof is one skill per plugin plus every skill whose frontmatter has keys beyond `name`/`description`. The parser tolerates extra keys (F10), so those are the ones at risk.
- **Must stay true:** a plugin injects once per event, never twice.

### U5. Tier B: Stop, SubagentStop and compaction lifecycle

Covers output-types, i-have-audhd, ask-graham's stop check, brb, continuity and ctx-watch.

- **Changes:**
  - Every checker reads the message under review through U3's last-message accessor.
  - (v3, R3) **output-types:** `zeroLabel` (`plugins/output-types/hooks/output-types-stop.mjs:120`) and the judge's evidence lookup `withRecords` (same file, line 159) read tool calls through U3's history accessor on Codex. (v6) That is the hook-recorded tool log, not the transcript.
  - **ctx-watch (v7, R9; manager's constraint: its current rule stands, and only a history search quiets the warning).** ctx-watch's behaviour does not change.
    - `finding()` (`plugins/ctx-watch/lib/consult-history.mjs:227`), `isCtxCall` (line 185), `CTX_TOOL` (line 55: `search|show_session|show_event` only) and `CTX_SHELL` (line 57) are used unchanged on Codex.
    - On Codex, the Stop hook builds the `entries` that `finding()` reads from ctx-watch's tool log instead of the transcript:
      - each recorded tool call becomes an `assistant` entry with one `tool_use` part (`name` = `tool_name`, `input` = `tool_input`, timestamp = `ts`)
      - each recorded prompt becomes a `user` entry with `origin.kind: "human"`, its text and timestamp
    - The phrase window (from the last prompt) and the resume window (from the marker time) therefore work as today. `topicOf` gets the prompt for the suggested search.
    - To record prompts, ctx-watch's `hooks.codex.json` declares a second Codex-only entry (U2b): UserPromptSubmit, recording `prompt`, `turn_id` and `ts` into the same log. Only user prompts fire it on Codex (G11, **U1 results**), so `origin.kind: "human"` is accurate.
    - **Empty history is not a storage error.**
      - A log that exists with prompts but no qualifying call is an empty history, and is judged (it warns, as today).
      - A missing or unreadable log means recording failed, because every Codex turn records its prompt. It takes the existing "no transcript to scan" path: no verdict, with an `errors.log` line when a resume marker was pending, exactly as today (`plugins/ctx-watch/hooks/stop.mjs:62-65`).
  - (v3, R3) **continuity:** PreCompact (`plugins/continuity/hooks/pre-compact.mjs:69`) returns on Codex the output shape U1 shows Codex applies at PreCompact. Restore on `compact`-source SessionStart (`plugins/continuity/hooks/session-start.mjs:84`) runs on Codex's `compact` source as captured.
- **Proof, per surface:**
  - **Each Stop checker:** a test where the U1 Stop fixture carries a message the checker must flag, and the checker's output under the Codex tag is the warning or block it gives on the equivalent Claude transcript.
  - **output-types:**
    - (v6) A zero-label reply after a turn whose tool log holds at least the configured minimum of calls for that `turn_id` is flagged on a Codex fixture. The same reply with the log holding fewer calls for that turn is not flagged.
    - (v6) A receipted statement naming the command `echo probe-shell-ok` reaches the judge with the logged call's response as its evidence record. The same statement with that call absent from the log takes the existing skip path and writes its skipped.log line.
  - **ctx-watch:**
    - (v7, R9) The Codex results must equal `finding()`'s results on the equivalent Claude transcript, case by case. Each case has a final message containing the phrase "As discussed":
      - `mcp__ctx__status` called in the turn (as `plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/037-PostToolUse-m=_.json`) → **warn**
      - `mcp__ctx__search` called in the turn → **quiet**
      - a shell `ctx search --refresh off '<topic>'` in the turn → **quiet**
      - a search only in the previous turn → **warn**
    - A reply with no phrase after a `pwd` call → **quiet**.
    - **Resume:** a marker, then no search after it → **warn**; a search after it → **quiet**.
    - The warning's suggested command carries the topic taken from the recorded prompt.
    - A log with prompts and no calls, with the phrase → **warn**. No log file → no verdict, with an `errors.log` line only when a resume marker was pending.
    - If any case cannot match the Claude result on Codex, that loss goes to Jo under D9 as a new gap. It is not accepted here.
  - **continuity:** a live Codex compaction, after which the restored snapshot's marker text is in the post-compaction context.
- **Must stay true:**
  - (v6) A block on Codex is exit code 2 with the reason on stderr. Stop `decision:"block"` JSON fails on Codex and does not continue the turn (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-block/007-Stop-claude-root.json`), while exit 2 does continue it (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/stop-exit2/007-Stop-claude-root.json`). This includes brb's Stop shape. The block-loop limit each plugin already enforces must still hold.
  - Codex's `stop_hook_active` (`stop.command.input.schema.json:39,57`) is honoured, as on Claude Code.
  - (v6) The gate fired and is resolved by the hook-recorded tool log. No unit reads tool history from Codex's transcript.

### U6. Tier C: tool-boundary gates

U6a covers pattern-check, delegation and ledger. U6b covers paired-coding.

**U6a.**

- **Changes:**
  - pattern-check takes paths from U3 for `apply_patch`.
  - (v6) delegation's spawn guard matches `collaborationspawn_agent` (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/006-PreToolUse-m=_.json`); its Claude matcher `Agent|Task` stays for Claude Code. It reads the brief through U3. First step: show whether `tool_input.message` reaches the hook as readable text. If it does not, the Codex brief check cannot run; that is reported to the manager as a new gap, and nothing is guessed. (v7, R12) The Codex hooks file **keeps** the `mcp__ccd_session__start_session` entry unchanged. Codex has no such tool, so it never fires, and nothing is removed. delegation gets `.codex-plugin/plugin.json` and `hooks/hooks.codex.json`: its `hooks.json` plus one declared entry, PreToolUse matching `collaborationspawn_agent`, listed in `hooks/codex-only-entries.json`. That passes U2b's add-only rule, and an undeclared change still fails. delegation's Claude Code files stay byte-identical.
  - ledger's `AskUserQuestion` matcher is G4, open for Jo. ledger's and ctx-watch's `PostToolUseFailure` entries are G2/G3. (v6) U1 shows a failed shell call fires PostToolUse, with its output text but no exit status (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/main/015-PostToolUse-m=_.json`). If Jo answers G2/G3 with "move", the hooks move to PostToolUse in the Codex file.
- **Proof:**
  - (v7, R12) U2b's check passes delegation with the declared `collaborationspawn_agent` entry, and fails it if that entry is undeclared or the `mcp__ccd_session__start_session` entry is removed.
  - pattern-check holds the same distinct-file count across a two-file `apply_patch` and the equivalent Claude Edit/Write pair, and denies at the same threshold.
  - (v6) delegation refuses a `collaborationspawn_agent` fixture whose `message` is missing `## How it fails`, and allows one carrying every section. A `spawn_agent`- or `Agent`-named Codex fixture is not used, because Codex never sends one.
  - ledger records a Codex shell call's PreToolUse and PostToolUse to its rows, as on Claude Code.
- **Must stay true:**
  - A gate never denies on its own error (AGENTS.md item 6).
  - A multi-file `apply_patch` counts every file it touches.

**U6b (v3, R2). paired-coding on Codex.**

(v6) U1 settled both inputs. It binds through `_meta.sessionId` (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/mcp/005-tools_call.json`, G10), and on Codex a UserPromptSubmit is human-typed (G11). Both are in **U1 results**.

- **Changes:**
  - The pair server binds a call to a session. Today it reads only `_meta["claudecode/toolUseId"]` and refuses an unbound call (`plugins/paired-coding/server/pair-server.mjs:166`, `callTool`), and it requires Claude's plugin tool prefix and `mcp_server` provenance (`plugins/paired-coding/server/binding.mjs:48`, `bareToolName`).
  - (v7) On Codex it binds through `_meta.sessionId` (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/mcp/005-tools_call.json`). The Claude binding is unchanged.
  - Agreement and stop must come from the human. Today `promptOrigin` (`plugins/paired-coding/hooks/paired-coding-hook.mjs:145`) decides that from `prompt_id` and Claude transcript provenance.
  - (v7, R11) **On Codex the event is the provenance boundary.** A UserPromptSubmit fired by Codex is human-typed, and nothing else is. Codex sends no separate origin field (`plugins/plugin-kit/test/fixtures/codex-0.175.0-run2/records/resume-subagent/004-UserPromptSubmit-claude-root.json` has none). Per the manager's scoped event ruling, which **U1 results** support, only the session's own user prompt fires UserPromptSubmit: an exit-2 continuation does not (`records/stop-exit2/`), and neither does a subagent's task (`records/resume-subagent/`).
    - So on Codex, agreement and stop are accepted only from a UserPromptSubmit payload's `prompt`.
    - Text arriving any other way is never accepted, however it is worded: a Stop continuation reason, model output, a tool result, or a subagent's message.
    - On Claude Code the existing `prompt_id` and transcript rule is unchanged.
    - (This replaces the v3 sentence that required a separate provenance field and ruled out trusting UserPromptSubmit. On Claude Code that rule still holds; on Codex the event boundary is the trust rule.)
  - (v5, R2) **The routed-write contract is kept.** While pairing, `toolVerdict` (`plugins/paired-coding/core/gate.mjs`, the pre-call verdict) allows only read-only tools and the `pair_*` verbs, with `pair_write`/`pair_edit` only while a change set is open. It refuses the host's mutating tools throughout. On Codex, `apply_patch` is a host mutating tool and is refused while pairing, whatever its paths. Writes go through `pair_write`/`pair_edit`. U6b adds `apply_patch` (and `exec_command`/shell under its Codex name) to the refused host tools. It does not route `apply_patch` paths into the boundary. Relaxing that is out of this plan; it would go to the manager as an intentional change.
- **Proof:** one live Codex pairing lifecycle:
  1. `pair_start` succeeds and binds to the session.
  2. A card is agreed in a human prompt.
  3. (v5, R2) A `pair_write` inside the agreed set succeeds; a `pair_write` outside it is refused; a host `apply_patch` is refused, both inside and outside the agreed set and in every pairing phase.
  4. A stop typed by the human ends the session.

  (v7, R11) **Negative proofs:**
  - With pairing open, an exit-2 Stop continuation whose reason text is the stop phrase does not end the session.
  - A `pair_*` call made from a subagent's turn, carrying "agree" or "stop" in its arguments, is not taken as agreement or stop.
  - Neither of those fires UserPromptSubmit, as the `stop-exit2` and `resume-subagent` sequences show.
- **Must stay true:**
  - An unbound MCP call is refused before any verb executes, as today.
  - paired-coding fails closed only while engaged (AGENTS.md item 6 exception).
  - (v5, R2) Outside pairing (phase `inactive`), `apply_patch` is allowed, as every host tool is today (`toolVerdict`'s inactive branch).

### U7. Agents as Codex TOML

- **Changes:** a generator in plugin-kit writes one TOML per agent to a staging directory in the repository, from delegation's 11 and plugin-kit's 2 agent `.md` files, carrying `name`, `description` and `developer_instructions` (F9). The model is omitted, so the agent inherits Codex's default (G7). *Recommended:* the alternative is a mapping table nobody has asked for.
- **Proof:**
  - Every generated TOML parses and has the three required fields non-empty.
  - Regenerating from unchanged `.md` files is byte-identical.
  - (v3, R3) In a Codex session pointed at the staged directory without touching Jo's `~/.codex` (as D11 allows), `/agents` lists every generated role, and one `collaborationspawn_agent` call (Codex's `spawn_agent` with a generated role runs and returns.
- **Must stay true:** the `.md` files are the single source. A TOML is never edited by hand.

### U8. Dropped

ctx-watch's work moved to U5 (its Stop history parse) and U6a/G2 (`PostToolUseFailure`). (v3, R3: the v1 text calling `PostToolUseFailure` ctx-watch's "only Codex gap" was wrong.)

### U9. MCP servers in Codex

Independent of U1–U7, so it can ship first.

- **Changes:** a handed-over zsh script in `/Users/jowolff/agent-scratch/jo-wolff-plugins/` that runs `codex mcp add ctx -- <the command and args from ~/.claude.json mcpServers.ctx>`.
- **Proof (v3, R3):**
  - For each of the four servers, `ctx`, `linear`, `newdle-mastra` and `rea`, one live Codex session makes one successful read-only tool call. Configuration presence (F2) is not availability.
  - A server that fails its call becomes its own gap for Jo, with the error's own words. It is not marked available.
- **Must stay true:**
  - `ctx`'s Claude Code entry is untouched.
  - The script is idempotent: a second run leaves exactly one `ctx` entry.

### U10. Install in Jo's Codex

(v3, R4) Blocked by U2–U7, U11 and U12 for every plugin it installs, and by D8, D9, D12 and D13.

- **Changes:** a handed-over zsh script that:
  - adds the marketplace from the source D13 names, pinned to the tested commit
  - runs `codex plugin add <p>@jo-wolff-plugins` for each plugin whose surfaces passed U4–U7 and whose gaps Jo accepted
  - applies D8
  - copies U7's TOML files into `~/.codex/agents/`, only where no file of that name exists. If one exists with different content, the script stops and reports it rather than overwrite it. It records each file it created in a manifest beside the script.

  It ends with the instruction to trust the new hooks in `/hooks` (G9).
- **Proof:**
  - `codex plugin list` shows each plugin installed and enabled.
  - (v3, R4) For each installed plugin, the files under `~/.codex/plugins/cache/jo-wolff-plugins/<p>/<version>/` match `git ls-tree`/`git show` of `plugins/<p>/` at the tested commit, file for file. A mismatch fails the install step.
  - After trust, the U4–U6 live proofs re-run against the installed copy pass.
- **Must stay true:**
  - The script is idempotent.
  - Every step has a stated undo: `codex plugin remove`, `codex plugin marketplace remove jo-wolff-plugins`, and deleting only the agent files listed in the manifest, never files that existed before.

### U12 (v2). Port the settings hooks marked "carries (port)"

These are SH3 and SH13. Blocked by U1, because the payload fields come from the captures. The handed-over part is blocked by Jo's answers on SH proposed exclusions (D12).

- **Changes:** a handed-over zsh script that adds Codex entries to `~/.codex/hooks.json`:
  - pr-notify on PostToolUse matching `Bash`
  - moshi on SessionEnd

  If Jo rejects any proposed exclusion, that hook gets its own unit after that answer, not here.
- **Proof:**
  - (v4, R6) **Positive:** a Codex PostToolUse payload in the U1 shape, whose shell output carries a `gh pr create` result with a PR URL, makes the ported hook append one record naming that URL to `~/.claude/state/pr-notify/pr-log.jsonl` and post one notification. The log line is the observable; pr-notify writes it at `~/.claude/orchestrator/hooks/pr-notify.mjs:168`.
  - **Negative:** after Jo trusts the entry, a Codex session running `gh pr create --help` appends no record, matching pr-notify's own "Help … invocations create nothing" rule. The positive check is what distinguishes a working hook from a disabled one.
  - **Known false positive, a pre-existing pr-notify defect, not caused by this plan.** On 2026-12-09 pr-notify logged "A pull request was just opened" after a plain `grep` whose pattern contained the text `gh pr create`. No PR was opened. Porting pr-notify carries this false positive into Codex. It is worth knowing about, not fixing in this ticket.
  - A fixture `gh pr create` output fed to the ported hook on the U1 PostToolUse shape produces one notification.
  - (v4, R6) **moshi:** first, check whether `moshi-hook install` (moshi's own installer; `moshi-hook --help` says it "writes agent hook configs") registers SessionEnd for Codex. If its installer deliberately omits it, SH13 becomes "does not apply" and is not hand-added. If it is ported, the proof is moshi's intended effect: ending a Codex session shows that session ending in the Moshi client, and the session is no longer listed as live, as it does for a Claude Code session today. `moshi-hook logs` showing receipt alone does not pass.
- **Must stay true:**
  - The existing `~/.codex/hooks.json` entries are unchanged.
  - The script adds each entry once, however often it runs.
  - Claude Code's `settings.json` is untouched.

### U11. Test bar and docs

- **Changes:**
  - `AGENTS.md` item 5 gains a Codex live run (`codex exec` in a throwaway repo) for any plugin that claims Codex support.
  - The marketplace description in both `.claude-plugin/marketplace.json` and `.omp-plugin/marketplace.json` says Codex as well as Claude Code and OMP.
  - Each plugin's README gains a "Codex" section listing its proved surfaces and the gaps Jo accepted.
- **Proof:** release-gate passes on the changed plugins.
- **Must stay true:**
  - Nothing in a README claims Codex support that a U4–U7 proof does not show.
  - (v2) A README "Codex" section lists only gaps Jo has accepted under D9 (G1–G11). A gap Jo has not answered is not shipped as documented behaviour.

## Final gate

- `cd plugins/<p> && node --test` passes for every plugin touched, run from each plugin's folder (AGENTS.md).
- U2's Codex shape check passes for all 14 plugins, and fails on its three invalid fixtures.
- (v3, R3) Every surface claimed for Codex has its own distinguishing proof from U4–U7 and U9: each hook, each skill, each agent, and each MCP server. Pass means each proof's stated observable was seen. One effect per plugin does not pass.
- (v3, R4) The installed plugin files match the tested commit (U10).
- plugin-kit release-gate passes for each version-bumped plugin.

## Unverified

- **Whether `${CLAUDE_PLUGIN_ROOT}` expands under Codex.** Commands run through a shell (`hooks/src/engine/command_runner.rs:384`, per the Plan Reviewer's read), so expansion is expected. Settled by U1's env capture.
- (v6) ~~The format of Codex's `transcript_path`.~~ Settled: it records tool calls as `exec` code (**U1 results**). Tool history now comes from the hook-recorded tool log.
- **Whether an unknown output field fails a Codex hook run or is ignored.** Settled by U1.
- (v6) **Docs-only claims.** Settled by **U1 results**: `Bash`, `Edit`/`Write` on `apply_patch`, `mcp__.*`, Stop exit 2, the `.codex-plugin` override. ~~`spawn_agent` matching `Agent`~~ is superseded: the tool is `collaborationspawn_agent`, and neither name matches it. Still owed to U4/U7: the interactive `/skills` and `/agents` screens.
- **The input field names for Codex's shell and `apply_patch` tools.** Settled by U1.
- **Whether Codex's SubagentStop honours exit code 2.** Not read. Settled by U1.
- **Whether a Codex question tool fires hooks** (ledger's `AskUserQuestion` counterpart). Settled by U1.
- **(v3, R2) What request context a Codex MCP tool call carries, and whether a UserPromptSubmit can be told apart as human-typed.** Settled by U1; plan-repair gate.
