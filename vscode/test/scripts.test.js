import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkScripts, modulePath } from "../src/python.ts";
import { findScripts } from "../src/scripts.ts";

const noIncludes = () => undefined;
const problem = (line, column, end_line, end_column) => ({ line, column, end_line, end_column, message: "m" });

/** The text of the file that is marked for a problem in its only script. */
function marked(text, ...position) {
  const [script, ...others] = findScripts(text, noIncludes);
  assert.equal(others.length, 0);
  const { start, end } = script.locate(problem(...position));
  return text.slice(start, end);
}

test("finds every script and its key", () => {
  const text = `test_name: x
stages:
  - name: a
    if: "'{name}' == \\"b\\""
    request:
      json:
        if: not a script
    retry_until: |
      x = 1
      x == 1
  - *earlier_stage
finally:
  - name: b
    fail_if: response.failed
control_flow: |-
  for i in range(3):
      log(i)
---
stages:
  - if: 1
  - if: !other x
  - if:
`;
  assert.deepEqual(
    findScripts(text, noIncludes).map(({ key, text }) => [key, text]),
    [
      ["if", `'{name}' == "b"`],
      ["retry_until", "x = 1\nx == 1\n"],
      ["fail_if", "response.failed"],
      ["control_flow", "for i in range(3):\n    log(i)"],
      ["if", "1"],
    ],
  );
});

test("marks the mistake in a script on one line", () => {
  assert.equal(marked("stages:\n  - if: a or foo", 1, 6, 1, 9), "foo");
  assert.equal(marked("stages:\n  - if: 'a or foo'  # foo", 1, 6, 1, 9), "foo");
});

test("marks the mistake in a block", () => {
  const block = "control_flow: |  # note\n  for i in range(3):\n      log(i)\n\n  x = '😀' + bar\n";
  assert.equal(marked(block, 2, 5, 2, 8), "log");
  assert.equal(marked(block, 4, 11, 4, 14), "bar");
  assert.equal(marked(block.replaceAll("\n", "\r\n"), 4, 11, 4, 14), "bar");
});

test("marks a mistake over several lines", () => {
  const block = "control_flow: |\n  foo(\n    1,\n  )\n  x\n";
  assert.equal(marked(block, 1, 1, 3, 2), "foo(\n    1,\n  )");
});

test("marks the last character for a mistake at the end", () => {
  assert.equal(marked("stages:\n  - if: 1 ==\n", 1, 5, 1, 6), "=");
  assert.equal(marked("stages:\n  - if: |\n      1 ==\n", 1, 5, 1, 6), "=");
  assert.equal(marked("stages:\n  - if: 1 ==\n", 9, 1, 9, 2), "=");
});

test("marks the whole value if it has escapes or is folded", () => {
  assert.equal(marked('stages:\n  - if: "\\"a\\" == foo"', 1, 8, 1, 11), '"\\"a\\" == foo"');
  assert.match(marked("control_flow: >\n  a\n  b\n", 1, 3, 1, 4), /^>\n {2}a\n {2}b/);
});

test("shows problems in an included script on the include", () => {
  const text = "control_flow: !include flow.star\n";
  const [script] = findScripts(text, (name) => `# ${name}`);
  assert.equal(script.text, "# flow.star");
  const { start, end, message } = script.locate(problem(2, 1, 2, 4));
  assert.equal(message, "flow.star:2:1: m");
  assert.equal(text.slice(start, end), "flow.star");
  assert.deepEqual(findScripts(text, noIncludes), []);
});

/** Writes an interpreter that runs this shell script. */
function fakePython(script) {
  const python = join(mkdtempSync(join(tmpdir(), "tavern-")), "python");
  writeFileSync(python, `#!/bin/sh\n${script}\n`);
  chmodSync(python, 0o755);
  return python;
}

test("sends the scripts to Tavern", async () => {
  const python = fakePython(`echo "$@" > "$0.args"\ncat > "$0.in"\necho '[[{"kind": "syntax-error"}]]'`);
  const scripts = findScripts("control_flow: '😀'", noIncludes);
  assert.deepEqual(await checkScripts(python, scripts), [[{ kind: "syntax-error" }]]);
  assert.equal(readFileSync(`${python}.args`, "utf8"), "-P -m tavern.check_starlark\n");
  assert.deepEqual(JSON.parse(readFileSync(`${python}.in`, "utf8")), [{ key: "control_flow", script: "😀" }]);
});

test("finds nothing if Python fails", async () => {
  const scripts = findScripts("control_flow: x", noIncludes);
  for (const python of [fakePython("exit 1"), fakePython("echo no json"), fakePython("echo '[]'"), "/missing"]) {
    assert.equal(await checkScripts(python, scripts), undefined);
  }
  assert.deepEqual(await modulePath("/missing"), []);
});
