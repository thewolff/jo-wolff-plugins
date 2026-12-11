# Codex 0.175.0 capture coverage

Captured 2026-12-11T00:57:17.074Z by plugins/plugin-kit/test/codex-capture/capture.mjs (codex-cli 0.175.0).

`observed`: the trigger happened and `result` is the finding (`yes`, `no`, `applied: …`, `failed …`); a `no` is a result, not a gap. `missing`: the trigger never happened or the session gave nothing to judge by; `result` says which. Rerun for those.

The main turn calls both the probe echo server (which saves each request exactly as Codex sent it) and ctx. Only a ctx call record counts for the transcript item; the probe call is recorded as the MCP record shape alone. `not captured`: this capture cannot reach the item at all; the result says where it is owed.

Known capture defect, found after the run: the handlers tagged `m=*` and `m=mcp__.*` never recorded anything (their hook runs show as `Failed` in `exec/*.stderr.txt`; most likely the unquoted glob characters in the tag on the hook command line, not confirmed). Rows that used `m=*` as their trigger read `missing` although the calls happened; the named-matcher records (`m=Bash`, `m=Edit`, `m=Write`, `m=apply_patch`) under `records/` show them. The run report to the Delivery Manager gives each such row's actual state.

| item | what | status | result | evidence |
|---|---|---|---|---|
| lifecycle.SessionStart.startup | SessionStart with source startup | observed | yes | records/main/001-SessionStart-plugin-root.json; records/main/002-SessionStart-claude-root.json; records/main/003-SessionStart-absolute.json |
| lifecycle.SessionStart.resume | SessionStart with source resume | observed | yes | records/resume-subagent/001-SessionStart-plugin-root.json; records/resume-subagent/002-SessionStart-claude-root.json; records/resume-subagent/003-SessionStart-absolute.json |
| lifecycle.UserPromptSubmit | UserPromptSubmit payload | observed | yes | records/smoke/004-UserPromptSubmit-claude-root.json; records/main/004-UserPromptSubmit-claude-root.json; records/resume-subagent/004-UserPromptSubmit-claude-root.json |
| lifecycle.Stop | Stop payload | observed | yes | records/smoke/007-Stop-claude-root.json; records/main/027-Stop-claude-root.json; records/resume-subagent/018-Stop-claude-root.json |
| lifecycle.SessionEnd | SessionEnd payload | observed | yes | records/smoke/008-SessionEnd-claude-root.json; records/main/028-SessionEnd-claude-root.json |
| tools.PreToolUse.shell | PreToolUse for shell | missing | the model did not make this call |  |
| tools.PostToolUse.shell | PostToolUse for shell | missing | the model did not make this call |  |
| tools.PreToolUse.apply_patch-two-files | PreToolUse for apply_patch-two-files | missing | the model did not make this call |  |
| tools.PostToolUse.apply_patch-two-files | PostToolUse for apply_patch-two-files | missing | the model did not make this call |  |
| tools.PreToolUse.spawn_agent | PreToolUse for spawn_agent | missing | the model did not make this call |  |
| tools.PostToolUse.spawn_agent | PostToolUse for spawn_agent | missing | the model did not make this call |  |
| tools.PreToolUse.mcp | PreToolUse for mcp | missing | the model did not make this call |  |
| tools.PostToolUse.mcp | PostToolUse for mcp | missing | the model did not make this call |  |
| tools.PreToolUse.ctx | PreToolUse for ctx | missing | the model did not make this call |  |
| tools.PostToolUse.ctx | PostToolUse for ctx | missing | the model did not make this call |  |
| tools.PreToolUse.failing-shell | PreToolUse for failing-shell | missing | the model did not make this call |  |
| tools.PostToolUse.failing-shell | PostToolUse for failing-shell (G2/G3) | missing | the model did not make this call |  |
| lifecycle.SubagentStart | SubagentStart payload | missing | the model did not spawn a subagent | records/resume-subagent/008-SubagentStart-claude-root.json |
| lifecycle.SubagentStop | SubagentStop payload | missing | the model did not spawn a subagent | records/resume-subagent/012-SubagentStop-claude-root.json; records/resume-subagent/015-SubagentStop-claude-root.json |
| claims.Bash-matches-shell | matcher Bash matches the shell tool | missing | the model did not make this call |  |
| claims.apply_patch-matches-Edit-Write | matchers Edit and Write match apply_patch | missing | the model did not make this call |  |
| claims.spawn_agent-matches-Agent | matcher Agent matches spawn_agent | missing | the model did not make this call |  |
| claims.mcp-matches-mcp__ | matcher mcp__.* matches the MCP tool | missing | the model did not make this call |  |
| env.CLAUDE_PLUGIN_ROOT-expands | ${CLAUDE_PLUGIN_ROOT} in a command string expands | observed | yes | records/smoke/002-SessionStart-claude-root.json |
| env.PLUGIN_ROOT-expands | ${PLUGIN_ROOT} in a command string expands | observed | yes | records/smoke/003-SessionStart-plugin-root.json |
| env.vars | PLUGIN_ROOT and CLAUDE_PLUGIN_ROOT set in the hook's environment | observed | yes | records/smoke/001-SessionStart-absolute.json |
| claims.codex-plugin-hooks-override | .codex-plugin hooks path replaces hooks/hooks.json | observed | yes |  |
| transcript.exists | the file at transcript_path exists | observed | yes | records/main/028-SessionEnd-claude-root.json |
| gate1.transcript-ctx-call-record | transcript holds structured shell and ctx MCP call records and the assistant message | unproven | unproven: detection known to misreport (nested example counts, server-field record missed); judged by hand below | records/main/027-Stop-claude-root.transcript.jsonl lines 35 and 38 |
| transcript.mcp-record-shape-probe | MCP tool-call record shape in the transcript, probe server (not a ctx proof) | missing | the main session did not call probe_echo, or no transcript was copied | records/main/028-SessionEnd-claude-root.json (transcript copy) |
| gate2.mcp-binds-to-hook-session | an MCP tools/call's _meta names the hook's session_id and turn_id | missing | no MCP call reached the echo server, or no hook saw it | mcp/005-tools_call.json |
| mcp.request-context | the _meta keys Codex sends with an MCP tools/call | observed | keys:  | mcp/005-tools_call.json |
| gate3.injected-prompt-skips-UserPromptSubmit | an injected continuation (Stop block) does not fire UserPromptSubmit; only the session's own prompt does | missing | the Stop block did not continue the turn | records/stop-block/004-UserPromptSubmit-claude-root.json |
| gate3.subagent-prompt | UserPromptSubmit for a subagent's task prompt (carries agent_id) | missing | the model did not spawn a subagent |  |
| lifecycle.PreCompact | PreCompact payload | observed | yes | records/compact/009-PreCompact-claude-root.json; records/compact-2/001-PreCompact-claude-root.json |
| lifecycle.PostCompact | PostCompact payload | observed | yes | records/compact/012-PostCompact-claude-root.json; records/compact-2/004-PostCompact-claude-root.json |
| lifecycle.compact-then-SessionStart-compact | PreCompact followed by SessionStart source compact in the same thread | observed | yes | records/compact/009-PreCompact-claude-root.json; records/compact-2/001-PreCompact-claude-root.json; records/compact-2/016-PreCompact-claude-root.json |
| output.SessionStart.additionalContext | output ss-ctx | observed | applied: no (hook status: Completed, Completed, Completed) | records/outputs/001-SessionStart-claude-root.json; records/outputs/002-SessionStart-plugin-root.json; records/outputs/003-SessionStart-absolute.json |
| output.UserPromptSubmit.additionalContext | output ups-ctx | observed | applied: no (hook status: Completed) | records/outputs/004-UserPromptSubmit-claude-root.json |
| output.PreToolUse.deny | output pre-deny | observed | failed (Codex hook status: Blocked, Failed, Failed, Failed, Completed, Failed) | records/outputs/007-PreToolUse-m=Bash.json |
| output.PreToolUse.unknown-field-deny | output pre-unknown-field | observed | failed (Codex hook status: Blocked, Failed, Failed, Failed, Completed, Failed) | records/outputs/010-PreToolUse-m=Bash.json |
| output.PostToolUse.additionalContext | output post-ctx | observed | failed (Codex hook status: Completed, Failed, Completed, Failed) | records/outputs/015-PostToolUse-m=Bash.json |
| output.Stop.block-continues | output stop-block | observed | failed (Codex hook status: Failed) | records/stop-block/007-Stop-claude-root.json |
| output.Stop.additionalContext-with-block | output stop-block | observed | failed (Codex hook status: Failed) | records/stop-block/007-Stop-claude-root.json |
| output.Stop.exit2-continues | output stop-exit2 | observed | applied: yes (hook status: Blocked, Completed) | records/stop-exit2/007-Stop-claude-root.json |
| output.SubagentStop.exit2-continues | output substop-exit2 | observed | applied: yes (hook status: none printed) | records/resume-subagent/012-SubagentStop-claude-root.json |
| output.PreCompact.systemMessage | output precompact-sysmsg | observed | hook status: Completed, Completed, Completed | records/compact/009-PreCompact-claude-root.json |
| output.UserPromptSubmit.block | output ups-block | observed | applied: yes (hook status: Blocked) | records/ups-block/004-UserPromptSubmit-claude-root.json |
| claims.skill-reaches-prompt | the plugin skill reaches the model's prompt (codex debug prompt-input) | observed | yes | prompt-input.extract.json |
| claims.role-reaches-prompt | the installed agent role reaches the model's prompt (codex debug prompt-input) | observed | yes | prompt-input.extract.json |
| claims.slash-skills-lists-plugin-skill | the interactive /skills screen lists the plugin skill | not captured | not captured: exec cannot run slash commands; owed to the skills and agents live checks (plan U4, U7) or Jo by hand |  |
| claims.slash-agents-lists-role | the interactive /agents screen lists the installed role | not captured | not captured: exec cannot run slash commands; owed to the skills and agents live checks (plan U4, U7) or Jo by hand |  |

## By hand: ctx transcript item

Judged from `records/main/027-Stop-claude-root.transcript.jsonl` (the main session's rollout as it stood at Stop, redacted). Codex 0.175.0 with this model records tool calls in code mode: each call is one `custom_tool_call` named `exec` whose `input` is JavaScript that calls the real tool.

- Line 35, the call: `{"type":"custom_tool_call","status":"completed","call_id":"call_a1ff8160f3d24419a4843ddff3b115e1","name":"exec","input":"const n=ALL_TOOLS.find(x=>x.name===\"mcp__ctx__status\");text(await tools[n.name]({}))\n"}`
- Line 38, its output (same `call_id`): `{"type":"custom_tool_call_output","call_id":"call_a1ff8160f3d24419a4843ddff3b115e1","output":[{"type":"input_text","text":"Script completed\nWall time 21.5 seconds\nOutput:\n"},{"type":"input_text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"ctx status\\ninitialized: true\\n…"}]}`

Judgement: the transcript does hold a ctx MCP call that ctx answered, but not as a record whose own name or server is ctx. The tool's identity is only inside the `exec` call's code text (`mcp__ctx__status`), and the call is tied to its output by `call_id`. A reader of this transcript must parse the code text to recognise a ctx call.
