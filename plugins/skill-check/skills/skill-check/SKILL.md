---
name: skill-check
description: Asks the agent to name the skills that apply before it works, and records whether it did.
---

# Skill Check

On each work prompt, a line starting `skill-check:` arrives with the prompt and asks you to check
your skill list before your first tool call. Load each skill that applies with the Skill tool,
and write one line `Skills: <name>, <name>` naming them, or `Skills: none` when none apply. At the
end of the turn the Stop hook records whether you did: a loaded skill, a `Skills:` line (in your
reply text or in a Band reply), or neither. In the default mode (`observe`) it only records; the
person sees nothing. In `block` mode a turn with tool calls and neither is sent back once.

## Steps

1. Read the `skill-check:` line. Before the first tool call, look at the skill list for skills
   whose description matches the request.
2. Load each one that applies with the Skill tool (or read its `SKILL.md`), and follow it.
3. Write one line, on its own: `Skills: research, test-driven-development`, or `Skills: none`.
   The label may be bold (`**Skills:** none`). In a Band room, the line may go in the reply you
   post with `jam_reply_to_message`.

Short acknowledgements (`ok`, `thanks`, two words or fewer), slash commands, Stop-hook feedback,
brb words, Band permission answers and turns another agent's or session's message opened get no
`skill-check:` line and are not checked.

## When this can't run

- **No `skill-check:` line arrived with a work prompt.** The plugin is off (`"mode": "off"` in
  `~/.config/skill-check/config.json`, or `SKILL_CHECK=off` in the environment), or the prompt
  was classified as a skip (acknowledgement, slash command, hook feedback, brb word, or a message
  from another agent or session). Nothing is recorded for that turn; do the work as usual.
- **Mode is `observe` (the default).** The Stop hook records a verdict under
  `${XDG_STATE_HOME:-~/.local/state}/skill-check/turns/` and never blocks. Nothing to do.
- **The turn came back with `skill-check: this turn ran <n> tool calls without loading a skill
  or saying which skills apply.`** That is `block` mode, once per turn. Add one line
  `Skills: <names>` (or `Skills: none`) to the reply and finish. The person turns blocking off
  with `"mode": "observe"` in `~/.config/skill-check/config.json`.
- **The command printed `skill-check Stop failed open: could not record the verdict`.** The
  verdict file could not be written, so the turn was not checked and is never blocked; the line
  is also in `${XDG_STATE_HOME:-~/.local/state}/skill-check/errors.log`. Tell the person once.
- **The command printed `skill-check Stop failed open: could not record the block`.** The turn
  failed the check in `block` mode, but the block record could not be written, so no block was
  given (no record, no block). Tell the person once; the verdict is still recorded.
- **The command printed `skill-check UserPromptSubmit failed open: <why>`.** The config file
  did not parse (defaults apply: `observe`) or the turn's marker could not be written (the
  `skill-check:` line was still added, but the Stop hook will not check this turn). Tell the
  person once; `errors.log` has the line.
- **The payload had no `prompt_id` (Claude Code) or `turn_id` (Codex).** No marker is written
  and the Stop hook does nothing that turn. Nothing to do.
- **`node scripts/measure.mjs` printed `INCOMPLETE COVERAGE`.** Markers exist for fewer than 95%
  of the Band prompts in the transcripts (or the reverse), so the primary metric is printed as
  `partial`. Do not read it as the week's figure; check `errors.log` for marker write faults.
- **On Codex.** Until the live captures confirm how Codex reads a skill and posts a Band reply,
  a failing Codex turn is recorded and never blocked, and a turn whose tool log is missing,
  incomplete or truncated is recorded `unchecked` with the reason. On Codex a `Skills:` line in a
  Band reply does not count (its delivery cannot be confirmed): put the line in the final reply too.

The scenario that proves the hook's first outcome is `evals/prompt-work-injects.scenario.json`.
