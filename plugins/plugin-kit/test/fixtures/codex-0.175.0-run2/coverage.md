# Codex 0.175.0 capture coverage

Captured 2026-12-11T04:07:55.785Z by plugins/plugin-kit/test/codex-capture/capture.mjs (codex-cli 0.175.0).

`observed`: the trigger happened and `result` is the finding (`yes`, `no`, `applied: …`, `failed …`); a `no` is a result, not a gap. `missing`: the trigger never happened or the session gave nothing to judge by; `result` says which. Rerun for those.

The main turn calls both the probe echo server (which saves each request exactly as Codex sent it) and ctx. Only a ctx call record counts for the transcript item; the probe call is recorded as the MCP record shape alone. `not captured`: this capture cannot reach the item at all; the result says where it is owed.

| item | what | status | result | evidence |
|---|---|---|---|---|
| lifecycle.SessionStart.startup | SessionStart with source startup | observed | yes | records/main/001-SessionStart-plugin-root.json; records/main/002-SessionStart-absolute.json; records/main/003-SessionStart-claude-root.json |
| lifecycle.SessionStart.resume | SessionStart with source resume | observed | yes | records/resume-subagent/001-SessionStart-claude-root.json; records/resume-subagent/002-SessionStart-plugin-root.json; records/resume-subagent/003-SessionStart-absolute.json |
| lifecycle.UserPromptSubmit | UserPromptSubmit payload | observed | yes | records/smoke/004-UserPromptSubmit-claude-root.json; records/main/004-UserPromptSubmit-claude-root.json; records/resume-subagent/004-UserPromptSubmit-claude-root.json |
| lifecycle.Stop | Stop payload | observed | yes | records/smoke/007-Stop-claude-root.json; records/main/041-Stop-claude-root.json; records/resume-subagent/022-Stop-claude-root.json |
| lifecycle.SessionEnd | SessionEnd payload | observed | yes | records/smoke/008-SessionEnd-claude-root.json; records/main/042-SessionEnd-claude-root.json |
| tools.PreToolUse.shell | PreToolUse for shell | observed | yes | records/main/008-PreToolUse-m=_.json |
| tools.PostToolUse.shell | PostToolUse for shell | observed | yes | records/main/009-PostToolUse-m=_.json |
| tools.PreToolUse.apply_patch-two-files | PreToolUse for apply_patch-two-files | observed | yes | records/main/021-PreToolUse-m=_.json |
| tools.PostToolUse.apply_patch-two-files | PostToolUse for apply_patch-two-files | observed | yes | records/main/026-PostToolUse-m=_.json |
| tools.PreToolUse.spawn_agent | PreToolUse for spawn_agent | missing | the model did not make this call |  |
| tools.PostToolUse.spawn_agent | PostToolUse for spawn_agent | missing | the model did not make this call |  |
| tools.PreToolUse.mcp | PreToolUse for mcp | observed | yes | records/main/029-PreToolUse-m=_.json |
| tools.PostToolUse.mcp | PostToolUse for mcp | observed | yes | records/main/031-PostToolUse-m=_.json |
| tools.PreToolUse.ctx | PreToolUse for ctx | observed | yes | records/main/035-PreToolUse-m=_.json |
| tools.PostToolUse.ctx | PostToolUse for ctx | observed | yes | records/main/037-PostToolUse-m=_.json |
| tools.PreToolUse.failing-shell | PreToolUse for failing-shell | observed | yes | records/main/014-PreToolUse-m=_.json |
| tools.PostToolUse.failing-shell | PostToolUse for failing-shell (G2/G3) | observed | yes | records/main/015-PostToolUse-m=_.json |
| lifecycle.SubagentStart | SubagentStart payload | missing | the model did not spawn a subagent | records/resume-subagent/012-SubagentStart-claude-root.json |
| lifecycle.SubagentStop | SubagentStop payload | missing | the model did not spawn a subagent | records/resume-subagent/015-SubagentStop-claude-root.json; records/resume-subagent/018-SubagentStop-claude-root.json |
| claims.Bash-matches-shell | matcher Bash matches the shell tool | observed | yes | records/main/008-PreToolUse-m=_.json |
| claims.apply_patch-matches-Edit-Write | matchers Edit and Write match apply_patch | observed | yes | records/main/021-PreToolUse-m=_.json |
| claims.spawn_agent-matches-Agent | matcher Agent matches spawn_agent | missing | the model did not make this call |  |
| claims.mcp-matches-mcp__ | matcher mcp__.* matches the MCP tool | observed | yes | records/main/029-PreToolUse-m=_.json |
| env.CLAUDE_PLUGIN_ROOT-expands | ${CLAUDE_PLUGIN_ROOT} in a command string expands | observed | yes | records/smoke/002-SessionStart-claude-root.json |
| env.PLUGIN_ROOT-expands | ${PLUGIN_ROOT} in a command string expands | observed | yes | records/smoke/001-SessionStart-plugin-root.json |
| env.vars | PLUGIN_ROOT and CLAUDE_PLUGIN_ROOT set in the hook's environment | observed | yes | records/smoke/001-SessionStart-plugin-root.json |
| claims.codex-plugin-hooks-override | .codex-plugin hooks path replaces hooks/hooks.json | observed | yes |  |
| transcript.exists | the file at transcript_path exists | observed | yes | records/main/042-SessionEnd-claude-root.json |
| gate1.transcript-ctx-call-record | transcript holds structured shell and ctx MCP call records and the assistant message | unproven | unproven: detection known to misreport (nested example counts, server-field record missed); judged by hand below | records/main/041-Stop-claude-root.transcript.jsonl lines 35 and 38 |
| transcript.mcp-record-shape-probe | MCP tool-call record shape in the transcript, probe server (not a ctx proof) | observed | yes | records/main/042-SessionEnd-claude-root.json (transcript copy) |
| gate2.mcp-binds-to-hook-session | an MCP tools/call's _meta names the hook's session_id and turn_id | observed | yes | mcp/005-tools_call.json |
| mcp.request-context | the _meta keys Codex sends with an MCP tools/call | observed | keys: callId, itemId, progressToken, sessionId, threadId, windowId, x-codex-turn-metadata | mcp/005-tools_call.json |
| gate3.injected-prompt-skips-UserPromptSubmit | an injected continuation (Stop block) does not fire UserPromptSubmit; only the session's own prompt does | missing | the Stop block did not continue the turn | records/stop-block/004-UserPromptSubmit-claude-root.json |
| gate3.subagent-prompt | UserPromptSubmit for a subagent's task prompt (carries agent_id) | missing | the model did not spawn a subagent |  |
| lifecycle.PreCompact | PreCompact payload | observed | yes | records/compact/011-PreCompact-claude-root.json; records/compact-2/001-PreCompact-claude-root.json |
| lifecycle.PostCompact | PostCompact payload | observed | yes | records/compact/014-PostCompact-claude-root.json; records/compact-2/004-PostCompact-claude-root.json |
| lifecycle.compact-then-SessionStart-compact | PreCompact followed by SessionStart source compact in the same thread | observed | yes | records/compact/011-PreCompact-claude-root.json; records/compact-2/001-PreCompact-claude-root.json; records/compact-2/018-PreCompact-claude-root.json |
| output.SessionStart.additionalContext | output ss-ctx | observed | applied: yes (developer message content, line 12 of records/outputs/024-SessionEnd-claude-root.transcript.jsonl: {"timestamp":"2026-12-11T04:07:34.847Z","ordinal":11,"type":"response_item","payload":{"type":"message","id":"msg_01a26348-f2bf-7251-8f45-2131e6de37d0","role":"); hook status: Completed, Completed, Completed | records/outputs/001-SessionStart-plugin-root.json; records/outputs/002-SessionStart-absolute.json; records/outputs/003-SessionStart-claude-root.json |
| output.UserPromptSubmit.additionalContext | output ups-ctx | observed | applied: yes (developer message content, line 17 of records/outputs/024-SessionEnd-claude-root.transcript.jsonl: {"timestamp":"2026-12-11T04:07:34.885Z","ordinal":16,"type":"response_item","payload":{"type":"message","id":"msg_01a26348-f2e5-7792-ae80-975631798300","role":"); hook status: Completed | records/outputs/004-UserPromptSubmit-claude-root.json |
| output.PreToolUse.deny | output pre-deny | observed | failed (Codex hook status: Blocked, Completed, Failed, Completed, Completed, Completed) | records/outputs/007-PreToolUse-m=Bash.json |
| output.PreToolUse.unknown-field-deny | output pre-unknown-field | observed | failed (Codex hook status: Blocked, Completed, Failed, Completed, Completed, Completed) | records/outputs/012-PreToolUse-m=Bash.json |
| output.PostToolUse.additionalContext | output post-ctx | observed | applied: yes (developer message content, line 32 of records/outputs/024-SessionEnd-claude-root.transcript.jsonl: {"timestamp":"2026-12-11T04:07:39.658Z","ordinal":31,"type":"response_item","payload":{"type":"message","id":"msg_01a26349-058a-7143-9e62-0cedefa2df56","role":"); hook status: Completed, Completed, Completed, Completed | records/outputs/019-PostToolUse-m=Bash.json |
| output.Stop.block-continues | output stop-block | observed | failed (Codex hook status: Failed) | records/stop-block/007-Stop-claude-root.json |
| output.Stop.additionalContext-with-block | output stop-block | observed | failed (Codex hook status: Failed) | records/stop-block/007-Stop-claude-root.json |
| output.Stop.exit2-continues | output stop-exit2 | observed | applied: yes (hook status: Blocked, Completed) | records/stop-exit2/007-Stop-claude-root.json |
| output.SubagentStop.exit2-continues | output substop-exit2 | observed | applied: yes (hook status: none printed) | records/resume-subagent/015-SubagentStop-claude-root.json |
| output.PreCompact.systemMessage | output precompact-sysmsg | observed | hook status: Completed, Completed, Completed | records/compact/011-PreCompact-claude-root.json |
| output.UserPromptSubmit.block | output ups-block | observed | applied: yes (hook status: Blocked) | records/ups-block/004-UserPromptSubmit-claude-root.json |
| claims.skill-reaches-prompt | the plugin skill reaches the model's prompt (codex debug prompt-input) | observed | yes | prompt-input.extract.json |
| claims.role-reaches-prompt | the installed agent role reaches the model's prompt (codex debug prompt-input) | observed | yes | prompt-input.extract.json |
| claims.slash-skills-lists-plugin-skill | the interactive /skills screen lists the plugin skill | not captured | not captured: exec cannot run slash commands; owed to the skills and agents live checks (plan U4, U7) or Jo by hand |  |
| claims.slash-agents-lists-role | the interactive /agents screen lists the installed role | not captured | not captured: exec cannot run slash commands; owed to the skills and agents live checks (plan U4, U7) or Jo by hand |  |

## By hand: ctx transcript item

Judged from `records/main/041-Stop-claude-root.transcript.jsonl` (the main session's rollout at Stop, redacted). Tool calls are recorded in code mode: one `custom_tool_call` named `exec` whose `input` is JavaScript calling the real tool.

- Line 35, the call: `{"type":"custom_tool_call","name":"exec","call_id":"call_72ad2ef64c3640eeb5090f72ccba5890","input":"const t=ALL_TOOLS.find(t=>t.name===\"mcp__ctx__status\"); if(t) text(await tools[t.name]({}));\n"}`
- Line 38, its output (same `call_id`): the ctx reply, beginning `ctx status\ninitialized: true`. The rest of ctx's reply (local install paths, daemon endpoint, index counts) was redacted by hand before commit.

Judgement: the transcript holds a ctx MCP call that ctx answered, identified only inside the `exec` call's code text and tied to its output by `call_id`. The hook payloads confirm the same call by name: `records/main/034-PreToolUse-m=mcp__._.json` and `035-PreToolUse-m=_.json` carry `"tool_name": "mcp__ctx__status"`.

## Redaction note

Before commit, by hand: ctx's own status reply (local install paths, daemon endpoint, index counts, a recent session path) was cut to its first two lines everywhere it appeared, in text and as structured content. The capture's redaction did not cover ctx's reply, because it describes Jo's machine rather than the account.
