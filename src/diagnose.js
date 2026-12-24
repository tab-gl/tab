// Tab diagnostics: one error type for the whole compiler, plus the pretty
// printer that turns a position into a caret-underlined source excerpt.
//
// Everything that can go wrong (lexing, parsing, type checking, linking a
// module graph, running a test) raises TabError so the CLI can print one
// consistent shape:
//
//   error: Unknown name 'cuont'
//     --> src/main.tab:4:9
//      |
//    4 |   <p>{cuont}</p>
//      |       ^^^^^
//      |
//      = help: did you mean 'count'?

// `typeof process` keeps this module usable in the browser bundle, where there
// is no Node process object.
const COLOR = typeof process === "undefined" ? null : process.env.NO_COLOR ? false : process.env.FORCE_COLOR ? true : null;

export class TabError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "TabError";
    this.kind = details.kind ?? "error";
    this.filename = details.filename ?? "<input>";
    this.line = details.line ?? 1;
    this.column = details.column ?? 1;
    this.length = Math.max(1, details.length ?? 1);
    this.help = details.help ?? null;
    this.notes = details.notes ?? [];
    this.cause = details.cause ?? null;
  }

  get location() {
    return `${this.filename}:${this.line}:${this.column}`;
  }

  // The one-line form used by tests and by `catch (e) console.log(e.message)`.
  toString() {
    return `${this.location}: ${this.kind}: ${this.message}`;
  }
}

export function isTabError(value) {
  return value instanceof TabError;
}

// ---------------------------------------------------------------- suggestions

export function levenshtein(a, b) {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let row = 1; row < rows; row += 1) {
    const current = [row];
    for (let col = 1; col < cols; col += 1) {
      const cost = a[row - 1] === b[col - 1] ? 0 : 1;
      current[col] = Math.min(previous[col] + 1, current[col - 1] + 1, previous[col - 1] + cost);
    }
    previous = current;
  }
  return previous[cols - 1];
}

/**
 * Pick the closest candidate for `word`, or null when nothing is close enough.
 * Distance is compared against a budget that grows with the word length so
 * short names need an exact-ish match and long names tolerate two typos.
 */
export function closest(word, candidates) {
  const target = String(word).toLowerCase();
  let best = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    if (!candidate || candidate === word) continue;
    const name = String(candidate);
    if (name.toLowerCase() === target) continue;
    const distance = levenshtein(target, name.toLowerCase());
    // Short names need a very close match; longer names get more slack.
    const budget = target.length <= 3 ? 1 : target.length <= 6 ? 2 : 3;
    if (distance > budget) continue;
    if (distance < bestScore) {
      bestScore = distance;
      best = name;
    }
  }
  return best;
}

export function didYouMean(word, candidates) {
  const match = closest(word, candidates);
  return match ? `did you mean '${match}'?` : null;
}

export function withSuggestion(message, word, candidates) {
  const hint = didYouMean(word, candidates);
  return hint ? `${message} (${hint})` : message;
}

// ------------------------------------------------------------------- excerpts

export function sourceLines(source) {
  return String(source).replaceAll("\r\n", "\n").split("\n");
}

/**
 * Multi-line caret excerpt for a position. `length` may be omitted for a
 * single-character caret.
 */
export function excerpt(source, line, column, length = 1) {
  const lines = sourceLines(source);
  if (line < 1 || line > lines.length) return "";
  const width = String(line).length;
  const gutter = " ".repeat(width);
  const text = lines[line - 1].replaceAll("\t", "  ");
  const caretStart = Math.max(0, column - 1);
  const caretWidth = Math.max(1, Math.min(length, Math.max(1, text.length - caretStart)));
  return [
    `${gutter} |`,
    `${line} | ${text}`,
    `${gutter} | ${" ".repeat(caretStart)}${"^".repeat(caretWidth)}`,
  ].join("\n");
}

// ------------------------------------------------------------------ rendering

function paint(enabled, code, text) {
  if (!enabled) return text;
  return `\u001b[${code}m${text}\u001b[0m`;
}

/**
 * Render a TabError as the full human-readable block. `color` defaults to
 * "only when attached to a terminal" so piped output stays clean.
 */
export function formatError(error, source = null, options = {}) {
  const color = options.color ?? Boolean(COLOR ?? (typeof process === "undefined" ? false : process.stdout?.isTTY));
  const kind = error.kind ?? "error";
  const head = paint(color, kind === "warning" ? "33;1" : "31;1", kind);
  const lines = [`${head}: ${error.message}`];
  lines.push(`  ${paint(color, "36", "-->")} ${error.filename}:${error.line}:${error.column}`);
  const body = source ?? options.source ?? null;
  if (body != null) {
    const frame = excerpt(body, error.line, error.column, error.length);
    if (frame) {
      lines.push(...frame.split("\n").map((row) => `  ${paint(color, "2", row)}`));
      lines.push(`  ${paint(color, "2", "|")}`);
    }
  }
  if (error.help) lines.push(`  = ${paint(color, "32;1", "help")}: ${error.help}`);
  for (const note of error.notes ?? []) lines.push(`  = ${paint(color, "33;1", "note")}: ${note}`);
  return lines.join("\n");
}

/** Render any thrown value, using the excerpt when the source is known. */
export function report(value, source = null, options = {}) {
  if (isTabError(value)) return formatError(value, source, options);
  return `${paint(Boolean(COLOR ?? (typeof process === "undefined" ? false : process.stdout?.isTTY)), "31;1", "error")}: ${value?.stack ?? value}`;
}
