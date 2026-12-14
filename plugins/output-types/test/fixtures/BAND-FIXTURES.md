# Band fixtures: where they come from

Two fixtures back the Band reply checks added in 0.4.0. Neither is hand-written, and only the first
is a capture.

## `cc-band-reply.jsonl`: a redacted real turn

- **Source.** One turn of a Band router session transcript on the maintainer's machine:
  `~/.claude/projects/-Users-<login>-Jam-router/<session id>.jsonl`, entries 508 to 556 (0-based,
  counting non-empty lines) of 660. The session id and login are left out here because they are
  real. The turn opens with a Band room message (entry 508), runs seven `Bash` calls and one
  `Write`, posts one `mcp__jam__jam_reply_to_message` call (entry 553, result at 554), and ends with
  a final assistant text (entry 556).
- **Made by** `test/fixtures/redact-band-turn.sh`, run by hand on 2026-12-14:
  `bash plugins/output-types/test/fixtures/redact-band-turn.sh <transcript> 508 556`. It refuses
  to write when any source string or id-like key of 6 or more characters (other than the kept
  vocabulary below) survives in its output, or when `/Users/` or the login name does.
- **Kept as captured:** entry types and their order (`user`, `attachment`, `api-request-blob`,
  `api-request`, `assistant`, `last-prompt`, `custom-title`, `agent-name`, `mode`,
  `session-owner`, `atis-latch`), every key name, the `tool_use` and `tool_result` structure, tool
  names (`Bash`, `Write`, `mcp__jam__jam_reply_to_message`), `isSidechain`, `isMeta`, the shape of
  `toolUseResult` (a string on the reply's result), numbers, booleans and nulls, and the
  fixed-vocabulary values of `type`, `role`, `subtype`, `userType`, `entrypoint`, `permissionMode`,
  `promptSource`, `turnOrigin`, `stop_reason` and similar keys.
- **Substituted:** every other string. That covers the Band envelope's message and context bodies,
  the reply's `text`, the final assistant text, every command, tool output and thinking block,
  sender names and handles, `message_id`, room and sender ids, `session_id`, `cwd` (now `/work`),
  and every path. Every uuid and `toolu_`/`msg_`/`req_` id, including object keys that are ids,
  is replaced by a fixed stand-in (`00000000-0000-4000-8000-…`, `toolu_redacted…`), the same
  stand-in for the same original, so `uuid`, `parentUuid`, `promptId` and `tool_use_id` links
  still hold. Timestamps become `2026-01-01T00:00:00Z` plus one second per distinct value.
- **Inserted on purpose, not captured:**
  - the opener's text: `Band room message (redacted stand-in): does the handler return early on a missing id?`;
  - the reply's `text`: `Checked the handler.` and then `**CLAIM** the handler returns early on a
    missing id.`, a label with no receipt, because the tests need one;
  - the final assistant text: `Replied in the room.`

## `cc-band-pretooluse-payload.json`: derived, not captured

No PreToolUse payload from a Band session has been captured. This one is put together from:

- **The redacted turn above:** `tool_name`, `tool_input` (`message_id`, `text`), `tool_use_id`,
  `prompt_id` (the opener's `promptId`), `session_id`, and `cwd`; `transcript_path` is a stand-in
  built from the session id.
- **The shape of delegation's captured MCP PreToolUse payload**
  (`plugins/delegation/test/fixtures/start-session.json`, captured from the desktop app on
  2026-11-11): the top-level key set, and the stand-ins for `effort`, `permission_mode`,
  `scratchpad_dir` and `mcp_server` (`{}`).
- **Inferred, not observed:** that a Band session's PreToolUse payload has the same key set as the
  desktop app's, and that it carries `prompt_id` at all. Without `prompt_id` the gate keys the turn
  on the transcript's turn opener, and with neither it allows. The live Band check listed in
  `evals/manifest.json` (`manual`) is what settles this.
