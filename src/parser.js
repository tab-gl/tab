// Recursive-descent parser for Tab. Produces an AST that the type checker,
// the formatter and the code generator all share, so every tool agrees on
// what a program means.
import { Lexer, KEYWORDS, decodeString } from "./lexer.js";
import { TabError, didYouMean } from "./diagnose.js";
// Namespace import for the same reason as in view.js: parser and template
// parser depend on each other, and only a live binding survives the cycle.
import * as viewModule from "./view.js";

const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "??="]);

// Binding powers. Higher binds tighter.
const BINARY = {
  "??": 2,
  "||": 3,
  "&&": 4,
  "|": 5,
  "^": 6,
  "&": 7,
  "==": 8, "!=": 8, "===": 8, "!==": 8,
  "<": 9, ">": 9, "<=": 9, ">=": 9,
  "<<": 10, ">>": 10,
  "+": 11, "-": 11,
  "*": 12, "/": 12, "%": 12,
  "**": 13,
};

const LEGACY_HINTS = {
  fn: "use 'do' to declare a function, as in `do count()`",
  function: "use 'do' instead of 'function'",
  var: "use 'let' instead of 'var'",
  const: "use 'let' instead of 'const'",
  this: "Tab has no 'this'; state and props are plain names in scope",
  async: "Tab is not async; call fetchJSON(url).then(do(data) { ... })",
  await: "use fetchJSON(url).then(do(data) { ... }) instead of await",
  switch: "Tab keeps control flow small: use if / else if",
  class: "use a component: `do Card(title) { view { ... } }`",
  def: "use 'do' to declare a function",
  elif: "write 'else if'",
  then: "JavaScript-style `then` is not needed; use `if (cond) { ... }`",
};

/** Operators and punctuation (never strings, numbers or keywords). */
function isSymbol(token) {
  return token.type === "operator" || token.type === "punctuation";
}

export class Parser {
  constructor(source, filename = "<input>", line = 1, column = 1) {
    this.source = source;
    this.filename = filename;
    this.lexer = new Lexer(source, filename, line, column);
    this.current = this.lexer.next();
    this.pendingSeparator = false;
    this.depth = 0; // function nesting depth
    this.loopDepth = 0;
  }

  error(message, token = this.current, extra = {}) {
    throw new TabError(message, {
      filename: this.filename,
      line: token.line,
      column: token.column,
      length: token.length ?? 1,
      ...extra,
    });
  }

  advance() {
    const token = this.current;
    this.current = this.lexer.next();
    return token;
  }

  describe(token = this.current) {
    if (token.type === "eof") return "end of file";
    if (token.type === "newline") return "end of line";
    if (token.type === "string") return "a string";
    return `'${token.value}'`;
  }

  take(value, context = null) {
    if (!this.check(value)) {
      this.error(`Expected '${value}'${context ? ` ${context}` : ""} but found ${this.describe()}`, this.current, {
        help: value === "}" ? "check that every '{' has a matching '}'" : null,
      });
    }
    return this.advance();
  }

  /**
   * Structural check. String and number tokens never satisfy it, so a string
   * literal like "(" or "!" can never be mistaken for punctuation.
   */
  check(value) {
    const token = this.current;
    if (token.type === "string" || token.type === "number" || token.type === "newline" || token.type === "eof") return false;
    return token.value === value;
  }

  /** True when the current token is the given keyword or name. */
  checkWord(value) {
    const token = this.current;
    return (token.type === "keyword" || token.type === "identifier") && token.value === value;
  }

  separators() {
    let found = false;
    while (this.current.type === "newline" || this.current.value === ";") {
      found = true;
      this.advance();
    }
    if (found) this.pendingSeparator = true;
    return found;
  }

  identifier(what = "a name") {
    if (this.current.type !== "identifier") {
      this.error(`Expected ${what} but found ${this.describe()}`);
    }
    return this.advance().value;
  }

  // ---------------------------------------------------------------- program

