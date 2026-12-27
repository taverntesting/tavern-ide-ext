import { execFile } from "node:child_process";
import type { Problem, Script } from "./scripts.ts";

/** Checks scripts with the Tavern in this interpreter. Returns undefined if it cannot check them. */
export async function checkScripts(python: string, scripts: Script[]): Promise<Problem[][] | undefined> {
  const input = JSON.stringify(scripts.map(({ key, text }) => ({ key, script: text })));
  // This fails if Tavern is missing, is too old to have this command, or does not have the "scriptable" extra
  const problems = await runPython(python, ["-m", "tavern.check_starlark"], input);
  return Array.isArray(problems) && problems.length === scripts.length ? problems : undefined;
}

/** The folders where this interpreter looks for modules. */
export async function modulePath(python: string): Promise<string[]> {
  const folders = await runPython(python, ["-c", "import json, sys; print(json.dumps(sys.path))"]);
  return Array.isArray(folders) ? folders : [];
}

/** Runs Python and parses the JSON it prints. Returns undefined if either fails. */
function runPython(python: string, args: string[], input = ""): Promise<unknown> {
  return new Promise((resolve) => {
    // -P stops Python importing modules from the working directory
    const child = execFile(python, ["-P", ...args], { timeout: 10_000 }, (error, stdout) => {
      if (error) return resolve(undefined);
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve(undefined);
      }
    });
    // Python can end before it reads its input
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
