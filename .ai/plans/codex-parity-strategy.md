# Plan: run Jo's jo-wolff-plugins, hooks and MCP servers in Codex

Shared task #1 in the Band room. Branch `codex-parity-strategy`, cut from `origin/main` at `2b9522d`.
Author: Plan Author. Status: v5. v2 applied the R1 ruling, v3 the Plan Reviewer's R2–R5, v4 R6 and the D11 ruling, and v5 corrects R2 (paired-coding routed writes) and R7 (orchestrator hook guards). Changed lines are marked (vN, Rn).

All Codex behaviour below is for **codex-cli 0.159.3**, the version installed on this machine (`codex --version`). The source receipts refer to `openai/codex` at tag `rust-v0.159.3`, sparse-cloned to `/tmp/codexsrc/codex` during research (commit `01fc69f4`); paths below are relative to `codex-rs/` in that clone. The published docs describe 0.175 and differ in places. Where they differ, this plan follows the source.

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
| SH10 | PreToolUse / Agent\|Task | `orchestrator/hooks/brief-clause-guard.mjs` | **(v5, R7) proposed exclusion, open for Jo.** It is **not** session-gated. It guards every dispatch whose working directory is under `~/.claude` (`brief-clause-guard.mjs:259-261`), and it reads Claude dispatch fields (line 275). In Codex it would see `spawn_agent` only if the `Agent` matcher alias holds at 0.159.3 (Unverified), and would need U3's brief accessor. Recommended: exclude unless Jo dispatches Codex subagents from `~/.claude`. If Jo does, port it in its own unit, proved by a `spawn_agent` from under `~/.claude` missing a required clause being refused, and the same call from elsewhere being allowed. |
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
| G2 | ctx-watch `PostToolUseFailure` | Mid-session ctx repair after a failed `ctx` call. | Accept for now. If U1 shows Codex PostToolUse fires on a failed shell call with its exit status, move the hook there instead (a U6 follow-up). |
| G3 | ledger `PostToolUseFailure` | Recording of failed Bash calls. | Same as G2. |
| G4 | ledger `AskUserQuestion` matcher | Recording a question at the moment it is asked. | Accept, pending U1. If Codex has a hookable question tool, map it. |
| G5 | brb mod (`modules`, `plugins/brb/hooks/hooks.json:2`) | Hiding Claude Code's output while away. Codex has no mod system (F3). | Accept. brb's hooks still carry through `hooks.codex.json` (D5). |
| G6 | ledger mod (`modules`, `plugins/ledger/hooks/hooks.json:2`) | The ledger pane. | Accept. The CLI and hooks still carry. |
| G7 | delegation and plugin-kit agents (U7) | Per-agent model pinning. Agents inherit Codex's default model. | Accept. Claude model names mean nothing to Codex. |
| G8 | Any Stop check that needs more than the last message | Checks over earlier turns. Codex hands `last_assistant_message`; whether its `transcript_path` is readable is unverified. | Decide after U1. If the transcript is readable, there is no gap. |
| G10 (v3, R2) | paired-coding session binding | If U1 finds no MCP request context tying a call to the hook session, `pair_start` cannot bind and paired-coding cannot run on Codex at all. | Decide after U1. If it is absent, hold paired-coding back from Codex rather than weaken the binding. |
| G11 (v3, R2) | paired-coding human-prompt trust | If U1 finds no way to tell a human-typed prompt apart, agreement and stop cannot be trusted. | Decide after U1. If it is absent, hold paired-coding back; do not treat every prompt as human. |
| G9 | Hooks before Jo trusts them | Nothing runs until Jo trusts each hook in `/hooks` (`hooks/src/engine/discovery.rs:794-811`), and again after any hook file changes its hash. | Accept. This is Codex's security model, not a choice this plan makes. Stated so Jo is not surprised. |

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

### U3. Shared Codex-compat module

Blocked by U1 and its plan-repair gate.

