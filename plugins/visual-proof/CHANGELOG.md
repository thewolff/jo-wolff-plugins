# Changelog

All notable changes to visual-proof are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Every version bump adds an entry
here and a `## Changes in <version>` section to README.md: ledger's `gate check` `docs` row
fails naming whichever is missing. The repository root README names the plugin only, never a
version, and changes only when a plugin is added, removed, or its purpose changes.

## [0.1.1]

### Fixed

- `skills/visual-proof/SKILL.md`: the capture steps for a local HTML file and for Playwright's
  browser tool. That tool blocks `file:` pages and saves only inside its own folder, so an agent
  following 0.1.0 captured a copy of the page's markup and left a folder in the repository. The
  steps now run Chrome from the command line for a local file.

## [0.1.0]

### Added

- First release. When an agent has changed something you can see, its last message shows you a
  screenshot or video taken after the change, or says in one line why there is nothing to show.
- `hooks/post-tool-use.mjs` records visible edits (Edit, Write, MultiEdit, apply_patch, and Bash
  `>`, `>>`, `tee`, `sed -i`, `perl -i`) in a per-session log, helpers' edits included.
- `hooks/stop.mjs` checks the final message for a `Visual proof:` line: the file must be an image
  or video by its leading bytes and newer than the last visible edit. Blocks once per last edit,
  then lets the turn end and shows one line.
- `hooks/pre-tool-use.mjs` applies the same check to a Band room reply; the reply's edits settle
  only when its result says it was delivered.
- `skills/visual-proof/SKILL.md`: how to capture on the web, a local HTML page, iOS and Android.
- `scripts/prune.mjs`: removes whole session folders idle for 30 days, safely against a session
  that resumes during the prune; never trims a live edit log.
- Claude Code and Codex (the same hooks file, through `.codex-plugin/plugin.json`).
