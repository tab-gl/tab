import { Lexer } from "./lexer.js";

const PRECEDENCE = {
  "=": 1, "+=": 1, "-=": 1, "*=": 1, "/=": 1,
  "||": 2, "&&": 3,
  "==": 4, "!=": 4, "===": 4, "!==": 4,
  "<": 5, ">": 5, "<=": 5, ">=": 5,
  "+": 6, "-": 6,
  "*": 7, "/": 7, "%": 7,
};

export class Parser {
  constructor(source, filename = "<input>", line = 1, column = 1) {
    this.lexer = new Lexer(source, filename, line, column);
    this.filename = filename;
    this.current = this.lexer.next();
    this.separatorPending = false;
  }

  error(message, token = this.current) {
    this.lexer.error(message, token.line, token.column);
  }

  take(value) {
    if (this.current.value !== value) this.error(`Expected '${value}'`);
    const token = this.current;
    this.advance();
    return token;
  }

  advance() {
    const token = this.current;
    this.current = this.lexer.next();
    return token;
  }

  separators() {
    let found = false;
    while (this.current.type === "newline" || this.current.value === ";") {
      found = true;
      this.advance();
    }
    return found;
  }

  program() {
    const body = [];
    this.separators();
    while (this.current.type !== "eof") {
      body.push(this.statement());
      if (this.current.type !== "eof" && this.current.value !== "}" && this.current.type !== "newline" && this.current.value !== ";" && !this.separatorPending) {
        this.error("Expected a newline or ';' between statements");
      }
      this.separatorPending = false;
      this.separators();
    }
    return { type: "Program", body };
  }

  statement() {
    if (this.current.type === "view") {
      return { type: "View", token: this.advance() };
    }
    let exported = false;
    if (this.current.value === "export") {
      this.advance();
      if (this.current.value === "{") {
        this.advance();
        const names = [];
        while (this.current.value !== "}") {
          const local = this.takeIdentifier();
          let exportedName = local;
          if (this.current.value === "as") {
            this.advance();
            exportedName = this.takeIdentifier();
          }
          names.push({ local, exported: exportedName });
          if (this.current.value !== ",") break;
          this.advance();
        }
        this.take("}");
        if (this.current.value === "from") {
          this.advance();
          if (this.current.type !== "string") this.error("Expected import path");
          const source = this.advance().value;
          return { type: "ReExport", names, source };
        }
        return { type: "ExportList", names };
      }
      exported = true;
    }
    if (this.current.value === "import") {
      if (exported) this.error("Cannot export an import");
      this.advance();
      this.take("{");
      const names = [];
      while (this.current.value !== "}") {
        const imported = this.takeIdentifier();
        let local = imported;
        if (this.current.value === "as") {
          this.advance();
          local = this.takeIdentifier();
        }
        names.push({ imported, local });
        if (this.current.value !== ",") break;
        this.advance();
      }
      this.take("}");
      if (this.current.value !== "from") this.error("Expected 'from' after imports");
      this.advance();
      if (this.current.type !== "string") this.error("Expected import path");
      return { type: "Import", names, source: this.advance().value };
    }
    if (this.current.value === "let" || this.current.value === "state") {
      const kind = this.advance().value;
      const name = this.takeIdentifier();
      this.take("=");
      const init = this.expression();
      return { type: kind === "state" ? "State" : "Let", name, init, exported };
    }
    if (this.current.value === "fn") {
      this.advance();
      const name = this.takeIdentifier();
      const fn = this.functionTail(name);
      return { ...fn, type: "Function", exported };
    }
    if (this.current.value === "if") {
      this.advance();
      this.take("(");
      const test = this.expression();
      this.take(")");
      const consequent = this.block();
      const separated = this.separators();
      let alternate = null;
      if (this.current.value === "else") {
        this.separatorPending = false;
        this.advance();
        if (this.current.value === "if") alternate = this.statement();
        else alternate = this.block();
      } else if (separated) {
        this.separatorPending = true;
      }
      return { type: "If", test, consequent, alternate };
    }
    if (this.current.value === "while") {
      this.advance();
      this.take("(");
      const test = this.expression();
      this.take(")");
      return { type: "While", test, body: this.block() };
    }
    if (this.current.value === "return") {
      this.advance();
      if (this.current.type === "newline" || this.current.value === ";" || this.current.value === "}" || this.current.type === "eof") {
        return { type: "Return", value: null };
      }
      return { type: "Return", value: this.expression() };
    }
    const expression = this.expression();
    return { type: "ExpressionStatement", expression };
  }