  program() {
    const body = [];
    this.separators();
    while (this.current.type !== "eof") {
      body.push(this.statement("module"));
      if (this.current.type !== "eof" && this.current.value !== "}" && this.current.type !== "newline" && this.current.value !== ";" && !this.pendingSeparator) {
        this.error(`Expected a newline between statements but found ${this.describe()}`, this.current, {
          help: "put each statement on its own line",
        });
      }
      this.pendingSeparator = false;
      this.separators();
    }
    const program = { type: "Program", body, filename: this.filename, source: this.source, comments: this.lexer.comments };
    return program;
  }

  block(context = "block") {
    this.take("{");
    const body = [];
    this.separators();
    while (!this.check("}")) {
      if (this.current.type === "eof") {
        this.error("Unclosed block: expected '}' before end of file", this.current);
      }
      body.push(this.statement(context));
      if (!this.check("}") && this.current.type !== "newline" && this.current.value !== ";" && !this.pendingSeparator) {
        this.error(`Expected a newline between statements but found ${this.describe()}`);
      }
      this.pendingSeparator = false;
      this.separators();
    }
    this.take("}");
    return body;
  }

  // -------------------------------------------------------------- statements

  statement(context = "module") {
    const token = this.current;
    const value = token.value;

    if (LEGACY_HINTS[value] && (token.type === "identifier" || token.type === "keyword")) {
      this.error(`Unexpected '${value}'`, token, { help: LEGACY_HINTS[value] });
    }

    if (this.checkWord("view")) return this.viewStatement(token);
    if (this.checkWord("import")) return this.importStatement(context);
    if (this.checkWord("export")) return this.exportStatement(context);
    if (this.checkWord("let") || this.checkWord("state")) return this.variableStatement(context);
    if (this.checkWord("do")) return this.doStatement(context);
    if (this.checkWord("if")) return this.ifStatement(context);
    if (this.checkWord("while")) return this.whileStatement(context);
    if (this.checkWord("for")) return this.forStatement(context);
    if (this.checkWord("return")) return this.returnStatement(context);
    if (this.checkWord("break") || this.checkWord("continue")) {
      const statement = this.advance();
      if (this.loopDepth === 0) this.error(`'${value}' can only be used inside a loop`, statement);
      return { type: value === "break" ? "Break" : "Continue", line: statement.line, column: statement.column };
    }

    const expression = this.expression();
    return { type: "ExpressionStatement", expression, line: expression.line ?? token.line, column: expression.column ?? token.column };
  }

  viewStatement(token) {
    const captured = this.lexer.readTemplate(token);
    this.current = this.lexer.next();
    this.pendingSeparator = false;
    const template = viewModule.parseTemplate(captured, this.filename);
    return { type: "View", template, line: token.line, column: token.column };
  }

  importStatement(context) {
    if (context !== "module") this.error("Imports must be at the top level of a file");
    const token = this.advance();
    if (this.current.type === "string") {
      return { type: "Import", names: [], namespace: null, source: this.advance().value, line: token.line, column: token.column };
    }
    let namespace = null;
    const names = [];
    if (this.check("*")) {
      this.advance();
      if (this.check("as")) this.advance();
      namespace = this.identifier("a namespace name");
    } else {
      this.take("{", "to start the import list");
      while (!this.check("}")) {
        const imported = this.identifier("an imported name");
        let local = imported;
        if (this.check("as")) {
          this.advance();
          local = this.identifier("a local name");
        }
        names.push({ imported, local, line: this.current.line, column: this.current.column });
        if (!this.check(",")) break;
        this.advance();
        if (this.check("}")) break;
      }
      this.take("}");
    }
    if (!this.check("from")) {
      this.error("Expected 'from' and a path after the import list", this.current, {
        help: 'write `import { format } from "./format.tab"`',
      });
    }
    this.advance();
    if (this.current.type !== "string") this.error("Expected a file path string after 'from'");
    const source = this.advance().value;
    if (names.length === 0 && !namespace) this.error("An import list needs at least one name");
    return { type: "Import", names, namespace, source, line: token.line, column: token.column };
  }

