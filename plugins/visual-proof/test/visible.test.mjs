// test/visible.test.mjs — lib/visible.mjs: which edits count as visible, for each tool and each
// Bash form, and the never-visible paths. The SwiftUI cases that need a real git history are in
// test/visible-git.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";
import { bashTargets, isVisiblePath, patchSections, visibleEdits } from "../lib/visible.mjs";

const CWD = "/work/app";
const noFile = { readFile: () => null, gitShow: () => null, tmpRoots: ["/tmp", "/var/folders/xx/T"] };
const edit = (file_path, extra = {}) => ({ tool_name: "Edit", cwd: CWD, tool_input: { file_path, old_string: "a", new_string: "b", ...extra } });
const bash = (command, cwd = CWD) => ({ tool_name: "Bash", cwd, tool_input: { command } });

test("always-visible extensions count for Edit, Write and MultiEdit", () => {
  for (const ext of ["tsx", "jsx", "vue", "svelte", "astro", "css", "scss", "html", "svg", "storyboard", "xib"]) {
    assert.deepEqual(visibleEdits(edit(`${CWD}/src/a.${ext}`), noFile), [`${CWD}/src/a.${ext}`], ext);
  }
  assert.deepEqual(visibleEdits({ tool_name: "Write", cwd: CWD, tool_input: { file_path: `${CWD}/index.html`, content: "<p/>" } }, noFile), [`${CWD}/index.html`]);
  assert.deepEqual(visibleEdits({ tool_name: "MultiEdit", cwd: CWD, tool_input: { file_path: `${CWD}/a.css`, edits: [] } }, noFile), [`${CWD}/a.css`]);
});

test("other extensions are not visible: ts, js, json, md, py, plain xml", () => {
  for (const p of ["src/a.ts", "src/a.js", "package.json", "README.md", "x.py", "pom.xml", "app/src/main/AndroidManifest.xml"]) {
    assert.deepEqual(visibleEdits(edit(`${CWD}/${p}`), noFile), [], p);
  }
});

test("Android xml counts only under res/layout, res/drawable or res/values (with qualifiers)", () => {
  for (const p of ["app/src/main/res/layout/main.xml", "app/src/main/res/drawable/bg.xml", "app/src/main/res/values/strings.xml", "app/src/main/res/values-night/colors.xml", "app/src/main/res/layout-land/main.xml"]) {
    assert.deepEqual(visibleEdits(edit(`${CWD}/${p}`), noFile), [`${CWD}/${p}`], p);
  }
  assert.deepEqual(visibleEdits(edit(`${CWD}/app/src/main/res/xml/backup.xml`), noFile), []);
});

test("never visible: excluded folders, test and story names, minified files", () => {
  for (const p of ["node_modules/x/a.css", "test/a.html", "tests/a.tsx", "src/__tests__/a.tsx", "app/src/androidTest/java/a.css", "fixtures/a.html", "evals/a.html", "dist/a.css", "build/a.css", ".git/a.html", "src/a.test.tsx", "src/a.spec.jsx", "src/a.stories.tsx", "public/a.min.css"]) {
    assert.deepEqual(visibleEdits(edit(`${CWD}/${p}`), noFile), [], p);
  }
});

test("an excluded folder name above the working directory does not exclude the project", () => {
  const cwd = "/home/me/build/app";
  assert.deepEqual(visibleEdits({ ...edit(`${cwd}/a.html`), cwd }, noFile), [`${cwd}/a.html`]);
});

test("the scratchpad is never visible, even inside the working directory", () => {
  const p = { ...edit("/tmp/claude/s/1/scratchpad/page.html"), scratchpad_dir: "/tmp/claude/s/1/scratchpad", cwd: "/tmp/claude/s/1/scratchpad" };
  assert.deepEqual(visibleEdits(p, noFile), []);
});

test("the temp directory is not visible unless the file is inside the working directory", () => {
  assert.deepEqual(visibleEdits(edit("/tmp/scratch/page.html"), noFile), []);
  assert.deepEqual(visibleEdits(edit("/var/folders/xx/T/page.html"), noFile), []);
  const cwd = "/tmp/proj";
  assert.deepEqual(visibleEdits({ ...edit("/tmp/proj/page.html"), cwd }, noFile), ["/tmp/proj/page.html"]);
  // /private/tmp is the same place as /tmp on macOS.
  assert.deepEqual(visibleEdits({ ...edit("/private/tmp/proj/page.html"), cwd }, noFile), ["/private/tmp/proj/page.html"]);
  assert.deepEqual(visibleEdits({ ...edit("/private/tmp/other/page.html"), cwd }, noFile), []);
});

