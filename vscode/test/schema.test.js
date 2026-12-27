// Checks the bundled schema with the server that the YAML extension uses
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TextDocument } from "vscode-languageserver-textdocument";
import { getLanguageService } from "yaml-language-server";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { contributes } = read("../package.json");

const service = getLanguageService({
  schemaRequestService: (uri) => Promise.reject(new Error(`Unexpected request for ${uri}`)),
  workspaceContext: { resolveRelativePath: (path, base) => new URL(path, base).toString() },
  // The server catches its own errors and only reports them here, so without this every file looks valid
  telemetry: {
    sendError: (_name, error) => {
      throw error;
    },
  },
});
service.configure({
  validate: true,
  completion: true,
  customTags: contributes.configurationDefaults["yaml.customTags"],
  schemas: [
    {
      uri: "file:///tavern.schema.json",
      // The YAML extension adds the slash
      fileMatch: contributes.yamlValidation[0].fileMatch.map((pattern) => `/${pattern}`),
      schema: read("../tavern.schema.json"),
    },
  ],
});

// The server caches documents by URI and version, so each one needs a new version
let version = 0;
const document = (text) => TextDocument.create("file:///repo/tests/test_x.tavern.yaml", "yaml", ++version, text);

/** The text of each problem in the file. */
async function problems(text) {
  const doc = document(text);
  return (await service.doValidation(doc, false)).map((problem) => doc.getText(problem.range));
}

const stage = (response, extra = "") => `
test_name: Get a user
stages:
  - name: Get it
${extra}    request:
      url: "{host}/users/1"
      method: GET
    response:
      ${response}
`;

test("accepts a valid HTTP test", async () => {
  assert.deepEqual(await problems(stage("status_code: 200")), []);
});

for (const response of [
  "status_code: !anyint",
  'status_code: !int "{code}"',
  "status_code: !int 200",
  "json: !include body.yaml",
  "json: !force_original_structure {a: 1}",
  'json: !force_format_include "{body}"',
  "headers: !include headers.yaml",
  "json: {a: !anything , b: !approx 1.5, c: !re_match 'a+'}",
]) {
  test(`accepts ${response}`, async () => {
    assert.deepEqual(await problems(stage(response)), []);
  });
}

for (const key of ['delay_before: !float "-0.5"', 'max_retries: !int "2"', 'only: !bool "true"']) {
  test(`accepts ${key}`, async () => {
    assert.deepEqual(await problems(stage("status_code: 200", `    ${key}\n`)), []);
  });
}

test("accepts Starlark scripts", async () => {
  assert.deepEqual(await problems(stage("status_code: 200", "    if: '{x} > 2'\n")), []);
  assert.deepEqual(await problems(stage("status_code: 200", "    if: !include check.star\n")), []);
});

test("does not report a backend without a module", async () => {
  const text = `
test_name: Send a message
paho-mqtt:
  client:
    transport: tcp
stages:
  - name: Send it
    mqtt_publish:
      topic: /ping
    mqtt_response:
      topic: /pong
`;
  assert.deepEqual(await problems(text), []);
});

test("accepts aliases to an earlier document", async () => {
  const text = `
test_name: First
paho-mqtt: &mqtt_spec
  client: {transport: tcp}
stages:
  - &login
    name: Log in
    request: &login_request
      url: "{host}/login"
---
test_name: Second
paho-mqtt: *mqtt_spec
stages:
  - *login
  - name: Again
    request: *login_request
`;
  // No setting turns off the "Unresolved alias" and "Unused anchor" hints, which have a severity of 3
  const found = await service.doValidation(document(text), false);
  assert.deepEqual(
    found.filter((problem) => problem.severity !== 3),
    [],
  );
});

test("reports only the mistake", async () => {
  for (const value of ["abc", "foo.bar", "1.2.3", "."]) {
    assert.deepEqual(await problems(stage(`status_code: ${value}`)), [value]);
  }
  assert.deepEqual(await problems(stage("status_cod: 200")), ["status_cod"]);
});

test("checks references to stages", async () => {
  const reference = (key) => `test_name: Reuse a stage\nstages:\n  - type: ref\n    ${key}: login\n`;
  assert.deepEqual(await problems(reference("id")), []);
  assert.notDeepEqual(await problems(reference("idd")), []);
});

test("completes the keys of a stage", async () => {
  const text = "test_name: x\nstages:\n  - name: y\n    re";
  const { items } = await service.doComplete(document(text), { line: 3, character: 6 }, false);
  const labels = items.map((item) => item.label);
  for (const key of ["request", "response", "retry_until"]) assert.ok(labels.includes(key), key);
});

// The server accepts "!include" without being told about it, but only completes the tags in the list
test("completes tags", async () => {
  const text = "test_name: x\nstages:\n  - name: y\n    request: !";
  const { items } = await service.doComplete(document(text), { line: 3, character: 14 }, false);
  const labels = items.map((item) => item.label);
  for (const tag of ["!include", "!anyint"]) assert.ok(labels.includes(tag), tag);
});