  exportStatement(context) {
    if (context !== "module") this.error("Exports must be at the top level of a file");
    const token = this.advance();
    if (this.check("let")) return { ...this.variableStatement(context), exported: true };
    if (this.check("state")) {
      this.error("State cannot be exported", this.current, {
        help: "export a component instead: `export do Counter() { state count = 0 view { ... } }`",
      });
    }
    if (this.check("do")) {
      const declaration = this.doStatement(context, true);
      if (declaration.type !== "Function") this.error("Only named functions can be exported", token);
      return { ...declaration, exported: true, line: token.line, column: token.column };
    }
    if (this.check("{")) {
      this.advance();
      const names = [];
      while (!this.check("}")) {
        const local = this.identifier("a name to export");
        let exported = local;
        if (this.check("as")) {
          this.advance();
          exported = this.identifier("an exported name");
        }
        names.push({ local, exported });
        if (!this.check(",")) break;
        this.advance();
        if (this.check("}")) break;
      }
      this.take("}");
      if (this.check("from")) {
        this.advance();
        if (this.current.type !== "string") this.error("Expected a file path string after 'from'");
        return { type: "ReExport", names, source: this.advance().value, line: token.line, column: token.column };
      }
      return { type: "ExportList", names, line: token.line, column: token.column };
    }
    this.error("Expected 'let', 'do' or '{' after 'export'", this.current, {
      help: "exportable things are values (`export let x = 1`) and components (`export do Card() { ... }`)",
    });
  }

  variableStatement(context) {
    const token = this.advance();
    const kind = token.value;
    const name = this.identifier(`${kind === "state" ? "a state" : "a variable"} name`);
    let annotation = null;
    if (this.check(":")) {
      this.advance();
      annotation = this.typeExpression();
    }
    if (!this.check("=")) {
      this.error(`Expected '=' after '${name}'`, this.current, {
        help: `${kind === "state" ? "state" : "let"} declarations always have an initial value, as in \`${kind} ${name} = 0\``,
      });
    }
    this.advance();
    const init = this.expression();
    return {
      type: kind === "state" ? "State" : "Let",
      name,
      annotation,
      init,
      exported: false,
      line: token.line,
      column: token.column,
    };
  }

  doStatement(context, exported = false) {
    const token = this.take("do");
    if (this.current.type !== "identifier") {
      // An anonymous function used as a statement: `do(x) { ... }`.
      const fn = this.functionRest(null, token);
      const expression = { type: "FunctionExpression", ...fn, line: token.line, column: token.column };
      return { type: "ExpressionStatement", expression, line: token.line, column: token.column };
    }
    const name = this.advance().value;
    const fn = this.functionRest(name, token);
    const hasView = fn.body.some((node) => node.type === "View");
    if (hasView && context !== "module") {
      this.error(`Component '${name}' must be declared at the top level`, token, {
        help: "components are declared once per module, not inside another function",
      });
    }
    return {
      type: "Function",
      name,
      ...fn,
      isComponent: hasView,
      exported,
      line: token.line,
      column: token.column,
    };
  }

  functionRest(name, token) {
    this.take("(", "to start the parameter list");
    const params = [];
    while (!this.check(")")) {
      const paramToken = this.current;
      const paramName = this.identifier("a parameter name");
      if (params.some((param) => param.name === paramName)) {
        this.error(`Duplicate parameter '${paramName}'`, paramToken);
      }
      let annotation = null;
      if (this.check(":")) {
        this.advance();
        annotation = this.typeExpression();
      }
      let fallback = null;
      if (this.check("=")) {
        this.advance();
        fallback = this.expression();
      }
      params.push({ name: paramName, annotation, default: fallback, line: paramToken.line, column: paramToken.column });
      if (!this.check(",")) break;
      this.advance();
      if (this.check(")")) break;
    }
    this.take(")", "to close the parameter list");
    let returnType = null;
    if (this.check(":")) {
      this.advance();
      returnType = this.typeExpression();
    }
    this.depth += 1;
    const outerLoopDepth = this.loopDepth;
    this.loopDepth = 0;
    const body = this.block("function");
    this.loopDepth = outerLoopDepth;
    this.depth -= 1;
    const isComponent = body.some((node) => node.type === "View");
    return { params, returnType, body, isComponent };
  }