test("a relative path is taken from the payload's cwd", () => {
  assert.deepEqual(visibleEdits(edit("src/a.css"), noFile), [`${CWD}/src/a.css`]);
});

test("apply_patch: add, update, delete and move each count, with relative paths from cwd", () => {
  const patch = ["*** Begin Patch", "*** Add File: src/new.tsx", "+export const A = () => null;", "*** Update File: src/old.css", "@@", "-a", "+b", "*** Delete File: public/gone.html", "*** Update File: src/from.vue", "*** Move to: src/to.vue", "@@", "-x", "+y", "*** Add File: src/util.ts", "+x", "*** End Patch"].join("\n");
  const got = visibleEdits({ tool_name: "apply_patch", cwd: CWD, tool_input: { command: patch } }, noFile);
  assert.deepEqual(got, [`${CWD}/src/new.tsx`, `${CWD}/src/old.css`, `${CWD}/public/gone.html`, `${CWD}/src/from.vue`, `${CWD}/src/to.vue`]);
});

test("patchSections gives each file its own text, a move belonging to its update", () => {
  const patch = "*** Begin Patch\n*** Update File: A.swift\n+import SwiftUI\n*** Move to: B.swift\n*** Update File: Model.swift\n+let x = 1\n*** End Patch";
  const s = patchSections(patch);
  assert.match(s.get("A.swift"), /import SwiftUI/);
  assert.match(s.get("B.swift"), /import SwiftUI/);
  assert.doesNotMatch(s.get("Model.swift"), /SwiftUI/);
});

test("Swift and Kotlin count only with a UI marker: on disk now, in the tool's input, or committed", () => {
  const swift = `${CWD}/Sources/Screen.swift`;
  assert.deepEqual(visibleEdits(edit(swift), noFile), [], "no marker anywhere");
  assert.deepEqual(visibleEdits(edit(swift), { ...noFile, readFile: () => "import SwiftUI\nstruct S: View {}" }), [swift], "on disk");
  assert.deepEqual(visibleEdits(edit(swift, { old_string: "var body: some View {", new_string: "var body: some View { Text(\"x\")" }), noFile), [swift], "in the input");
  assert.deepEqual(visibleEdits(edit(swift), { ...noFile, gitShow: () => "import UIKit\n" }), [swift], "committed");
  const kt = `${CWD}/app/src/main/java/Screen.kt`;
  assert.deepEqual(visibleEdits(edit(kt), { ...noFile, readFile: () => "@Composable\nfun Screen() {}" }), [kt]);
  assert.deepEqual(visibleEdits(edit(kt), { ...noFile, readFile: () => "class Repo" }), []);
});

test("the committed version is asked for only when the file and the input both miss", () => {
  let asked = 0;
  const swift = `${CWD}/Screen.swift`;
  visibleEdits(edit(swift), { ...noFile, readFile: () => "import SwiftUI", gitShow: () => (asked++, null) });
  assert.equal(asked, 0);
  visibleEdits(edit(swift), { ...noFile, gitShow: () => (asked++, null) });
  assert.equal(asked, 1);
});

test("a patch marker in one file's section does not make another Swift file visible", () => {
  const patch = "*** Begin Patch\n*** Update File: Sources/Screen.swift\n+import SwiftUI\n*** Update File: Sources/Model.swift\n+let x = 1\n*** End Patch";
  assert.deepEqual(visibleEdits({ tool_name: "apply_patch", cwd: CWD, tool_input: { command: patch } }, noFile), [`${CWD}/Sources/Screen.swift`]);
});

test("Bash: > and >> targets", () => {
  assert.deepEqual(bashTargets("echo hi > a.html"), [{ path: "a.html", base: null }]);
  assert.deepEqual(bashTargets("echo hi >> /abs/a.css"), [{ path: "/abs/a.css", base: null }]);
  assert.deepEqual(bashTargets("printf x>b.svg"), [{ path: "b.svg", base: null }]);
  assert.deepEqual(bashTargets("cmd 2>/dev/null >&2"), []);
  assert.deepEqual(visibleEdits(bash("echo '<p>' > page.html"), noFile), [`${CWD}/page.html`]);
});