  block() {
    this.take("{");
    const body = [];
    this.separators();
    while (this.current.value !== "}") {
      if (this.current.type === "eof") this.error("Unclosed block");
      body.push(this.statement());
      if (this.current.value !== "}" && this.current.type !== "newline" && this.current.value !== ";" && !this.separatorPending) {
        this.error("Expected a newline or ';' between statements");
      }
      this.separatorPending = false;
      this.separators();
    }
    this.take("}");
    return body;
  }

  takeIdentifier() {
    if (this.current.type !== "identifier") this.error("Expected a name");
    return this.advance().value;
  }

  functionTail(name = null) {
    this.take("(");
    const params = [];
    while (this.current.value !== ")") {
      params.push(this.takeIdentifier());
      if (this.current.value !== ",") break;
      this.advance();
    }
    this.take(")");
    return { name, params, body: this.block() };
  }

  expression(minimum = 1) {
    let left = this.prefix();
    while (true) {
      if (this.current.value === "(") {
        this.advance();
        const args = [];
        while (this.current.value !== ")") {
          args.push(this.expression());
          if (this.current.value !== ",") break;
          this.advance();
        }
        this.take(")");
        left = { type: "Call", callee: left, args };
        continue;
      }
      if (this.current.value === ".") {
        this.advance();
        left = { type: "Member", object: left, property: this.takeIdentifier(), computed: false };
        continue;
      }
      if (this.current.value === "[") {
        this.advance();
        const property = this.expression();
        this.take("]");
        left = { type: "Member", object: left, property, computed: true };
        continue;
      }
      const precedence = PRECEDENCE[this.current.value];
      if (precedence === undefined || precedence < minimum) break;
      const operator = this.advance().value;
      const right = this.expression(precedence + (precedence === 1 ? 0 : 1));
      left = { type: precedence === 1 ? "Assign" : "Binary", operator, left, right };
    }
    return left;
  }

  prefix() {
    const token = this.current;
    if (token.value === "!" || token.value === "-" || token.value === "+") {
      this.advance();
      return { type: "Unary", operator: token.value, value: this.expression(8) };
    }
    if (token.value === "fn") {
      this.advance();
      let name = null;
      if (this.current.type === "identifier") name = this.advance().value;
      return { type: "FunctionExpression", ...this.functionTail(name) };
    }
    if (token.value === "(") {
      this.advance();
      const value = this.expression();
      this.take(")");
      return value;
    }
    if (token.value === "[") {
      this.advance();
      const items = [];
      while (this.current.value !== "]") {
        items.push(this.expression());
        if (this.current.value !== ",") break;
        this.advance();
      }
      this.take("]");
      return { type: "Array", items };
    }
    if (token.value === "{") {
      this.advance();
      const properties = [];
      while (this.current.value !== "}") {
        const keyToken = this.current;
        if (keyToken.type !== "identifier" && keyToken.type !== "string") this.error("Expected an object key");
        const key = this.advance().value;
        this.take(":");
        properties.push({ key, quoted: keyToken.type === "string", value: this.expression() });
        if (this.current.value !== ",") break;
        this.advance();
      }
      this.take("}");
      return { type: "Object", properties };
    }
    if (token.type === "number") {
      this.advance();
      return { type: "Number", value: token.value };
    }
    if (token.type === "string") {
      this.advance();
      return { type: "String", value: token.value, token };
    }
    if (token.type === "identifier") {
      this.advance();
      if (token.value === "true" || token.value === "false" || token.value === "null") {
        return { type: "Literal", value: token.value };
      }
      return { type: "Identifier", name: token.value };
    }
    this.error("Expected an expression");
  }

  static expression(source, filename, line = 1, column = 1) {
    const parser = new Parser(source, filename, line, column);
    const result = parser.expression();
    if (parser.current.type !== "eof") parser.error("Unexpected text in expression");
    return result;
  }
}