  ifStatement(context) {
    const token = this.take("if");
    this.take("(", "after 'if'");
    const test = this.expression();
    this.take(")", "to close the condition");
    const consequent = this.block(context);
    this.separators();
    let alternate = null;
    if (this.check("else")) {
      this.pendingSeparator = false;
      this.advance();
      if (this.check("if")) alternate = this.ifStatement(context);
      else alternate = this.block(context);
    }
    return { type: "If", test, consequent, alternate, line: token.line, column: token.column };
  }

  whileStatement(context) {
    const token = this.take("while");
    this.take("(", "after 'while'");
    const test = this.expression();
    this.take(")", "to close the condition");
    this.loopDepth += 1;
    const body = this.block(context);
    this.loopDepth -= 1;
    return { type: "While", test, body, line: token.line, column: token.column };
  }

  forStatement(context) {
    const token = this.take("for");
    this.take("(", "after 'for'");
    const first = this.identifier("a loop variable");
    let index = null;
    let name = first;
    if (this.check(",")) {
      this.advance();
      index = first;
      name = this.identifier("a loop variable");
    }
    if (this.check("of")) this.advance();
    else if (this.check("in")) this.advance();
    else this.error("Expected 'of' after the loop variable", this.current, { help: "write `for (item of items) { ... }`" });
    const iterable = this.expression();
    this.take(")", "to close the loop header");
    this.loopDepth += 1;
    const body = this.block(context);
    this.loopDepth -= 1;
    return { type: "For", name, index, iterable, body, line: token.line, column: token.column };
  }

  returnStatement(context) {
    const token = this.advance();
    if (context === "module") {
      this.error("'return' can only be used inside a function", token, { help: "wrap this line in `do name() { ... }`" });
    }
    if (this.current.type === "newline" || this.check(";") || this.check("}") || this.current.type === "eof") {
      return { type: "Return", value: null, line: token.line, column: token.column };
    }
    return { type: "Return", value: this.expression(), line: token.line, column: token.column };
  }

  // ------------------------------------------------------------------ types

  typeExpression() {
    const start = this.current;
    const parts = [this.typePrimary()];
    while (this.check("|")) {
      this.advance();
      parts.push(this.typePrimary());
    }
    return parts.length === 1 ? parts[0] : { kind: "union", parts, line: start.line, column: start.column };
  }

  /**
   * Close a `>` in type arguments. The lexer happily reads `>=` as one token,
   * so `array<number> = []` needs the `>` split off the comparison operator.
   */
  closeTypeArguments() {
    const token = this.current;
    if (token.value === ">") {
      this.advance();
      return;
    }
    if (token.value === ">=") {
      this.current = { type: "operator", value: "=", line: token.line, column: token.column + 1, offset: token.offset + 1, length: 1 };
      return;
    }
    this.error("Expected '>' to close the type arguments", token);
  }

  typePrimary() {
    const token = this.current;
    if (this.check("{")) {
      this.advance();
      const fields = [];
      while (!this.check("}")) {
        const name = this.current.type === "string" ? this.advance().value : this.identifier("a field name");
        if (!this.check(":")) this.error("Expected ':' after an object type field");
        this.advance();
        fields.push({ name, type: this.typeExpression() });
        if (!this.check(",")) break;
        this.advance();
        if (this.check("}")) break;
      }
      this.take("}");
      return { kind: "object", fields, line: token.line, column: token.column };
    }
    const name = this.identifier("a type name");
    let type = { kind: "named", name, args: [], line: token.line, column: token.column };
    if (this.check("<")) {
      this.advance();
      const args = [];
      while (!this.check(">")) {
        args.push(this.typeExpression());
        if (!this.check(",")) break;
        this.advance();
      }
      this.closeTypeArguments();
      type = { ...type, args };
    }
    while (this.check("[") && this.source.startsWith("[]", this.current.offset)) {
      // Accept `number[]` as sugar for `array<number>`.
      this.advance();
      this.advance();
      type = { kind: "named", name: "array", args: [type], line: token.line, column: token.column };
    }
    return type;
  }

  // ------------------------------------------------------------ expressions

  expression() {
    return this.assignment();
  }

  assignment() {
    const left = this.conditional();
    if (isSymbol(this.current) && ASSIGN.has(this.current.value)) {
      const operator = this.advance().value;
      if (left.type !== "Identifier" && left.type !== "Member") {
        this.error("Invalid assignment target", this.current, { help: "only a name or a property can be assigned to" });
      }
      const right = this.assignment();
      return { type: "Assign", operator, target: left, value: right, left, right, line: left.line, column: left.column };
    }
    return left;
  }

