import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { PythonExtension } from "@vscode/python-extension";
import * as vscode from "vscode";
import { findDefinition, findExternalFunctions, foldersAbove } from "./externalFunction.ts";
import { checkScripts, modulePath } from "./python.ts";
import { findScripts } from "./scripts.ts";

const CHECK_DELAY_MS = 500;

const isTavernFile = ({ uri }: vscode.TextDocument) => uri.scheme === "file" && /\.tavern\.ya?ml$/.test(uri.path);

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const diagnostics = vscode.languages.createDiagnosticCollection("tavern");
  const timers = new Map<string, NodeJS.Timeout>();

  const cancel = (document: vscode.TextDocument) => clearTimeout(timers.get(document.uri.toString()));
  const check = (document: vscode.TextDocument) => {
    if (!isTavernFile(document)) return;
    cancel(document);
    timers.set(
      document.uri.toString(),
      setTimeout(() => checkStarlark(document, diagnostics), CHECK_DELAY_MS),
    );
  };
  const checkAll = () => vscode.workspace.textDocuments.forEach(check);

  context.subscriptions.push(
    diagnostics,
    // Files that a test includes can have any name
    vscode.languages.registerDefinitionProvider({ scheme: "file", language: "yaml" }, { provideDefinition }),
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument(({ document }) => check(document)),
    vscode.workspace.onDidSaveTextDocument(({ uri }) => {
      if (uri.path.endsWith(".star")) checkAll();
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      cancel(document);
      timers.delete(document.uri.toString());
      diagnostics.delete(document.uri);
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(checkAll),
    { dispose: () => timers.forEach(clearTimeout) },
  );
  checkAll();

  const environments = (await pythonApi())?.environments;
  if (environments) context.subscriptions.push(environments.onDidChangeActiveEnvironmentPath(checkAll));
}

async function pythonApi(): Promise<PythonExtension | undefined> {
  return vscode.extensions.getExtension<PythonExtension>("ms-python.python")?.activate();
}

/** The interpreter selected for this file. Returns undefined in a workspace that is not trusted. */
async function findPython(uri: vscode.Uri): Promise<string | undefined> {
  if (!vscode.workspace.isTrusted) return undefined;
  const environments = (await pythonApi())?.environments;
  const environment = await environments?.resolveEnvironment(environments.getActiveEnvironmentPath(uri));
  return environment?.executable.uri?.fsPath;
}

async function provideDefinition(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<vscode.LocationLink[] | undefined> {
  const offset = document.offsetAt(position);
  const external = findExternalFunctions(document.getText(), isTavernFile(document)).find(
    ({ module, name, start }) => start <= offset && offset <= start + module.length + 1 + name.length,
  );
  if (!external) return undefined;

  const { module, name, start } = external;
  const nameStart = start + module.length + 1;
  const isName = offset >= nameStart;
  const file = document.uri.fsPath;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? dirname(file);
  const python = await findPython(document.uri);
  const definition = findDefinition(module, isName ? name : undefined, [
    ...foldersAbove(file, folder),
    ...(python ? await modulePath(python) : []),
  ]);
  if (!definition) return undefined;

  const origin = isName ? [nameStart, nameStart + name.length] : [start, start + module.length];
  return [
    {
      originSelectionRange: new vscode.Range(document.positionAt(origin[0]), document.positionAt(origin[1])),
      targetUri: vscode.Uri.file(definition.file),
      targetRange: new vscode.Range(definition.line, 0, definition.line, 0),
    },
  ];
}

async function checkStarlark(document: vscode.TextDocument, diagnostics: vscode.DiagnosticCollection): Promise<void> {
  const { version } = document;
  // shortcut: only looks beside the test, read TAVERN_INCLUDE when someone keeps scripts elsewhere
  const scripts = findScripts(document.getText(), (name) => {
    try {
      return readFileSync(resolve(dirname(document.uri.fsPath), name), "utf8");
    } catch {
      return undefined;
    }
  });
  const python = scripts.length > 0 ? await findPython(document.uri) : undefined;
  const results = python ? await checkScripts(python, scripts) : undefined;
  // A newer version of the file has its own check
  if (document.isClosed || document.version !== version) return;

  diagnostics.set(
    document.uri,
    (results ?? []).flatMap((problems, i) =>
      problems.map((problem) => {
        const { start, end, message } = scripts[i].locate(problem);
        const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
        const diagnostic = new vscode.Diagnostic(range, message, severity(problem.kind));
        diagnostic.source = "Tavern";
        return diagnostic;
      }),
    ),
  );
}

function severity(kind: string): vscode.DiagnosticSeverity {
  if (kind === "syntax-error") return vscode.DiagnosticSeverity.Error;
  if (kind === "undefined-name") return vscode.DiagnosticSeverity.Information;
  return vscode.DiagnosticSeverity.Warning;
}
