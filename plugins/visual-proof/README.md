# Visual Proof

When an agent has changed something you can see, its last message shows you a screenshot or video taken after the change, or says in one line why there is nothing to show.

It makes skipped proof obvious. It does not check that the picture shows the right thing, and an
agent that gives a false reason in the one line gets through.

## Install

On Claude Code:

```
/plugin marketplace add thewolff/jo-wolff-plugins
/plugin install visual-proof@jo-wolff-plugins
```

On Codex, install it from the same marketplace; `.codex-plugin/plugin.json` points Codex at the
same `hooks/hooks.json`. Trust the hooks when Codex asks.
Codex is covered by tests on recorded payloads only, not yet by a live run; whether a Codex child
agent's edits reach the parent's check is not known.

On OMP, from a shell:

```
omp plugin marketplace add thewolff/jo-wolff-plugins
omp plugin install visual-proof@jo-wolff-plugins
```

OMP does not run `hooks/hooks.json`: on OMP only the skill loads. OMP is not covered yet.

## What it does

**The rule.** When the agent changed a visible file and ends its turn (or posts a Band room reply)
with those changes not yet shown, the message must carry, on a line of its own:

```
Visual proof: <absolute path> — <page, screen or app shown>
Visual proof: none — <reason>
```

A path counts when the file exists, is a regular file, its leading bytes are a PNG, JPEG, GIF,
WebP, HEIC, MP4, MOV or WebM, and it was modified at or after the last visible edit. Any one valid
line among several is enough; an invalid one beside it is named in the message. A line inside a
code block does not count, and `none` needs a reason.

**Visible files.** `.tsx .jsx .vue .svelte .astro .css .scss .html .svg .storyboard .xib`, Android
`.xml` under `res/layout`, `res/drawable` or `res/values`, and `.swift` or `.kt` files with a UI
marker (`import SwiftUI`, `import UIKit`, `some View`, `@Composable`) in the file, in the edit
itself, or in the committed version (so deleting or moving a screen counts). Never: anything under
`node_modules`, `test`, `tests`, `__tests__`, `androidTest`, `fixtures`, `evals`, `dist`, `build` or `.git`; test,
spec, story and minified files; the session's scratchpad; the system temp folder unless the project
itself lives there.

**`hooks/post-tool-use.mjs`** (Edit, Write, MultiEdit, Bash, apply_patch, and the Band reply tool)
records each visible file a call changed in the session's edit log. For Bash it reads only the
targets of `>`, `>>`, `tee`, `sed -i` and `perl -i`, and only those that exist and changed in the
last 10 minutes. A helper's edits arrive with the parent's
session id, so the parent owes their proof. For a Band reply it settles what the reply showed, once
the reply's result says it was delivered. It prints nothing.

**`hooks/stop.mjs`** checks the final message. An accepted line settles the edits it was checked
against. Without one, the turn is blocked once with:

> visual-proof: you changed something visible (`index.html`) and this message shows no capture
> taken since. Open the changed page or screen, capture it, and add a line `Visual proof: <absolute
> path to the image or video> — <what it shows>`. …

If the agent finishes again without one, the turn is allowed and you see
`visual-proof: N visible change(s) finished without proof: <files>`. A helper still running keeps
it quiet; the parent stops again when the helper finishes.

**`hooks/pre-tool-use.mjs`** does the same for a Band room reply (`jam_reply_to_message`), because
in Band you read the room. A reply with an accepted line is allowed and its edits are settled only
when the reply comes back delivered; a reply without one is denied once. One edit causes at most
one block across both hooks.

**The skill** (`skills/visual-proof/SKILL.md`) tells the agent how to capture on the web, a local
HTML page, the iOS Simulator and Android, and how to send the file to you.

**Modes.** `~/.config/visual-proof/config.json` (or `$XDG_CONFIG_HOME/visual-proof/config.json`):
`{"mode": "block"}` is the default; `"observe"` records what it would have done in the session
folder's `observed.jsonl` and says nothing; `"off"` does nothing. `VISUAL_PROOF=off` turns it off
for one session.

**State.** `${XDG_STATE_HOME:-~/.local/state}/visual-proof/sessions/<session>/`: `edits.jsonl`
(time, tool call id, agent id and path per visible edit, never file contents; folder 0700, file
0600), `claims/`, `candidates/`. `scripts/prune.mjs` removes a whole session folder once its newest
file is 30 days old and never trims a live log; `errors.log` alone rotates.

## Known limits

- Files changed by other means in Bash (a Python script, `git merge`, `cp`, a code generator) are
  not seen.
- One capture settles every visible edit before it, even on different pages. The block text lists
  the files so the agent can give several lines.
- `cp` of an old capture gets a new modification time and passes.
- The text after the dash is the agent's word.
- A native file created and deleted without ever being committed is not seen.
- A helper that finishes after the parent's last Stop, with a parent that never resumes, is not
  checked.
- A Stop that reads a session idle for 30 days at the moment the prune moves it aside is quiet
  once; the edit is owed again at the next Stop.
- OMP is not covered yet.

## How it fails

Every hook runs under `lib/hook-runner.mjs` and exits 0 whatever happens; a fault is one line in
`${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log` and a `systemMessage`, never a block.
An edit that cannot be recorded is not checked; a block that cannot be recorded is not given
(`evals/stop-claim-unwritable.scenario.json`). The full table is
[HOW-IT-FAILS.md](HOW-IT-FAILS.md). `test/hook-contract.test.mjs` proves the five fault inputs;
`evals/manifest.json` declares what each hook can answer and the `evals/*.scenario.json` files
prove each one; `e2e/live-run.sh` runs every scenario for the nightly canary.

## Changes in 0.1.1

The skill's capture steps for a local HTML file and for Playwright's browser tool now work as
written: Chrome from the command line for a local file, and Playwright's own folder for its files.

## Changes in 0.1.0

First release: the edit log, the Stop check, the Band reply gate, the skill, and retention by whole
idle session. Claude Code and Codex.