  conditional() {
    const test = this.binary(1);
    if (!this.check("?")) return test;
    this.advance();
    const consequent = this.assignment();
    this.take(":", "in the conditional expression");
    const alternate = this.assignment();
    return { type: "Conditional", test, consequent, alternate, line: test.line, column: test.column };
  }

  binary(minimum) {
    let left = this.unary();
    for (;;) {
      const operator = isSymbol(this.current) ? this.current.value : null;
      const precedence = operator ? BINARY[operator] : undefined;
      if (precedence === undefined || precedence < minimum) return left;
      this.advance();
      const right = this.binary(precedence + (operator === "**" ? 0 : 1));
      left = { type: "Binary", operator, left, right, line: left.line, column: left.column };
    }
  }

  unary() {
    const token = this.current;
    const symbolic = isSymbol(token);
    if (symbolic && (token.value === "!" || token.value === "-" || token.value === "+")) {
      this.advance();
      return { type: "Unary", operator: token.value, value: this.unary(), line: token.line, column: token.column };
    }
    if (symbolic && (token.value === "++" || token.value === "--")) {
      this.advance();
      const target = this.unary();
      if (target.type !== "Identifier" && target.type !== "Member") this.error(`'${token.value}' needs a name or property`, token);
      return { type: "Update", operator: token.value, prefix: true, target, line: token.line, column: token.column };
    }
    const value = this.suffix();
    if ((this.check("++") || this.check("--")) && (value.type === "Identifier" || value.type === "Member")) {
      const operator = this.advance().value;
      return { type: "Update", operator, prefix: false, target: value, line: token.line, column: token.column };
    }
    return value;
  }

  suffix() {
    let value = this.primary();
    for (;;) {
      if (this.check("(")) {
        const token = this.advance();
        const args = [];
        this.separators();
        while (!this.check(")")) {
          args.push(this.assignment());
          this.separators();
          if (!this.check(",")) break;
          this.advance();
          this.separators();
        }
        this.take(")", "to close the call");
        value = { type: "Call", callee: value, args, line: value.line ?? token.line, column: value.column ?? token.column };
        continue;
      }
      if (this.check(".") || this.check("?.")) {
        const optional = this.current.value === "?.";
        this.advance();
        const property = this.current.type === "string" ? this.advance().value : this.identifier("a property name");
        value = { type: "Member", object: value, property, computed: false, optional, line: value.line, column: value.column };
        continue;
      }
      if (this.check("[")) {
        this.advance();
        const property = this.expression();
        this.take("]");
        value = { type: "Member", object: value, property, computed: true, optional: false, line: value.line, column: value.column };
        continue;
      }
      return value;
    }
  }

