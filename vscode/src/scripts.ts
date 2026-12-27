import { isMap, isScalar, isSeq, type Pair, parseAllDocuments, Scalar } from "yaml";

const STAGE_KEYS = ["if", "retry_until", "fail_if"];

/** The format of tavern/check_starlark.py: positions count characters from 1, and the end column is exclusive. */
export interface Problem {
  kind: string;
  line: number;
  column: number;
  end_line: number;
  end_column: number;
  message: string;
}

/** Where to show a problem, as offsets in the YAML file. */
export interface Location {
  start: number;
  end: number;
  message: string;
}

export interface Script {
  key: string;
  text: string;
  locate(problem: Problem): Location;
}

/** Finds the scripts in a Tavern file. `readInclude` returns the text of an included file, if it exists. */
export function findScripts(text: string, readInclude: (name: string) => string | undefined): Script[] {
  return parseAllDocuments(text)
    .flatMap((document) => (isMap(document.contents) ? document.contents.items : []))
    .flatMap((pair) => {
      const key = keyOf(pair);
      if (key === "control_flow") return [pair];
      if ((key !== "stages" && key !== "finally") || !isSeq(pair.value)) return [];
      return pair.value.items
        .flatMap((stage) => (isMap(stage) ? stage.items : []))
        .filter((item) => STAGE_KEYS.includes(keyOf(item)));
    })
    .flatMap((pair) => readScript(text, pair, readInclude) ?? []);
}

const keyOf = (pair: Pair) => (isScalar(pair.key) ? String(pair.key.value) : "");

function readScript(file: string, pair: Pair, readInclude: (name: string) => string | undefined): Script | undefined {
  const { value } = pair;
  // "source" keeps a script such as "1" or "true" as text
  if (!isScalar(value) || !value.range || !value.source) return undefined;
  const key = keyOf(pair);
  const [start, end] = value.range;

  if (value.tag === "!include") {
    const name = value.source;
    const text = readInclude(name);
    if (text === undefined) return undefined;
    return {
      key,
      text,
      locate: ({ line, column, message }) => ({ start, end, message: `${name}:${line}:${column}: ${message}` }),
    };
  }
  if (value.tag) return undefined;

  const text = value.source;
  const toFile = mapToFile(file, value, text, start);
  return {
    key,
    text,
    locate(problem) {
      const { message } = problem;
      if (!toFile) return { start, end, message };
      const last = Math.max(offsetOf(text, problem.end_line, problem.end_column), 1) - 1;
      // A mistake at the end of the script has no text of its own
      const first = Math.min(offsetOf(text, problem.line, problem.column), last);
      // The end can be on the next line of the file, after its indentation, so go from the last character
      return { start: toFile(first), end: toFile(last) + 1, message };
    },
  };
}

/** Maps an offset in the script to one in the file, or returns undefined if the two do not match up. */
function mapToFile(file: string, value: Scalar, text: string, start: number): ((offset: number) => number) | undefined {
  if (value.type === Scalar.BLOCK_LITERAL) {
    const firstLine = file.indexOf("\n", start) + 1;
    return (offset) => {
      const before = text.slice(0, offset).split("\n");
      const row = before.length - 1;
      let lineStart = firstLine;
      for (let i = 0; i < row; i++) lineStart = file.indexOf("\n", lineStart) + 1;
      const inFile = file.slice(lineStart).split(/\r?\n/, 1)[0];
      const indent = Math.max(inFile.length - text.split("\n")[row].length, 0);
      return lineStart + indent + before[row].length;
    };
  }
  const isQuoted = value.type === Scalar.QUOTE_DOUBLE || value.type === Scalar.QUOTE_SINGLE;
  const textStart = isQuoted ? start + 1 : start;
  // shortcut: marks the whole value if it is folded or has escapes, map those when someone writes long scripts that way
  return file.startsWith(text, textStart) ? (offset) => textStart + offset : undefined;
}

function offsetOf(text: string, line: number, column: number): number {
  const lines = text.split("\n");
  if (line > lines.length) return text.length;
  const lineStart = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
  // Python counts an emoji as one character, but JavaScript counts it as two
  return lineStart + [...lines[line - 1]].slice(0, column - 1).join("").length;
}
