#!/usr/bin/env bash
# test/fixtures/capture-git-show.sh — captures what `git show HEAD:./<path>` prints, the one
# program lib/visible.mjs shells out to (gitShowHead), into git-show.txt (a committed SwiftUI file,
# stdout) and git-show.unavailable.txt (the same call for a path HEAD does not have, stderr, and
# the exit code). Run by hand from anywhere; not run by `node --test`. Writes only in a temp folder
# and here.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q .
git -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m init
mkdir -p Sources
printf 'import SwiftUI\n\nstruct Screen: View {\n    var body: some View { Text("hello") }\n}\n' > Sources/Screen.swift
git add Sources/Screen.swift
git -c user.email=t@example.com -c user.name=t commit -q -m screen
cd Sources
{ echo "# git $(git --version | cut -d' ' -f3) show HEAD:./Screen.swift, exit 0"; git show HEAD:./Screen.swift; } > "$here/git-show.txt"
set +e
err="$(git show HEAD:./Gone.swift 2>&1 >/dev/null)"
code=$?
set -e
{ echo "# git $(git --version | cut -d' ' -f3) show HEAD:./Gone.swift, exit $code"; echo "$err" | sed "s|$tmp|<repo>|g"; } > "$here/git-show.unavailable.txt"
cat "$here/git-show.txt" "$here/git-show.unavailable.txt"
