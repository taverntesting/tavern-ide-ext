// Checks the grammars with the engine that VS Code uses
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const oniguruma = require("vscode-oniguruma");
const { INITIAL, Registry, parseRawGrammar } = require("vscode-textmate");

const { contributes } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const grammars = new Map([
  ["source.yaml", require.resolve("tm-grammars/grammars/yaml.json")],
  ["source.python", require.resolve("tm-grammars/grammars/python.json")],
  ...contributes.grammars.map((g) => [g.scopeName, new URL(`../${g.path}`, import.meta.url).pathname]),
]);

await oniguruma.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")));
const registry = new Registry({
  onigLib: Promise.resolve({
    createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
    createOnigString: (text) => new oniguruma.OnigString(text),
  }),
  loadGrammar: async (scope) =>
    grammars.has(scope) ? parseRawGrammar(readFileSync(grammars.get(scope), "utf8"), "x.json") : null,
  getInjections: (scope) => contributes.grammars.filter((g) => g.injectTo.includes(scope)).map((g) => g.scopeName),
});
const yaml = await registry.loadGrammar("source.yaml");

/** The scopes where `needle` first appears. The YAML grammar can split one word into several tokens. */
function scopesOf(text, needle) {
  let state = INITIAL;
  for (const line of text.split("\n")) {
    const { tokens, ruleStack } = yaml.tokenizeLine(line, state);
    const index = line.indexOf(needle);
    if (index >= 0) return tokens.find((t) => index < t.endIndex).scopes.join(" ");
    state = ruleStack;
  }
  throw new Error(`The text does not contain ${needle}`);
}

const TEST = `---
test_name: First
control_flow: |
  def main():
    return SCRIPT_A

stages:
  - name: plain_name
    if: "SCRIPT_B > 2"
    request:
      url: "{host}/users/{{escaped}}"
      method: AFTER_URL
    retry_until: |
      SCRIPT_C == 1
    response:
      AFTER_BLOCK: 1
  - if: |
      SCRIPT_D == 1
    name: AFTER_DASH_BLOCK
  - fail_if: SCRIPT_E
    name: last
---
test_name: AFTER_STAGES
stages:
- name: not_indented
  if: SCRIPT_F
`;

for (const script of ["SCRIPT_A", "SCRIPT_B", "SCRIPT_C", "SCRIPT_D", "SCRIPT_E", "SCRIPT_F"]) {
  test(`colours ${script} as Python`, () => assert.match(scopesOf(TEST, script), /meta\.embedded.*python/));
}

for (const text of ["plain_name", "AFTER_URL", "AFTER_BLOCK", "AFTER_DASH_BLOCK", "AFTER_STAGES", "not_indented"]) {
  test(`leaves ${text} as YAML`, () => assert.doesNotMatch(scopesOf(TEST, text), /python/));
}

for (const [name, text] of Object.entries({
  "a double-quoted script": `stages:\n  - if: "SCRIPT > 2"  # NOTE "x"\n`,
  "a single-quoted script": `stages:\n  - if: 'SCRIPT > 2'  # NOTE 'x'\n`,
  "a plain script": "stages:\n  - if: SCRIPT > 2  # NOTE\n",
  "a block": "stages:\n  - name: x\n    if: |  # NOTE\n      SCRIPT > 2\n",
  "a block after a dash": "stages:\n  - if: |  # NOTE\n      SCRIPT > 2\n",
  control_flow: "control_flow: |  # NOTE\n  SCRIPT()\n",
})) {
  test(`allows a comment after ${name}`, () => {
    assert.match(scopesOf(text, "SCRIPT"), /meta\.embedded.*python/);
    assert.match(scopesOf(text, "NOTE"), /comment\.line\.number-sign\.yaml/);
  });
}

test("keeps the YAML colours of keys and strings", () => {
  assert.match(scopesOf(TEST, "method"), /entity\.name\.tag/);
  assert.match(scopesOf(TEST, "/users/"), /string\.quoted\.double/);
});

test("ends the stages at the next document", () => {
  assert.doesNotMatch(scopesOf(TEST, "AFTER_STAGES"), /tavern/);
});

test("colours format variables but not escaped braces", () => {
  assert.match(scopesOf(TEST, "{host}"), /placeholder/);
  assert.doesNotMatch(scopesOf(TEST, "escaped"), /placeholder/);
});

for (const value of ["MODULE.utils:NAME", '"MODULE.utils:NAME"  # note', "MODULE:NAME"]) {
  test(`colours the function ${value}`, () => {
    for (const text of [`$ext:\n        function: ${value}`, `x:\n      - function: ${value}`]) {
      const stages = `stages:\n  - name: x\n    ${text}\n`;
      assert.match(scopesOf(stages, "function"), /entity\.name\.tag/);
      assert.match(scopesOf(stages, "MODULE"), /entity\.name\.type\.module/);
      assert.match(scopesOf(stages, "NAME"), /entity\.name\.function/);
    }
  });
}

test("colours a function in a flow mapping", () => {
  const stages = "stages:\n  - save: {$ext: {function: MODULE:NAME}}\n";
  assert.match(scopesOf(stages, "MODULE"), /entity\.name\.type\.module/);
  assert.match(scopesOf(stages, "NAME"), /entity\.name\.function/);
});

test("leaves other YAML files alone", () => {
  const workflow = `on: push
jobs:
  build:
    steps:
      - name: x
        if: |
          CONDITION == 1
        run: echo {VARIABLE}
`;
  assert.doesNotMatch(scopesOf(workflow, "CONDITION"), /python|tavern/);
  assert.doesNotMatch(scopesOf(workflow, "VARIABLE"), /placeholder|tavern/);
});
