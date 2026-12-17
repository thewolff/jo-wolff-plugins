# How visual-proof fails

Every piece that can fail, how it fails, where that is visible, and what the person does. The
scenarios that prove the failing-open paths are `evals/post-tool-use-unwritable-warns.scenario.json`,
`evals/stop-claim-unwritable.scenario.json` and `evals/pre-tool-use-claim-unwritable.scenario.json`.

| Piece | Fails how | Visible where | The person does |
|---|---|---|---|
| Any hook (`hooks/*.mjs`) | stdin not JSON; the handler throws; no answer in 4 s | one line in `${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log`; a `systemMessage` `visual-proof <event> failed open: …`; the call or turn is allowed | nothing for one line; a repeating line is a bug: open an issue with the line |
| Edit log cannot be written (PostToolUse) | the state folder is unwritable or full | `visual-proof PostToolUse failed open: could not record the visible edit to <path>; that edit is not checked`, and errors.log | fix the folder's permissions; that one edit goes unchecked |
| Edit log unreadable (Stop, Band gate) | the file is not readable | quiet, and an errors.log line `… edits.jsonl unreadable` | fix the file's permissions |
| Edit log has a torn or foreign line | a write cut short | the line is skipped; the rest counts | nothing |
| Claim cannot be written (Stop, Band gate) | the claims folder is unwritable | the turn or reply is allowed: `visual-proof Stop failed open: could not record the block …` (or `PreToolUse … the deny`), and errors.log | fix the folder; that turn went unchecked |
| Settle or candidate cannot be written | the session folder is unwritable | a `failed open` message; the edits stay owed and come up at the next Stop | fix the folder |
| Capture file cannot be read | missing, not a file, not an image or video, older than the edit | the block text leads with the reason; counts toward the single block | the agent captures again |
| Session killed between the block and the retry | the claim is spent, the edits unsettled | the next turn's Stop settles them as unproved and shows the one line | nothing |
| A helper finishes after the parent's last Stop and the parent never resumes | no Stop comes | nothing shown (known limit) | look at the helper's work yourself |
| `git show HEAD:<path>` (native files only) | git missing, not a repository, the path not committed, over 1 s | the file counts as not visible unless a marker is on disk or in the edit; no message | nothing; a deleted screen in an uncommitted file is not seen |
| Config file | missing (the default `block`), unreadable, not an object, a bad mode | the default applies; an errors.log line names the file | fix the file |
| `scripts/prune.mjs` | the state folder is unreadable; a folder cannot be moved or removed | `prune: could not …` on stderr; the folder stays; exit 0 | nothing for one night; a repeating line is a permissions problem on the named folder |
| `scripts/prune.mjs` crashes after moving a folder aside | the folder sits in `sessions/.pruning/` | nothing; the next run removes it or puts it back | nothing |
| `e2e/live-run.sh` (the canary) | `claude` missing or cannot log in | exit 75 with the reason on the last line | nothing; the canary tries again |
| `evals/*.scenario.json` | an outcome with no scenario, or a scenario whose check fails | `ledger gate check` row `evals` names it | fix the scenario; `bash e2e/live-run.sh --no-live` replays them offline |
