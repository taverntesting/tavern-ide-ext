import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { findDefinition, findExternalFunctions, foldersAbove } from "../src/externalFunction.ts";

const repo = mkdtempSync(join(tmpdir(), "tavern-"));
for (const [path, text] of Object.entries({
  "helpers/__init__.py": "def in_package():\n    pass\n",
  "helpers/auth.py": "import os\n\ndef make_token():\n    pass\n\nclass Auth:\n    pass\n\nalias: str = make_token\n",
  "example/no_init/utils.py": "async def hello():\n    pass\n",
  "example/tests/conftest.py": "",
  "example/tests/local_helpers.py": "def checker():\n    pass\n\ndef check(response):\n    pass\n",
})) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

/** Resolves a function from a test in example/tests/api, as "file:line". */
function resolve(module, name) {
  const found = findDefinition(module, name, foldersAbove(join(repo, "example/tests/api/test_x.tavern.yaml"), repo));
  return found && `${found.file.slice(repo.length + 1)}:${found.line}`;
}

test("finds functions, classes and variables", () => {
  assert.equal(resolve("helpers.auth", "make_token"), "helpers/auth.py:2");
  assert.equal(resolve("helpers.auth", "Auth"), "helpers/auth.py:5");
  assert.equal(resolve("helpers.auth", "alias"), "helpers/auth.py:8");
  assert.equal(resolve("helpers", "in_package"), "helpers/__init__.py:0");
});

test("finds a module", () => {
  assert.equal(resolve("helpers.auth"), "helpers/auth.py:0");
});

test("finds a module beside conftest.py", () => {
  assert.equal(resolve("local_helpers", "check"), "example/tests/local_helpers.py:3");
});

test("finds a folder without __init__.py beside the tests", () => {
  assert.equal(resolve("no_init.utils", "hello"), "example/no_init/utils.py:0");
});

test("finds nothing for a missing name or module", () => {
  assert.equal(resolve("helpers.auth", "missing"), undefined);
  assert.equal(resolve("missing", "missing"), undefined);
});

const found = (text, isTavernFile = true) =>
  findExternalFunctions(text, isTavernFile).map(({ module, name, start }) => [module, name, text.slice(start)]);

test("reads plain, quoted and flow values", () => {
  assert.deepEqual(found("$ext:\n  function: a.b:c"), [["a.b", "c", "a.b:c"]]);
  assert.deepEqual(found('$ext:\n  function: "a.b:c"'), [["a.b", "c", 'a.b:c"']]);
  assert.deepEqual(found("save: {$ext: {function: a:b}}"), [["a", "b", "a:b}}"]]);
});

test("reads every document, whatever tags and aliases it has", () => {
  const text = "a: &x 1\n---\nb: *x\nc: !anything\n$ext:\n  function: a:b";
  assert.deepEqual(found(text), [["a", "b", "a:b"]]);
});

test("reads a bare function key only in a Tavern file", () => {
  const text = "verify_response_with:\n  - function: a:b";
  assert.deepEqual(found(text), [["a", "b", "a:b"]]);
  assert.deepEqual(found(text, false), []);
  assert.deepEqual(found("$ext:\n  function: a:b", false), [["a", "b", "a:b"]]);
});

test("ignores other values", () => {
  assert.deepEqual(found("function: not a function\nother: a:b\nfunction: [a]"), []);
});