- **Changes:** `plugins/plugin-kit/lib/harness.mjs` (D10), with these accessors:
  - **Detection:** detects Codex from a signal U1 shows only Codex sends. Which one is decided by the fixtures.
  - **`apply_patch`:** the file paths a call touches, every one of them.
  - **Shell:** the command from either harness's shell-tool input.
  - **`spawn_agent`:** the spawned agent's brief.
  - **Last message:** `last_assistant_message` on Codex, or the transcript read on Claude Code.
  - **(v3, R3) History:** the turn's prior tool calls and assistant entries, normalised to one record shape (tool name, input, whether it was an MCP call and to which server). It comes from Codex's transcript as U1 captured it. On Claude Code the existing parsers keep doing this job unchanged.
  - **Output:** strips output fields Codex does not support (F8) before printing.
- **Proof:** unit tests over the U1 fixtures and the existing Claude fixtures. Each accessor returns the same answer for the equivalent Claude and Codex call. For the history accessor, the Codex transcript fixture yields the shell call and the ctx MCP call in order.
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
  - (v3, R3) **output-types:** `zeroLabel` (`plugins/output-types/hooks/output-types-stop.mjs:120`) and the judge's evidence lookup `withRecords` (same file, line 159) read tool calls through U3's history accessor on Codex.
  - (v3, R3) **ctx-watch:** its Stop hook's history parse (`plugins/ctx-watch/hooks/stop.mjs:65`, and `isCtxCall` at `plugins/ctx-watch/lib/consult-history.mjs:185`) reads U3's history accessor on Codex, so a Codex transcript is not mistaken for "no entries".
  - (v3, R3) **continuity:** PreCompact (`plugins/continuity/hooks/pre-compact.mjs:69`) returns on Codex the output shape U1 shows Codex applies at PreCompact. Restore on `compact`-source SessionStart (`plugins/continuity/hooks/session-start.mjs:84`) runs on Codex's `compact` source as captured.
- **Proof, per surface:**
  - **Each Stop checker:** a test where the U1 Stop fixture carries a message the checker must flag, and the checker's output under the Codex tag is the warning or block it gives on the equivalent Claude transcript.
  - **output-types:**
    - A zero-label reply after a turn with tool calls is flagged on a Codex fixture.
    - The judge receives the same evidence records it gets from the equivalent Claude transcript.
  - **ctx-watch:**
    - A Codex turn with no ctx call warns about missing history.
    - A Codex turn with a ctx MCP call does not warn.
  - **continuity:** a live Codex compaction, after which the restored snapshot's marker text is in the post-compaction context.
- **Must stay true:**
  - A block on Codex is a Stop `decision: "block"` with the reason. Codex continues with the reason as the prompt (hooks docs; U1 confirms it at 0.159.3), so the block-loop limit each plugin already enforces must still hold.
  - Codex's `stop_hook_active` (`stop.command.input.schema.json:39,57`) is honoured, as on Claude Code.
  - If U1 found the transcript unusable, the plan-repair gate has fired, and this unit does not proceed on the history accessor.

### U6. Tier C: tool-boundary gates

U6a covers pattern-check, delegation and ledger. U6b covers paired-coding.

**U6a.**

- **Changes:**
  - pattern-check takes paths from U3 for `apply_patch`.
  - delegation reads `spawn_agent` briefs through U3, and the Codex hooks file omits the `mcp__ccd_session__start_session` matcher.
  - ledger's `AskUserQuestion` matcher is G4, open for Jo. ledger's and ctx-watch's `PostToolUseFailure` entries are G2/G3. If U1 shows a failed shell call fires PostToolUse with its exit status, and Jo answers G2/G3 with "move", the hooks move to PostToolUse in the Codex file.
- **Proof:**
  - pattern-check holds the same distinct-file count across a two-file `apply_patch` and the equivalent Claude Edit/Write pair, and denies at the same threshold.
  - delegation refuses a `spawn_agent` fixture missing `## How it fails` and allows one carrying every section.
  - ledger records a Codex shell call's PreToolUse and PostToolUse to its rows, as on Claude Code.
- **Must stay true:**
  - A gate never denies on its own error (AGENTS.md item 6).
  - A multi-file `apply_patch` counts every file it touches.

**U6b (v3, R2). paired-coding on Codex.**

Blocked by U1's MCP-context and prompt-provenance captures and by the plan-repair gate.

