// Hand-written lexer. Produces a flat token stream; `view` blocks are handed
// to the template parser as raw source (with a start position) because markup
// has different rules from code.
import { TabError } from "./diagnose.js";

export const KEYWORDS = new Set([
  "let", "state", "do", "view", "if", "else", "while", "for", "of", "in", "key",
  "return", "break", "continue", "import", "export", "from", "as",
  "true", "false", "null",
]);

// Longest first so `===` wins over `==`.
const OPERATORS = [
  "...", "===", "!==", "??=", "**=",
  "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "=>",
];

const PUNCTUATION = "{}()[];,.+-*/%!=<>?:&|^~@#";

const ESCAPES = { n: "\n", r: "\r", t: "\t", "0": "\0", "\\": "\\", '"': '"', "'": "'", "{": "{", "}": "}", "$": "$" };

export class Lexer {
  constructor(source, filename = "<input>", line = 1, column = 1) {
    this.source = source;
    this.filename = filename;
    this.offset = 0;
    this.line = line;
    this.column = column;
    this.tokens = [];
    this.comments = [];
  }

  recordComment(text, kind, line, column) {
    this.comments.push({ text, kind, line, column });
  }

  error(message, details = {}) {
    return new TabError(message, { filename: this.filename, ...details });
  }

  get current() {
    return this.source[this.offset];
  }

  peek(distance = 1) {
    return this.source[this.offset + distance];
  }

  advance() {
    const char = this.source[this.offset];
    this.offset += 1;
    if (char === "\n") {
      this.line += 1;
      this.column = 1;
    } else {
      this.column += 1;
    }
    return char;
  }

