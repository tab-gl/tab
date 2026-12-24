export class TabError extends Error {
  constructor(message, filename, line, column) {
    super(`${filename}:${line}:${column}: ${message}`);
    this.name = "TabError";
    this.filename = filename;
    this.line = line;
    this.column = column;
  }
}

export class Lexer {
  constructor(source, filename = "<input>", line = 1, column = 1) {
    this.source = source;
    this.filename = filename;
    this.offset = 0;
    this.line = line;
    this.column = column;
  }

  error(message, line = this.line, column = this.column) {
    throw new TabError(message, this.filename, line, column);
  }

  advance() {
    const char = this.source[this.offset++];
    if (char === "\n") {
      this.line += 1;
      this.column = 1;
    } else {
      this.column += 1;
    }
    return char;
  }

  readView(start) {
    while (/\s/.test(this.source[this.offset] ?? "")) this.advance();
    if (this.advance() !== "{") this.error("Expected '{' after view", start.line, start.column);
    const bodyLine = this.line;
    const bodyColumn = this.column;
    const bodyStart = this.offset;
    let depth = 1;
    let quote = null;
    let escaped = false;
    while (this.offset < this.source.length) {
      const char = this.advance();
      if (quote) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'" || char === "`") {
        quote = char;
      } else if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          return {
            type: "view",
            value: this.source.slice(bodyStart, this.offset - 1),
            line: start.line,
            column: start.column,
            bodyLine,
            bodyColumn,
          };
        }
      }
    }
    this.error("Unclosed view block", start.line, start.column);
  }

  next() {
    while (this.offset < this.source.length) {
      const char = this.source[this.offset];
      if (char === " " || char === "\t" || char === "\r") {
        this.advance();
        continue;
      }
      if (char === "\n") {
        const line = this.line;
        const column = this.column;
        this.advance();
        return { type: "newline", value: "\n", line, column };
      }
      if (char === "/" && this.source[this.offset + 1] === "/") {
        while (this.offset < this.source.length && this.advance() !== "\n") {}
        if (this.offset <= this.source.length && this.source[this.offset - 1] === "\n") {
          return { type: "newline", value: "\n", line: this.line - 1, column: 1 };
        }
        continue;
      }
      if (char === "/" && this.source[this.offset + 1] === "*") {
        const start = { line: this.line, column: this.column };
        this.advance();
        this.advance();
        while (this.offset < this.source.length) {
          if (this.source[this.offset] === "*" && this.source[this.offset + 1] === "/") {
            this.advance();
            this.advance();
            break;
          }
          this.advance();
        }
        if (this.source.slice(this.offset - 2, this.offset) !== "*/") {
          this.error("Unclosed comment", start.line, start.column);
        }
        continue;
      }
      break;
    }

    const line = this.line;
    const column = this.column;
    const char = this.source[this.offset];
    if (char === undefined) return { type: "eof", value: "", line, column };
    if (/[A-Za-z_$]/.test(char)) {
      let value = "";
      while (/[A-Za-z0-9_$]/.test(this.source[this.offset] ?? "")) value += this.advance();
      if (value === "view") return this.readView({ line, column });
      return { type: "identifier", value, line, column };
    }
    if (/[0-9]/.test(char)) {
      let value = "";
      while (/[0-9]/.test(this.source[this.offset] ?? "")) value += this.advance();
      if (this.source[this.offset] === "." && /[0-9]/.test(this.source[this.offset + 1] ?? "")) {
        value += this.advance();
        while (/[0-9]/.test(this.source[this.offset] ?? "")) value += this.advance();
      }
      return { type: "number", value, line, column };
    }
    if (char === '"' || char === "'") {
      const quote = this.advance();
      let value = "";
      while (this.offset < this.source.length && this.source[this.offset] !== quote) {
        let next = this.advance();
        if (next === "\n") this.error("Unclosed string", line, column);
        if (next === "\\") {
          if (this.offset >= this.source.length) break;
          next = this.advance();
          const escapes = { n: "\n", r: "\r", t: "\t" };
          value += escapes[next] ?? next;
        } else {
          value += next;
        }
      }
      if (this.advance() !== quote) this.error("Unclosed string", line, column);
      return { type: "string", value, line, column };
    }
    const operators = ["===", "!==", "=>", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/="];
    const operator = operators.find((item) => this.source.startsWith(item, this.offset));
    if (operator) {
      for (let index = 0; index < operator.length; index += 1) this.advance();
      return { type: "operator", value: operator, line, column };
    }
    if ("{}()[];,.+-*/%!=<>?:".includes(char)) {
      this.advance();
      return { type: "punctuation", value: char, line, column };
    }
    this.error(`Unexpected character '${char}'`, line, column);
  }
}