test("Bash: tee, with and without -a, several files", () => {
  assert.deepEqual(visibleEdits(bash("echo x | tee a.css b.html"), noFile), [`${CWD}/a.css`, `${CWD}/b.html`]);
  assert.deepEqual(visibleEdits(bash("echo x | tee -a a.css > /dev/null"), noFile), [`${CWD}/a.css`]);
});

test("Bash: sed -i in its GNU and BSD forms; sed without -i writes nothing", () => {
  assert.deepEqual(visibleEdits(bash("sed -i 's/a/b/' src/a.css"), noFile), [`${CWD}/src/a.css`]);
  assert.deepEqual(visibleEdits(bash("sed -i '' 's/a/b/' src/a.css src/b.html"), noFile), [`${CWD}/src/a.css`, `${CWD}/src/b.html`]);
  assert.deepEqual(visibleEdits(bash("sed -i.bak -e 's/a/b/' -e 's/c/d/' a.vue"), noFile), [`${CWD}/a.vue`]);
  assert.deepEqual(visibleEdits(bash("sed -E -i '' 's/a/b/' a.svelte"), noFile), [`${CWD}/a.svelte`]);
  assert.deepEqual(visibleEdits(bash("sed --in-place=.orig 's/a/b/' a.astro"), noFile), [`${CWD}/a.astro`]);
  assert.deepEqual(visibleEdits(bash("sed 's/a/b/' a.css"), noFile), []);
  assert.deepEqual(visibleEdits(bash("sed -n '1,5p' a.css"), noFile), []);
});

test("Bash: perl -i, in clusters", () => {
  assert.deepEqual(visibleEdits(bash("perl -pi -e 's/a/b/' a.css"), noFile), [`${CWD}/a.css`]);
  assert.deepEqual(visibleEdits(bash("perl -i.bak -pe 's/a/b/g' a.html b.ts"), noFile), [`${CWD}/a.html`]);
  assert.deepEqual(visibleEdits(bash("perl -ne 'print' a.css"), noFile), []);
});

test("Bash: a cd inside parentheses ends with them; one inside braces does not", () => {
  assert.deepEqual(visibleEdits(bash("(cd tests); echo x > page.html"), noFile), [`${CWD}/page.html`]);
  assert.deepEqual(visibleEdits(bash("(cd a; (cd b; echo x > x.css); echo x > y.css); echo x > z.css"), noFile), [`${CWD}/a/b/x.css`, `${CWD}/a/y.css`, `${CWD}/z.css`]);
  assert.deepEqual(visibleEdits(bash("cd sub && (cd tests && ls) && echo x > k.css"), noFile), [`${CWD}/sub/k.css`]);
  assert.deepEqual(visibleEdits(bash("{ cd sub; echo x > k.css; }; echo x > m.css"), noFile), [`${CWD}/sub/k.css`, `${CWD}/sub/m.css`]);
  assert.deepEqual(visibleEdits(bash("case $1 in a) echo x > k.css ;; esac"), noFile), [`${CWD}/k.css`]);
});

test("Bash: a cd in one part of a pipeline does not reach what follows", () => {
  assert.deepEqual(visibleEdits(bash("cd tests | cat; echo x > page.html"), noFile), [`${CWD}/page.html`]);
  assert.deepEqual(visibleEdits(bash("cd sub && cd tests | tee log.css; echo x > k.css"), noFile), [`${CWD}/sub/log.css`, `${CWD}/sub/k.css`]);
  assert.deepEqual(visibleEdits(bash("(cd tests; ls) | cat; echo x > k.css"), noFile), [`${CWD}/k.css`]);
  assert.deepEqual(visibleEdits(bash("cd sub || exit 1; echo x | tee k.css"), noFile), [`${CWD}/sub/k.css`]);
});