  // Scans a whole template body after the `view` keyword, returning raw text
  // plus the exact position where the body starts.
  readTemplate(keywordToken) {
    while (this.current === " " || this.current === "\t" || this.current === "\r" || this.current === "\n") this.advance();
    if (this.current !== "{") {
      throw this.error("Expected '{' after 'view'", {
        line: this.line,
        column: this.column,
        help: "write `view { <h1>Hello</h1> }`",
      });
    }
    this.advance();
    const bodyLine = this.line;
    const bodyColumn = this.column;
    const bodyOffset = this.offset;
    let depth = 1;
    let inTag = false;
    let quote = null;
    let escaped = false;
    while (this.offset < this.source.length) {
      const char = this.current;
      if (quote) {
        const next = this.advance();
        if (escaped) escaped = false;
        else if (next === "\\") escaped = true;
        else if (next === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'" || char === "`") {
        // A quote after a word is an apostrophe in the text ("It's", "don't"),
        // and a quote with no partner on its line is punctuation too — as in
        // `<text>said "{name}"</text>`, where the closing quote follows a `}`.
        if (this.startsString(inTag) && this.hasClosingQuote(char)) {
          quote = char;
          this.advance();
          continue;
        }
        this.advance();
        continue;
      }
      if (char === "<" && /[A-Za-z/!]/.test(this.peek() ?? "")) {
        inTag = true;
        this.advance();
        continue;
      }
      if (char === ">" && inTag) {
        inTag = false;
        this.advance();
        continue;
      }
      if (char === "/" && this.peek() === "*") {
        this.advance();
        this.advance();
        while (this.offset < this.source.length && !(this.current === "*" && this.peek() === "/")) this.advance();
        this.advance();
        this.advance();
        continue;
      }
      if (char === "/" && this.peek() === "/" && this.atLineStart()) {
        while (this.offset < this.source.length && this.current !== "\n") this.advance();
        continue;
      }
      if (char === "{") depth += 1;
      if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          const raw = this.source.slice(bodyOffset, this.offset);
          this.advance();
          return { raw, line: keywordToken.line, column: keywordToken.column, bodyLine, bodyColumn, bodyOffset };
        }
      }
      this.advance();
    }
    throw this.error("Unclosed view block", {
      line: keywordToken.line,
      column: keywordToken.column,
      help: "add a matching '}' to close the view",
    });
  }

  /**
   * True when a quote at the cursor opens a string rather than acting as an
   * apostrophe in some text. Inside a tag every quote is an attribute value;
   * elsewhere a quote glued to a word (`It's`) is punctuation.
   */
  /** True when the quote at the cursor is closed before the line ends. */
  hasClosingQuote(quote) {
    let index = this.offset + 1;
    while (index < this.source.length) {
      const char = this.source[index];
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === quote) return true;
      if (char === "\n" && quote !== "`") return false;
      index += 1;
    }
    return false;
  }

  startsString(inTag) {
    if (inTag) return true;
    let index = this.offset - 1;
    while (index >= 0 && (this.source[index] === " " || this.source[index] === "\t" || this.source[index] === "\n" || this.source[index] === "\r")) index -= 1;
    const previous = this.source[index];
    if (previous === undefined) return true;
    if (!/[A-Za-z0-9_$)\]]/.test(previous)) return true;
    const word = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(this.source.slice(Math.max(0, index - 12), index + 1))?.[1] ?? "";
    return ["return", "case", "typeof", "in", "of", "void", "new", "throw", "yield", "await", "else", "do"].includes(word);
  }

  /** True when only whitespace precedes the cursor on this line. */
  atLineStart() {
    const lineStart = this.source.lastIndexOf("\n", this.offset - 1) + 1;
    return /^[ \t]*$/.test(this.source.slice(lineStart, this.offset));
  }

  skipTrivia(emitNewline) {
    while (this.offset < this.source.length) {
      const char = this.current;
      if (char === " " || char === "\t" || char === "\r") {
        this.advance();
        continue;
      }
      if (char === "\n") {
        const line = this.line;
        const column = this.column;
        this.advance();
        if (emitNewline) return { type: "newline", value: "\n", line, column, offset: this.offset - 1, length: 1 };
        continue;
      }
      if (char === "/" && this.peek() === "/") {
        const start = { line: this.line, column: this.column };
        let text = "";
        while (this.offset < this.source.length && this.current !== "\n") text += this.advance();
        this.recordComment(text, "line", start.line, start.column);
        continue;
      }
      if (char === "/" && this.peek() === "*") {
        const start = { line: this.line, column: this.column, offset: this.offset };
        this.advance();
        this.advance();
        let text = "";
        let sawNewline = false;
        while (this.offset < this.source.length && !(this.current === "*" && this.peek() === "/")) {
          if (this.current === "\n") sawNewline = true;
          text += this.advance();
        }
        this.recordComment(text, "block", start.line, start.column);
        if (this.offset >= this.source.length) {
          throw this.error("Unclosed block comment", { line: start.line, column: start.column, help: "add '*/' to close the comment" });
        }
        this.advance();
        this.advance();
        if (sawNewline && emitNewline) return { type: "newline", value: "\n", line: start.line, column: start.column, offset: start.offset, length: 2 };
        continue;
      }
      break;
    }
    return null;
  }

  next() {
    const newline = this.skipTrivia(true);
    if (newline) return newline;

    const line = this.line;
    const column = this.column;
    const offset = this.offset;
    const char = this.current;
    if (char === undefined) return { type: "eof", value: "", line, column, offset, length: 0 };

    if (/[A-Za-z_$]/.test(char)) {
      let value = "";
      while (this.offset < this.source.length && /[A-Za-z0-9_$]/.test(this.current)) value += this.advance();
      const type = KEYWORDS.has(value) ? "keyword" : "identifier";
      return { type, value, line, column, offset, length: value.length };
    }

    if (/[0-9]/.test(char)) {
      let value = "";
      while (/[0-9]/.test(this.current ?? "")) value += this.advance();
      if (this.current === "." && /[0-9]/.test(this.peek() ?? "")) {
        value += this.advance();
        while (/[0-9]/.test(this.current ?? "")) value += this.advance();
      }
      if (this.current === "e" || this.current === "E") {
        const rest = this.source.slice(this.offset, this.offset + 2);
        if (/e[+-]?[0-9]/i.test(rest)) {
          value += this.advance();
          if (this.current === "+" || this.current === "-") value += this.advance();
          while (/[0-9]/.test(this.current ?? "")) value += this.advance();
        }
      }
      if (/[A-Za-z_]/.test(this.current ?? "")) {
        throw this.error(`Invalid number '${value}${this.current}'`, { line, column, length: value.length + 1 });
      }
      return { type: "number", value, line, column, offset, length: value.length };
    }

    if (char === '"' || char === "'") {
      const quote = this.advance();
      let raw = "";
      while (this.offset < this.source.length && this.current !== quote) {
        if (this.current === "\n") {
          throw this.error("Unclosed string", { line, column, help: `add a closing ${quote} on the same line` });
        }
        if (this.current === "\\") {
          this.advance();
          const escaped = this.advance();
          raw += `\\${escaped}`;
          continue;
        }
        raw += this.advance();
      }
      if (this.current !== quote) throw this.error("Unclosed string", { line, column });
      this.advance();
      return { type: "string", value: raw, raw, quote, line, column, offset, length: this.offset - offset };
    }

    const operator = OPERATORS.find((item) => this.source.startsWith(item, this.offset));
    if (operator) {
      for (let index = 0; index < operator.length; index += 1) this.advance();
      return { type: "operator", value: operator, line, column, offset, length: operator.length };
    }

    if (PUNCTUATION.includes(char)) {
      this.advance();
      return { type: "punctuation", value: char, line, column, offset, length: 1 };
    }

    if (char === "`") {
      throw this.error("Tab has no backtick strings", {
        line,
        column,
        help: 'use double quotes: "Hello {name}"',
      });
    }
    throw this.error(`Unexpected character '${char}'`, { line, column });
  }

  tokenize() {
    const tokens = [];
    for (;;) {
      const token = this.next();
      tokens.push(token);
      if (token.type === "eof") return tokens;
    }
  }
}

/** Turn the raw text of a string literal into decoded chunks (no interpolation). */
export function decodeString(raw) {
  let result = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = raw[index + 1];
    index += 1;
    if (next === undefined) break;
    if (next === "u") {
      const hex = raw.slice(index + 1, index + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        result += String.fromCharCode(parseInt(hex, 16));
        index += 4;
        continue;
      }
    }
    result += ESCAPES[next] ?? next;
  }
  return result;
}
