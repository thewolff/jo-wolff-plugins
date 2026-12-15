// text.mjs — every sentence skill-check shows the agent or the person, in one place.

export const INJECT_TEXT = "skill-check: before your first tool call this turn, check your skill list for skills that apply to this request. Load each one that applies with the Skill tool, and write one line `Skills: <name>, <name>` naming them, or `Skills: none` if none apply.";

/** The Stop block reason for a turn that ran `n` non-ignored tool calls. */
export const blockReason = (n) => `skill-check: this turn ran ${n} tool calls without loading a skill or saying which skills apply. Add one line \`Skills: <names>\` (or \`Skills: none\`) to your reply and finish. To turn this off, set "mode": "observe" in ~/.config/skill-check/config.json.`;

export const failedOpen = (event, why) => `skill-check ${event} failed open: ${why}`;
