import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isPair, isScalar, parseAllDocuments, visit } from "yaml";

const EXTERNAL_FUNCTION = /^([A-Za-z_][\w.]*):([A-Za-z_]\w*)$/;

/** A `package.module:function` value, and where it starts in the file. */
export interface ExternalFunction {
  module: string;
  name: string;
  start: number;
}

export function findExternalFunctions(text: string, isTavernFile: boolean): ExternalFunction[] {
  const found: ExternalFunction[] = [];
  for (const document of parseAllDocuments(text)) {
    visit(document, {
      Pair(_key, { key, value }, path) {
        if (!isScalar(key) || key.value !== "function" || !isScalar(value) || !value.range) return;
        // Only Tavern uses $ext, so included files with any name work. A bare "function" needs a Tavern file.
        const parent = path.at(-2);
        const isExt = isPair(parent) && isScalar(parent.key) && parent.key.value === "$ext";
        if (!isExt && !isTavernFile) return;

        const match = EXTERNAL_FUNCTION.exec(String(value.value));
        const start = match ? text.indexOf(match[0], value.range[0]) : -1;
        if (match && start >= 0 && start < value.range[1]) found.push({ module: match[1], name: match[2], start });
      },
    });
  }
  return found;
}

/** The folder of `file` and each folder above it, up to `top`. These include the ones pytest adds for conftest.py. */
export function foldersAbove(file: string, top: string): string[] {
  const folders = [dirname(file)];
  while (folders[folders.length - 1] !== top) {
    const parent = dirname(folders[folders.length - 1]);
    if (parent === folders[folders.length - 1]) break;
    folders.push(parent);
  }
  return folders;
}

/** Finds a module, or the line of a function in it, in the first of `roots` that has it. Lines count from 0. */
export function findDefinition(
  module: string,
  name: string | undefined,
  roots: string[],
): { file: string; line: number } | undefined {
  for (const root of roots) {
    const path = join(root, ...module.split("."));
    for (const file of [join(path, "__init__.py"), `${path}.py`]) {
      if (!existsSync(file)) continue;
      const line = name === undefined ? 0 : findName(readFileSync(file, "utf8"), name);
      if (line >= 0) return { file, line };
    }
  }
  return undefined;
}

// shortcut: only finds names that the module itself defines, ask a Python language server when someone re-exports them
function findName(source: string, name: string): number {
  const definition = new RegExp(`^(?:(?:async\\s+)?def|class)\\s+${name}\\b|^${name}\\s*(?::[^=]+)?=(?!=)`);
  return source.split("\n").findIndex((line) => definition.test(line));
}
