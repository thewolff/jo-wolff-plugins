---
name: visual-proof
description: When an agent has changed something you can see, its last message shows you a screenshot or video taken after the change, or says in one line why there is nothing to show.
---

# Visual Proof

Use this after you change anything a person can see: a web page, a local HTML file, a stylesheet,
an SVG, an iOS or Android screen. Before you finish, open the changed page or screen, capture it,
and end your message (or your Band room reply) with one line:

```
Visual proof: <absolute path to the image or video> — <the page, screen or app it shows>
```

or, when there is nothing to show or the change is not finished:

```
Visual proof: none — <why>
```

The Stop hook checks the line. The file must exist, be a PNG, JPEG, GIF, WebP, HEIC, MP4, MOV or
WebM (it reads the leading bytes, not the name), and be newer than your last visible edit. Without
an accepted line you are sent back once; finishing again without one is allowed, and the person
sees `visual-proof: N visible change(s) finished without proof: <files>`. The dash can be an em
dash, an en dash, `-` or `--`.

## Steps

1. Finish the change, and any helper's change, first. A capture counts only when it was taken after
   the last visible edit, so capture last.
2. Capture what changed. Save it outside the repository (the session's scratchpad, or the system
   temp folder) under an absolute path:
   - Web app or site: the browser tool's screenshot (the built-in browser pane, Claude in Chrome or
     Playwright's `browser_take_screenshot` with a `filename`). The browser pane and the iOS
     Simulator tools already save to a file and name the path in their result (`[Image: source: …]`);
     use that path. Playwright's tool refuses a `filename` outside its own folder: give a bare file
     name and use the path it reports, inside `.playwright-mcp/` in the repository. Never commit
     that file, and say in your message where it is; leave the rest of the folder alone.
   - Local HTML file, or no browser tool: run Chrome itself. It opens `file:///abs/path/page.html`
     (Playwright's browser tool blocks `file:` pages) and saves anywhere. On macOS:
     `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --user-data-dir=<scratchpad>/chrome --window-size=1280,900 --screenshot=/abs/out.png <url>`.
     Capture the file or page itself, never a copy of its markup.
   - iOS Simulator: `xcrun simctl io booted screenshot /abs/out.png`; for motion,
     `xcrun simctl io booted recordVideo /abs/out.mov` and stop it with Ctrl-C.
   - Android emulator or device: `adb exec-out screencap -p > /abs/out.png`; for motion,
     `adb shell screenrecord /sdcard/out.mp4`, then `adb pull /sdcard/out.mp4 /abs/out.mp4`.
3. Look at the capture yourself (read the image) and check it shows the change.
4. Add the `Visual proof:` line on a line of its own, outside any code block. Several changed pages
   get several lines; any one accepted line settles every visible edit before it, so name each page
   you changed.
5. Send the file to the person too when you can: `SendUserFile` in Claude Code, or a Band artifact
   tool in a Band room. In a Band room the line goes in the `jam_reply_to_message` text, because the
   person reads the room.

## When this can't run

- **No browser tool, no Chrome, no simulator or emulator here.** You cannot capture. Write
  `Visual proof: none — <what is missing>` and tell the person which page or screen to look at.
- **`xcrun simctl` fails with no booted device.** Boot one (`xcrun simctl boot "<device name>"`) or
  write `Visual proof: none — no simulator booted` and say so.
- **`adb` is missing or `adb devices` lists nothing.** Write `Visual proof: none — no Android device
  or emulator` and say so.
- **`SendUserFile` or a Band artifact tool is not available.** The path in the line is enough; the
  person opens it.
- **No `jam_reply_to_message` (not in a Band room).** The line goes in your final message.
- **The turn came back with `visual-proof: the \`Visual proof:\` line does not count: …`.** The reason
  names the problem: the file is missing, is not an image or video, or is older than your last edit.
  Capture again after the last edit and fix the line.
- **The turn came back with `visual-proof: you changed something visible (…)`.** You changed a visible
  file and gave no line. Capture and add the line, or add `Visual proof: none — <why>`. The person
  turns it off with `"mode": "off"` in `~/.config/visual-proof/config.json`, or `VISUAL_PROOF=off`
  for one session. The proof for this is `evals/stop-block-no-proof.scenario.json`.
- **A message starts `visual-proof <event> failed open: <why>`.** The hook could not record an edit,
  a block or a reply's proof, so that turn was let through unchecked; the line is also in
  `${XDG_STATE_HOME:-~/.local/state}/visual-proof/errors.log`. Tell the person once; do not treat the
  turn as checked (`evals/stop-claim-unwritable.scenario.json`).
- **The hook script is missing (`no such file`).** The plugin is not installed where
  `CLAUDE_PLUGIN_ROOT` points. Follow the steps by hand anyway and say that nothing checked them.
