// Runs the bundled extension with a stand-in for the parts of VS Code that it uses
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { TextDocument } from "vscode-languageserver-textdocument";

const repo = mkdtempSync(join(tmpdir(), "tavern-"));
const write = (path, text) => {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), text);
  return join(repo, path);
};
write("mqtt/tavern_mqtt_example/testing_utils.py", "import os\n\ndef return_hello(_):\n    pass\n");
write("site-packages/installed.py", "def f():\n    pass\n");
// Prints sys.path for "-c", and otherwise one problem
const python = write(
  "python",
  `#!/bin/sh
cat > /dev/null
[ "$2" = -c ] && echo '["${repo}/site-packages"]' && exit
echo '[[{"kind": "undefined-name", "line": 1, "column": 1, "end_line": 1, "end_column": 4, "message": "no foo"}]]'
`,
);
chmodSync(python, 0o755);

const events = {};
const event = (name) => (listener) => {
  events[name] = listener;
  return { dispose() {} };
};
let provider;
const shown = Promise.withResolvers();
const vscode = {
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
  Diagnostic: function (range, message, severity) {
    Object.assign(this, { range, message, severity });
  },
  Range: function (...positions) {
    this.positions = positions;
  },
  Uri: { file: (path) => ({ fsPath: path }) },
  extensions: {
    getExtension: () => ({
      activate: async () => ({
        environments: {
          getActiveEnvironmentPath: () => "selected",
          onDidChangeActiveEnvironmentPath: event("environment"),
          resolveEnvironment: async (path) => ({ executable: { uri: path === "selected" && { fsPath: python } } }),
        },
      }),
    }),
  },
  languages: {
    createDiagnosticCollection: () => ({ set: (_uri, found) => shown.resolve(found), delete() {}, dispose() {} }),
    registerDefinitionProvider: (_selector, registered) => {
      provider = registered;
      return { dispose() {} };
    },
  },
  workspace: {
    isTrusted: true,
    textDocuments: [],
    getWorkspaceFolder: () => ({ uri: { fsPath: repo } }),
    ...Object.fromEntries(
      [
        "onDidOpenTextDocument",
        "onDidChangeTextDocument",
        "onDidSaveTextDocument",
        "onDidCloseTextDocument",
        "onDidGrantWorkspaceTrust",
      ].map((name) => [name, event(name)]),
    ),
  },
};
const load = Module._load;
Module._load = (name, ...rest) => (name === "vscode" ? vscode : load(name, ...rest));

const context = { subscriptions: [] };
await createRequire(import.meta.url)("../dist/extension.cjs").activate(context);
after(() => {
  for (const subscription of context.subscriptions) subscription.dispose();
});

function open(text) {
  const path = join(repo, "mqtt/tests/test_mqtt.tavern.yaml");
  const document = TextDocument.create(path, "yaml", 1, text);
  return Object.defineProperty(document, "uri", {
    value: { scheme: "file", path, fsPath: path, toString: () => path },
  });
}

/** Goes to the definition of the text at `needle`, as [file, line, the text that is underlined]. */
async function goTo(text, needle) {
  const document = open(text);
  const links = await provider.provideDefinition(document, document.positionAt(text.indexOf(needle)));
  return links?.map(({ originSelectionRange, targetUri, targetRange }) => {
    const [start, end] = originSelectionRange.positions;
    return [targetUri.fsPath.slice(repo.length + 1), targetRange.positions[0], document.getText({ start, end })];
  });
}

const SAVE = "stages:\n  - save:\n      $ext:\n        function: ";

test("goes to a function and its module", async () => {
  const text = `${SAVE}tavern_mqtt_example.testing_utils:return_hello\n`;
  const file = "mqtt/tavern_mqtt_example/testing_utils.py";
  assert.deepEqual(await goTo(text, "hello"), [[file, 2, "return_hello"]]);
  assert.deepEqual(await goTo(text, "utils"), [[file, 0, "tavern_mqtt_example.testing_utils"]]);
  assert.equal(await goTo(text, "save"), undefined);
});

test("runs Python to find installed modules, but only in a trusted workspace", async () => {
  assert.deepEqual(await goTo(`${SAVE}installed:f`, "installed"), [["site-packages/installed.py", 0, "installed"]]);
  vscode.workspace.isTrusted = false;
  assert.equal(await goTo(`${SAVE}installed:f`, "installed"), undefined);
  vscode.workspace.isTrusted = true;
});

test("shows Starlark problems", async () => {
  const document = open("stages:\n  - if: foo == 1\n");
  events.onDidOpenTextDocument(document);
  const [{ range, message, severity }] = await shown.promise;
  assert.equal(document.getText({ start: range.positions[0], end: range.positions[1] }), "foo");
  assert.equal(message, "no foo");
  assert.equal(severity, vscode.DiagnosticSeverity.Information);
});
