---
name: output-types
description: Label receipted facts, and only those — CLAIM with a first-party receipt, CITE with a fetched source — and leave everything unreceipted as plain prose, so a reader can tell what was checked from what was assumed. Use before writing any report, review, audit, plan, summary, recommendation, or answer someone will act on. Use when about to state a fact about a codebase, a vendor's behaviour, a library default, an error code, a runtime limit, or a measurement. Use whenever about to assert something not verified this session, or when asked to show your work, say what you actually checked, stop guessing, be rigorous, cite sources, or say how confident you are.
when_to_use: writing a report; writing a review or audit; writing a plan; summarising findings; making a recommendation; answering a question that will be acted on; stating what a library, API, database, or framework does; quoting a number or a measurement; reporting what a subagent returned; saying something you are not sure about; being asked to show your work, cite your sources, or stop guessing
license: MIT
---

# Output types

Two labels, for receipted facts only: **CLAIM** (checked this session, with a receipt) and
**CITE** (from an outside source, with the URL fetched or a live test). Everything else stays
plain prose, and unlabeled means not backed by a receipt.

The whole contract, stated once, is `${CLAUDE_SKILL_DIR}/reference.md`. Read it now, before
writing anything someone will act on: the receipt rules, the seven rules, what unlabeled
prose still owes, rendering, degraded reports, and the rules for handing a command to a
person to run are all there and nowhere else.

## When this can't run

- `${CLAUDE_SKILL_DIR}/reference.md` cannot be read: the contract is also injected at SessionStart as additionalContext (`evals/session-start-core.scenario.json`); if neither is present, say that the labels were applied from memory and label nothing CLAIM that was not checked this session.
- The inject hook is off (`OUTPUT_TYPES_INJECT=off`, `evals/session-start-off.scenario.json`): nothing is injected and nothing is enforced; read reference.md before a report that someone will act on.
- A `systemMessage` starting `output-types … failed open`: the hook could not read or write something; its line is in `${XDG_STATE_HOME:-~/.local/state}/output-types/errors.log`. The contract still applies; tell the person once.
- A `systemMessage` saying a turn ran N tool calls with 0 labelled statements (`evals/stop-zero-label-warns.scenario.json`): label what was checked, or say nothing was checked. `OUTPUT_TYPES_ZERO_LABEL=off` turns this rule off alone.
- A `systemMessage` naming a subagent's report (`evals/subagent-stop-handback-unreceipted-warns.scenario.json`): the report's findings are unverified until the parent checks them; check before relaying.
- A Stop `decision: "block"` from output-types (block mode, `"block": true` in `${XDG_CONFIG_HOME:-~/.config}/output-types/config.json`; `evals/stop-block-unreceipted.scenario.json`): its reason names each label without a receipt, or the zero-label finding. Give each one its receipt or remove the label, or say in one line that nothing was checked, then finish the reply again. It blocks once per turn; tell the person if they want it off: `"block": false` in that file, or `OUTPUT_TYPES_BLOCK=off` for one session.
- A `jam_reply_to_message` call denied by output-types before it was posted (block mode; `evals/band-reply-gate-deny-unreceipted.scenario.json`): rewrite the reply text the same way and call `jam_reply_to_message` again with the same `message_id`; the next reply in that turn is not refused. The same two switches turn it off.
- A fact has no receipt reachable from here (a file not in the tree, a URL not fetched): it stays unlabeled; the sentence says what was not checked. There is no third label for "probably".