  primary() {
    const token = this.current;
    switch (token.type) {
      case "number":
        this.advance();
        return { type: "Number", value: Number(token.value), raw: token.value, line: token.line, column: token.column, length: token.length };
      case "string":
        this.advance();
        return this.stringNode(token);
      case "keyword":
        if (token.value === "true" || token.value === "false") {
          this.advance();
          return { type: "Literal", value: token.value === "true", line: token.line, column: token.column, length: token.length };
        }
        if (token.value === "null") {
          this.advance();
          return { type: "Literal", value: null, line: token.line, column: token.column, length: token.length };
        }
        if (token.value === "do") {
          this.advance();
          let name = null;
          if (this.current.type === "identifier" && !this.check("(")) name = this.advance().value;
          const fn = this.functionRest(name, token);
          return { type: "FunctionExpression", name, ...fn, line: token.line, column: token.column };
        }
        if (token.value === "view") {
          this.error("'view' must be a statement inside a component or file", token, {
            help: "a view cannot be used as a value",
          });
        }
        break;
      case "identifier":
        this.advance();
        return { type: "Identifier", name: token.value, line: token.line, column: token.column, length: token.length };
      default:
        break;
    }

    if (token.value === "(") {
      this.advance();
      this.separators();
      const value = this.expression();
      this.separators();
      this.take(")", "to close the group");
      return value;
    }
    if (token.value === "[") {
      this.advance();
      const items = [];
      this.separators();
      while (!this.check("]")) {
        if (this.check("...")) {
          const spread = this.advance();
          items.push({ type: "Spread", value: this.assignment(), line: spread.line, column: spread.column });
        } else {
          items.push(this.assignment());
        }
        this.separators();
        if (!this.check(",")) break;
        this.advance();
        this.separators();
      }
      this.take("]");
      return { type: "Array", items, line: token.line, column: token.column };
    }
    if (token.value === "{") {
      this.advance();
      const properties = [];
      this.separators();
      while (!this.check("}")) {
        if (this.check("...")) {
          const spread = this.advance();
          properties.push({ type: "spread", value: this.assignment(), line: spread.line, column: spread.column });
        } else {
          const keyToken = this.current;
          if (keyToken.type !== "identifier" && keyToken.type !== "string" && keyToken.type !== "number") {
            this.error("Expected a property name", keyToken, { help: "write `{ name: value }`" });
          }
          const key = this.advance().value;
          if (this.check(":")) {
            this.advance();
            properties.push({ key, quoted: keyToken.type === "string", value: this.assignment(), line: keyToken.line, column: keyToken.column });
          } else {
            properties.push({ key, shorthand: true, value: { type: "Identifier", name: key, line: keyToken.line, column: keyToken.column }, line: keyToken.line, column: keyToken.column });
          }
        }
        this.separators();
        if (!this.check(",")) break;
        this.advance();
        this.separators();
      }
      this.take("}");
      return { type: "Object", properties, line: token.line, column: token.column };
    }

    if (token.type === "operator" || token.type === "punctuation") {
      const keywordish = LEGACY_HINTS[token.value];
      this.error(`Unexpected ${this.describe()}`, token, { help: keywordish ?? "expected a value here" });
    }
    this.error(`Unexpected ${this.describe()}`, token, { help: "expected a value here" });
  }

  stringNode(token) {
    const parts = [];
    const raw = token.raw ?? token.value;
    let textStart = 0;
    let index = 0;
    while (index < raw.length) {
      const char = raw[index];
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char !== "{") {
        index += 1;
        continue;
      }
      let depth = 1;
      let scan = index + 1;
      while (scan < raw.length && depth > 0) {
        const inner = raw[scan];
        if (inner === "\\") {
          scan += 2;
          continue;
        }
        if (inner === "{") depth += 1;
        else if (inner === "}") depth -= 1;
        scan += 1;
      }
      if (depth !== 0) {
        throw new TabError("Unclosed interpolation in string", {
          filename: this.filename,
          line: token.line,
          column: token.column + index,
          help: "add the missing '}'",
        });
      }
      if (index > textStart) parts.push({ type: "text", value: decodeString(raw.slice(textStart, index)) });
      const inner = raw.slice(index + 1, scan - 1);
      const innerColumn = token.column + 1 + index + 1;
      parts.push({ type: "expr", value: Parser.expression(inner, this.filename, token.line, innerColumn), source: inner });
      index = scan;
      textStart = scan;
    }
    if (textStart < raw.length) parts.push({ type: "text", value: decodeString(raw.slice(textStart)) });
    return { type: "String", parts, value: raw, line: token.line, column: token.column, length: token.length };
  }

  /**
   * Parse a standalone expression from a substring, keeping the original file
   * position so diagnostics point at the right characters. Used by templates
   * and by string interpolation.
   */
  static expression(source, filename = "<input>", line = 1, column = 1) {
    const parser = new Parser(source, filename, line, column);
    parser.separators();
    if (parser.current.type === "eof") {
      throw new TabError("Expected an expression", { filename, line, column, help: "add a value inside the braces" });
    }
    const node = parser.expression();
    parser.separators();
    if (parser.current.type !== "eof") {
      throw new TabError(`Unexpected ${parser.describe()} after the expression`, {
        filename,
        line: parser.current.line,
        column: parser.current.column,
        length: parser.current.length,
      });
    }
    return node;
  }
}

export function parse(source, filename, line, column) {
  return new Parser(source, filename, line, column).program();
}

export { KEYWORDS, didYouMean };