test("Bash: cd takes its options; a background cd does not reach what follows", () => {
  assert.deepEqual(visibleEdits(bash("cd -- web && echo x > index.html"), noFile), [`${CWD}/web/index.html`]);
  assert.deepEqual(visibleEdits(bash("cd -P web && echo x > index.html"), noFile), [`${CWD}/web/index.html`]);
  assert.deepEqual(visibleEdits(bash("cd tests & wait; echo x > index.html"), noFile), [`${CWD}/index.html`]);
  assert.deepEqual(visibleEdits(bash("cd sub; cd tests && ls & echo x > index.html"), noFile), [`${CWD}/sub/index.html`]);
  assert.deepEqual(visibleEdits(bash("(cd a; cd b & echo x > i.css); echo x > k.css"), noFile), [`${CWD}/a/i.css`, `${CWD}/k.css`]);
  assert.deepEqual(visibleEdits(bash("cd sub && npm run build 2>&1 | tail -3; echo x > k.css"), noFile), [`${CWD}/sub/k.css`]);
});

test("Bash: quoted options count as options", () => {
  for (const c of [`sed "-i" "s/a/b/" a.css`, `sed '--in-place' 's/a/b/' a.css`, `sed "-i" "" "-e" "s/a/b/" a.css`, `perl "-pi" "-e" "s/a/b/" a.css`, `if true; then sed -i '' 's/a/b/' a.css; fi`]) {
    assert.deepEqual(visibleEdits(bash(c), noFile), [`${CWD}/a.css`], c);
  }
  assert.deepEqual(visibleEdits(bash(`sed "-n" "1,5p" a.css`), noFile), []);
});

test("Bash: cd earlier in the command moves the base for relative targets", () => {
  assert.deepEqual(visibleEdits(bash("cd /other/site && sed -i '' 's/a/b/' index.html"), noFile), ["/other/site/index.html"]);
  assert.deepEqual(visibleEdits(bash("cd sub; echo x > a.css"), noFile), [`${CWD}/sub/a.css`]);
});

test("Bash: a heredoc body is not read as redirects", () => {
  const cmd = "cat > page.html <<'EOF'\n<div> a > b.css </div>\nEOF\necho done";
  assert.deepEqual(visibleEdits(bash(cmd), noFile), [`${CWD}/page.html`]);
});

test("Bash: quoted text is not a redirect; a target with a variable is skipped", () => {
  assert.deepEqual(visibleEdits(bash("echo 'a > b.html'"), noFile), []);
  assert.deepEqual(visibleEdits(bash("echo \"x\" > \"$OUT/a.html\""), noFile), []);
  assert.deepEqual(visibleEdits(bash("echo x > 'my page.html'"), noFile), [`${CWD}/my page.html`]);
});

test("Bash: the home folder is followed in a cd and in a target, however it is written", () => {
  const home = "/home/jo";
  const at = (cmd) => visibleEdits(bash(cmd), { ...noFile, home });
  for (const cmd of ["cd ~/site && echo x > index.html", "cd \"$HOME/site\" && echo x > index.html", "cd ${HOME}/site && echo x > index.html", "cd ~ && cd site && echo x > index.html", "cd && echo x > site/index.html", "cd ~/a/.. && echo x > site/index.html", "echo x > ~/site/index.html", "echo x > \"$HOME/site/index.html\""]) {
    assert.deepEqual(at(cmd), ["/home/jo/site/index.html"], cmd);
  }
  assert.deepEqual(at("echo x > $HOMEPAGE/a.html"), [], "another variable that starts the same");
  assert.deepEqual(at("echo x > $HOME/$SUB/a.html"), [], "a second variable stays unknown");
  assert.deepEqual(visibleEdits(bash("echo x > ~/a.html"), noFile), [], "no HOME: nothing to resolve against");
});

test("Bash: other commands that write are not seen (known limit)", () => {
  assert.deepEqual(visibleEdits(bash("python gen.py && cp a.html b.html && git merge x"), noFile), []);
});

test("a payload that is not an edit gives nothing, whatever its shape", () => {
  for (const p of [null, undefined, 1, "x", {}, { tool_name: "Read", tool_input: { file_path: "/a.html" } }, { tool_name: "Edit" }, { tool_name: "Edit", tool_input: { file_path: 3 } }, { tool_name: "Bash", tool_input: {} }, { tool_name: "apply_patch", tool_input: { command: 5 } }]) {
    assert.deepEqual(visibleEdits(p, noFile), []);
  }
});

test("isVisiblePath alone reads nothing for always-visible types", () => {
  assert.equal(isVisiblePath("/w/a.html", { cwd: "/w" }), true);
  assert.equal(isVisiblePath("/w/a.ts", { cwd: "/w" }), false);
});
