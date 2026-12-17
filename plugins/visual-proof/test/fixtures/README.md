# Fixtures

Captured real output, replayed by the tests so they run without the program or the network.

The rule (the repository test bar, checked by `ledger gate check` before a push): **every
`<x>.txt` has an `<x>.unavailable.txt` sibling**, the program's real output when it cannot do the
job, so the adapter's unavailable path is tested against what the program really prints.

- `git-show.txt`, `git-show.unavailable.txt`: `git show HEAD:./<path>` for a committed SwiftUI file
  and for a path HEAD lacks (exit 128). Made by `capture-git-show.sh`, run by hand. Replayed by
  `test/visible-git.test.mjs`.
- `jam-reply-results.json`: the tool results of real Band room replies
  (`mcp__jam__jam_reply_to_message`), one per distinct text, uuids replaced. Made by
  `capture-jam-results.mjs <transcript.jsonl>...`, run by hand. Replayed by `test/verdict.test.mjs`.
- `media/`: one small real file per accepted media kind and a text file named `.png`. Made by
  `media/make.sh` (ffmpeg, cwebp, macOS sips), run by hand. Used by `test/proof.test.mjs`.