- **Changes:**
  - The pair server binds a call to a session. Today it reads only `_meta["claudecode/toolUseId"]` and refuses an unbound call (`plugins/paired-coding/server/pair-server.mjs:166`, `callTool`), and it requires Claude's plugin tool prefix and `mcp_server` provenance (`plugins/paired-coding/server/binding.mjs:48`, `bareToolName`).
  - On Codex it binds through whatever request context U1 shows ties an MCP call to the hook session. The Claude binding is unchanged.
  - Agreement and stop must come from the human. Today `promptOrigin` (`plugins/paired-coding/hooks/paired-coding-hook.mjs:145`) decides that from `prompt_id` and Claude transcript provenance. On Codex it uses the provenance field U1 found. Treating every UserPromptSubmit as human is ruled out, because it drops the existing trust rule.
  - (v5, R2) **The routed-write contract is kept.** While pairing, `toolVerdict` (`plugins/paired-coding/core/gate.mjs`, the pre-call verdict) allows only read-only tools and the `pair_*` verbs, with `pair_write`/`pair_edit` only while a change set is open. It refuses the host's mutating tools throughout. On Codex, `apply_patch` is a host mutating tool and is refused while pairing, whatever its paths. Writes go through `pair_write`/`pair_edit`. U6b adds `apply_patch` (and `exec_command`/shell under its Codex name) to the refused host tools. It does not route `apply_patch` paths into the boundary. Relaxing that is out of this plan; it would go to the manager as an intentional change.
  - If U1 finds no usable binding (G10) or no human-prompt provenance (G11), U6b is not built. The gap goes to Jo with its recommendation, and paired-coding is held back from U10.
- **Proof:** one live Codex pairing lifecycle:
  1. `pair_start` succeeds and binds to the session.
  2. A card is agreed in a human prompt.
  3. (v5, R2) A `pair_write` inside the agreed set succeeds; a `pair_write` outside it is refused; a host `apply_patch` is refused, both inside and outside the agreed set and in every pairing phase.
  4. A stop typed by the human ends the session.

  And a test that a stop arriving without human provenance, on the Codex fixture, is rejected.
- **Must stay true:**
  - An unbound MCP call is refused before any verb executes, as today.
  - paired-coding fails closed only while engaged (AGENTS.md item 6 exception).
  - (v5, R2) Outside pairing (phase `inactive`), `apply_patch` is allowed, as every host tool is today (`toolVerdict`'s inactive branch).

### U7. Agents as Codex TOML

- **Changes:** a generator in plugin-kit writes one TOML per agent to a staging directory in the repository, from delegation's 11 and plugin-kit's 2 agent `.md` files, carrying `name`, `description` and `developer_instructions` (F9). The model is omitted, so the agent inherits Codex's default (G7). *Recommended:* the alternative is a mapping table nobody has asked for.
- **Proof:**
  - Every generated TOML parses and has the three required fields non-empty.
  - Regenerating from unchanged `.md` files is byte-identical.
  - (v3, R3) In a Codex session pointed at the staged directory without touching Jo's `~/.codex` (as D11 allows), `/agents` lists every generated role, and one `spawn_agent` with a generated role runs and returns.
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
- **The format of Codex's `transcript_path`.** Rollouts on this machine appear migrated to `~/.codex/thread_history_1.sqlite`, so the path may not exist. Settled by U1; plan-repair gate.
- **Whether an unknown output field fails a Codex hook run or is ignored.** Settled by U1.
- **Docs-only claims, each needing a 0.159.3 receipt (U1).** Shell matching as `Bash`; `apply_patch` matching `Edit`/`Write`; `spawn_agent` matching `Agent` (research did not find the alias in the 0.159.3 source); hosted tools firing no hooks; Stop `decision:"block"` continuing the turn; the `.codex-plugin` `hooks` override; trust via `/hooks`.
- **The input field names for Codex's shell and `apply_patch` tools.** Settled by U1.
- **Whether Codex's SubagentStop honours exit code 2.** Not read. Settled by U1.
- **Whether a Codex question tool fires hooks** (ledger's `AskUserQuestion` counterpart). Settled by U1.
- **(v3, R2) What request context a Codex MCP tool call carries, and whether a UserPromptSubmit can be told apart as human-typed.** Settled by U1; plan-repair gate.
