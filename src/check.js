// Type-check entry point shared by the CLI and the dev server.
import { parse } from "./parser.js";
import { typeCheck } from "./types.js";
import { TabError, formatError } from "./diagnose.js";

/**
 * Run the optional type pass over a single file.
 * Returns an array of TabError (empty when everything checks out).
 */
export function runTypeCheck(source, { filename = "<input>" } = {}) {
  const program = parse(source, filename);
  return typeCheck(program, { filename });
}

/** Format a diagnostics list for the terminal, with source excerpts. */
export function formatProblems(problems, source, options = {}) {
  return problems
    .map((problem) => (problem instanceof TabError ? formatError(problem, source, options) : String(problem?.stack ?? problem)))
    .join("\n\n");
}
