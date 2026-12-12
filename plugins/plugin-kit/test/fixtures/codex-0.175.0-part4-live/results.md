# Codex parity part 4 live checks (codex-cli 0.175.0)

A row passes only on the evidence it names; a row whose session failed is `unknown: session failed`.

| check | evidence | result | detail |
|---|---|---|---|
| U4 injector output-types | "Output types: label receipted facts" in a developer message with output-types installed, and not without it | pass | with: thread found, exit 0, marker true; without: thread found, exit 0, marker false |
| U4 injector i-have-audhd | "i-have-audhd" in a developer message with i-have-audhd installed, and not without it | pass | with: thread found, exit 0, marker true; without: thread found, exit 0, marker false |
| U4 injector coordinator | "The system clock reads" in a developer message with coordinator installed, and not without it | pass | with: thread found, exit 0, marker true; without: thread found, exit 0, marker false |
| U4 injector ask-graham | "ask-graham (intensity every-idea)" in a developer message with ask-graham installed, and not without it | pass | with: thread found, exit 0, marker true; without: thread found, exit 0, marker false |
| U4 injector brb | brb's away.json for this session (its UserPromptSubmit hook ran on Codex) | pass | thread found, exit 0; away.json true |
| R14 recorder output-types only | a tool-call line naming live-recorder-output-types in output-types's codex-tools/<thread>.jsonl | pass | thread found, exit 0; line true |
| R14 recorder ctx-watch only | a tool-call line naming live-recorder-ctx-watch in ctx-watch's codex-tools/<thread>.jsonl | pass | thread found, exit 0; line true |
| R14 recorder brb only | a tool-call line naming live-recorder-brb in brb's codex-tools/<thread>.jsonl | pass | thread found, exit 0; line true |
| R14 recorder ask-graham only | a tool-call line naming live-recorder-ask-graham in ask-graham's codex-tools/<thread>.jsonl | pass | thread found, exit 0; line true |
| R14 control: no plugin installed | the call is in the rollout and no recorder has a line for it | pass | thread found, exit 0; call in rollout true |
| R14 control: output-types installed, hooks not trusted | the call is in the rollout and no recorder has a line for it (the line comes from the hook) | pass | thread found, exit 0; call in rollout true |
| U5 continuity compaction | a compaction in the rollout, then "Session state (auto-captured before compaction)" in a developer message | pass | first: thread found, exit 0; resumed: thread found, exit 0; restored true |
| U4 skill listed output-types/output-types | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed i-have-audhd/i-have-audhd | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed paired-coding/paired-coding | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ask-graham/ask-graham | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed reminders-review/reminders-review | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed pattern-check/pattern-check | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ledger/disable | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ledger/enable | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ledger/record | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ledger/review | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/accessibility | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/api-and-interface-design | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/code-review-and-quality | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/cross-model-review | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/ctx | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/debugging-and-error-recovery | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/deprecation-and-migration | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/documentation-and-adrs | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/execute-plan | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/git-workflow-and-versioning | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/humanizer | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/impeccable | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/interview-me | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/observability-and-instrumentation | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/performance-optimization | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/research | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/resolving-merge-conflicts | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/security-and-hardening | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/seo-audit | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/spec-and-plan | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/test-driven-development | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed as2-skills/writing-for-agents | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed plugin-kit/new-mod | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed plugin-kit/new-plugin | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ctx-watch/ctx-watch | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed ctx-watch/repair | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed delegation/delegation | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed continuity/handoff | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed brb/brb | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill listed coordinator/coordinator | the skill's name in a successful `codex debug prompt-input` | pass | prompt-input exit 0 |
| U4 skill loaded output-types/output-types (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded i-have-audhd/i-have-audhd | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded paired-coding/paired-coding (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ask-graham/ask-graham (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded reminders-review/reminders-review (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded pattern-check/pattern-check (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ledger/disable (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ledger/enable (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ledger/record (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ledger/review (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded as2-skills/accessibility | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded as2-skills/humanizer (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded as2-skills/impeccable (extra frontmatter keys) | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded plugin-kit/new-mod | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded ctx-watch/ctx-watch | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded delegation/delegation | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded continuity/handoff | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded brb/brb | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |
| U4 skill loaded coordinator/coordinator | a plain cat/head/tail/sed -n read of the skill's SKILL.md whose own output holds its name: line | unknown: skill read not observed | thread found, exit 0; read observed false |

52 of 71 passed.
