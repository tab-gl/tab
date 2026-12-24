// JavaScript emitter. Turns a Tab AST into readable JS (ES modules for the dev
// server and tests, module-wrapped functions for `tab build` bundles) and
// records a source map along the way.
import { parse } from "./parser.js";
import { TabError, withSuggestion } from "./diagnose.js";
import { isUITag } from "../runtime/ui.js";

// Names the runtime provides. Codegen rewrites them to `$tab.<name>` so user
// code never has to import a helper.
export const RUNTIME_NAMES = new Set([
  "push", "pop", "filter", "map", "join", "fetchJSON", "store", "raw",
  "onMount", "onCleanup", "escapeHTML", "navigate",
  "test", "assert", "assertEqual",
]);

const RESERVED_JS = new Set([
  "do", "let", "var", "const", "function", "return", "if", "else", "for", "while",
  "new", "delete", "typeof", "instanceof", "void", "yield", "await", "class",
  "extends", "super", "try", "catch", "finally", "throw", "switch", "case",
  "default", "break", "continue", "debugger", "with", "in", "of", "this",
]);

class Writer {
  constructor() {
    this.out = "";
    this.line = 1;
    this.column = 0;
    this.indent = 0;
    this.atLineStart = true;
    this.mappings = [];
  }

  mark(node) {
    if (!node || !node.line) return;
    this.mappings.push({
      generatedLine: this.line,
      generatedColumn: this.column,
      line: node.line,
      column: node.column ?? 1,
      length: node.length ?? 1,
    });
  }

  write(text) {
    if (this.atLineStart && text !== "\n") {
      const prefix = "  ".repeat(this.indent);
      this.out += prefix;
      this.column += prefix.length;
      this.atLineStart = false;
    }
    this.out += text;
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline >= 0) {
      this.line += text.split("\n").length - 1;
      this.column = text.length - lastNewline - 1;
      this.atLineStart = this.column === 0;
    } else {
      this.column += text.length;
    }
    return this;
  }

  nl() {
    if (this.atLineStart) return this;
    this.out += "\n";
    this.line += 1;
    this.column = 0;
    this.atLineStart = true;
    return this;
  }

  lineStart(node) {
    this.mark(node);
    return this;
  }
}

class Scope {
  constructor(parent = null, label = "") {
    this.parent = parent;
    this.label = label;
    this.bindings = new Map();
  }

  declare(name, binding, node, error) {
    if (this.bindings.has(name)) {
      const previous = this.bindings.get(name);
      error(`'${name}' is already declared in this scope${previous.line ? ` (line ${previous.line})` : ""}`, node);
    }
    this.bindings.set(name, { name, ...binding, line: node?.line });
    return this.bindings.get(name);
  }

  lookup(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding) return binding;
    }
    return null;
  }

  child(label) {
    return new Scope(this, label);
  }

  names() {
    const found = new Set();
    for (let scope = this; scope; scope = scope.parent) {
      for (const name of scope.bindings.keys()) found.add(name);
    }
    return [...found];
  }
}

class Compiler {
  constructor(source, options = {}) {
    this.source = source;
    this.filename = options.filename ?? "<input>";
    this.moduleId = options.moduleId ?? this.filename;
    this.format = options.format ?? "esm";
    this.runtimePath = options.runtimePath ?? "./runtime.js";
    this.mountSelector = options.mount ?? "#app";
    // `ssr` emits `$tab.hydrate(...)`: on the server that renders HTML, in the
    // browser it adopts the HTML the server sent.
    this.renderMode = options.ssr ? "hydrate" : "mount";
    this.writer = new Writer();
    this.moduleScope = new Scope(null, "module");
    this.scope = this.moduleScope;
    this.imports = [];
    this.exportEntries = [];
    this.cellCount = 0;
    this.tempCount = 0;
    this.rootView = null;
    this.component = null; // { name, params }
    this.functionDepth = 0;
    this.usedRuntime = new Set();
  }

  error(message, node, extra = {}) {
    throw new TabError(message, {
      filename: this.filename,
      line: node?.line ?? 1,
      column: node?.column ?? 1,
      length: node?.length ?? 1,
      ...extra,
    });
  }

  runtime(name) {
    this.usedRuntime.add(name);
    return `$tab.${name}`;
  }

  // ------------------------------------------------------------------ program

  run() {
    const program = parse(this.source, this.filename);
    this.program = program;
    this.hoist(program.body);

    const w = this.writer;
    if (this.format === "esm") {
      w.write(`import * as $tab from ${JSON.stringify(this.runtimePath)};`).nl();
    }
    w.nl();
    this.emitImports();
    this.emitBody(program.body);
    this.emitRootView();
    this.emitExports();
    w.nl();
    return this.finish(program);
  }

  hoist(body) {
    for (const node of body) {
      if (node.type === "Let") this.moduleScope.declare(node.name, { kind: "let" }, node, (message, at) => this.error(message, at));
      else if (node.type === "State") {
        // The cell name is reserved while hoisting so components declared
        // earlier in the file can already reference later state.
        this.moduleScope.declare(node.name, { kind: "state", cell: `$s${this.cellCount++}` }, node, (message, at) => this.error(message, at));
      }
      else if (node.type === "Function") {
        this.moduleScope.declare(node.name, { kind: node.isComponent ? "component" : "function" }, node, (message, at) => this.error(message, at));
      }
    }
  }

  emitImports() {
    const w = this.writer;
    for (const node of this.program.body) {
      if (node.type !== "Import") continue;
      this.checkImportPath(node);
      const target = JSON.stringify(node.source.replace(/\.tab$/, ".js"));
      if (this.format === "esm") {
        if (node.namespace) {
          w.lineStart(node).write(`import * as ${node.namespace} from ${target};`).nl();
          this.moduleScope.declare(node.namespace, { kind: "import" }, node, (message, at) => this.error(message, at));
        } else if (node.names.length === 0) {
          w.lineStart(node).write(`import ${target};`).nl();
        } else {
          const names = node.names.map(({ imported, local }) => (imported === local ? imported : `${imported} as ${local}`)).join(", ");
          w.lineStart(node).write(`import { ${names} } from ${target};`).nl();
          for (const { imported, local } of node.names) this.moduleScope.declare(local, { kind: "import", imported }, node, (message, at) => this.error(message, at));
        }
      } else {
        if (node.namespace) {
          w.lineStart(node).write(`const ${node.namespace} = $require(${target});`).nl();
          this.moduleScope.declare(node.namespace, { kind: "import" }, node, (message, at) => this.error(message, at));
        } else if (node.names.length === 0) {
          w.lineStart(node).write(`$require(${target});`).nl();
        } else {
          // Bundles keep imports as member access on the module object so that
          // exported values stay live instead of being snapshotted.
          const namespace = `$dep${this.tempCount++}`;
          w.lineStart(node).write(`const ${namespace} = $require(${target});`).nl();
          for (const { imported, local } of node.names) {
            this.moduleScope.declare(local, { kind: "import", imported, namespace }, node, (message, at) => this.error(message, at));
          }
        }
      }
      this.imports.push(node.source);
    }
    if (this.imports.length) w.nl();
  }

  checkImportPath(node) {
    if (!node.source.startsWith(".") && !node.source.startsWith("/")) {
      this.error(`Import path '${node.source}' must start with './' or '../'`, node, {
        help: "Tab projects are folders of .tab files; import neighbours by relative path",
      });
    }
  }

  emitBody(body) {
    for (const node of body) {
      if (node.type === "Import") continue;
      if (node.type === "View") {
        if (this.rootView) this.error("A file can only have one top-level view", node, { help: "combine the markup into a single view { ... }" });
        this.rootView = node;
        continue;
      }
      this.statement(node);
    }
  }

  emitRootView() {
    if (!this.rootView) return;
    const w = this.writer;
    w.nl();
    w.lineStart(this.rootView).write(`${this.runtime(this.renderMode)}(${JSON.stringify(this.mountSelector)}, function () {`).nl();
    w.indent += 1;
    const children = this.template(this.rootView.template.children, this.moduleScope);
    w.write(`return ${children};`).nl();
    w.indent -= 1;
    w.write("});").nl();
  }

  emitExports() {
    const entries = this.exportEntries;
    if (!entries.length) return;
    const w = this.writer;
    w.nl();
    if (this.format === "esm") {
      const names = entries.map(({ local, exported }) => (local === exported ? local : `${local} as ${exported}`)).join(", ");
      w.write(`export { ${names} };`).nl();
    } else {
      for (const { local, exported } of entries) {
        w.write(`Object.defineProperty($exports, ${JSON.stringify(exported)}, { get: function () { return ${local}; }, enumerable: true });`).nl();
      }
    }
  }

  // --------------------------------------------------------------- statements

  statement(node) {
    const w = this.writer;
    switch (node.type) {
      case "Let": {
        const binding = this.scope.lookup(node.name) ?? this.moduleScope.bindings.get(node.name);
        w.lineStart(node).write(`let ${node.name} = ${this.expression(node.init)};`).nl();
        if (node.exported) this.exportEntries.push({ local: node.name, exported: node.name });
        if (binding && binding.declaredIn === undefined) binding.declaredIn = this.scope;
        return;
      }
      case "State":
        return this.stateStatement(node);
      case "Function":
        return this.functionStatement(node);
      case "If":
        return this.ifStatement(node);
      case "While":
        w.lineStart(node).write(`while (${this.expression(node.test)}) {`).nl();
        this.block(node.body);
        w.write("}").nl();
        return;
      case "For":
        return this.forStatement(node);
      case "Return":
        w.lineStart(node).write(node.value ? `return ${this.expression(node.value)};` : "return;").nl();
        return;
      case "Break":
        w.lineStart(node).write("break;").nl();
        return;
      case "Continue":
        w.lineStart(node).write("continue;").nl();
        return;
      case "ExpressionStatement": {
        const value = this.expression(node.expression);
        w.lineStart(node).write(value.startsWith("$tab.") || /;$/.test(value) ? `${value};` : `${value};`).nl();
        return;
      }
      case "View":
        this.error("A view must be the last thing in a component or at the top level of a file", node);
        return;
      case "ExportList":
        for (const { local, exported } of node.names) {
          if (!this.moduleScope.lookup(local)) this.error(`Cannot export unknown name '${local}'`, node);
          this.exportEntries.push({ local, exported });
        }
        return;
      case "ReExport": {
        const target = JSON.stringify(node.source.replace(/\.tab$/, ".js"));
        const temp = `$re${this.tempCount++}`;
        const w2 = this.writer;
        if (this.format === "esm") w2.lineStart(node).write(`export { ${node.names.map(({ local, exported }) => (local === exported ? local : `${local} as ${exported}`)).join(", ")} } from ${target};`).nl();
        else {
          w2.lineStart(node).write(`const ${temp} = $require(${target});`).nl();
          for (const { local, exported } of node.names) w2.write(`Object.defineProperty($exports, ${JSON.stringify(exported)}, { get: function () { return ${temp}.${local}; }, enumerable: true });`).nl();
        }
        this.imports.push(node.source);
        return;
      }
      case "Import":
        this.error("Imports must be at the top of the file", node);
        return;
      default:
        this.error(`Cannot compile statement '${node.type}'`, node);
    }
  }

  block(body, scope = this.scope) {
    const previous = this.scope;
    this.scope = scope;
    this.writer.indent += 1;
    this.writer.nl();
    for (const node of body) this.statement(node);
    this.writer.indent -= 1;
    this.writer.nl();
    this.scope = previous;
  }

  stateStatement(node) {
    const w = this.writer;
    if (this.functionDepth > 0 && !this.component) {
      this.error(`State '${node.name}' must be declared at the top level or directly inside a component`, node, {
        help: "move it to the top level of the file, or make this function a component with a view { ... }",
      });
    }
    const hoisted = this.scope === this.moduleScope ? this.moduleScope.bindings.get(node.name) : null;
    const cell = hoisted?.cell ?? `$s${this.cellCount++}`;
    const devKey = this.component ? `${this.component.name}.${node.name}` : `${this.moduleId}#${node.name}`;
    w.lineStart(node).write(`const ${cell} = ${this.runtime("state")}(${this.expression(node.init)}, ${JSON.stringify(devKey)});`).nl();
    this.scope.bindings.set(node.name, { name: node.name, kind: "state", cell });
    return cell;
  }

  functionStatement(node) {
    if (node.isComponent) return this.componentStatement(node);
    const w = this.writer;
    const scope = this.scope.child(`function ${node.name}`);
    const params = node.params.map((param) => {
      scope.declare(param.name, { kind: "param" }, param, (message, at) => this.error(message, at));
      return param.default ? `${param.name} = ${this.expression(param.default)}` : param.name;
    });
    w.lineStart(node).write(`function ${node.name}(${params.join(", ")}) {`).nl();
    const previousDepth = this.functionDepth;
    this.functionDepth += 1;
    this.block(node.body, scope);
    this.functionDepth = previousDepth;
    w.write("}").nl();
    if (node.exported) this.exportEntries.push({ local: node.name, exported: node.name });
  }

  componentStatement(node) {
    const w = this.writer;
    const views = node.body.filter((child) => child.type === "View");
    if (views.length > 1) this.error(`Component '${node.name}' has ${views.length} views`, views[1], { help: "a component has exactly one view { ... }" });
    const scope = this.scope.child(`component ${node.name}`);
    for (const param of node.params) {
      scope.declare(param.name, { kind: "prop", fallback: param.default ? this.expressionInContext(param.default, scope) : null }, param, (message, at) => this.error(message, at));
    }
    const previousComponent = this.component;
    this.component = { name: node.name, node };
    w.lineStart(node).write(`const ${node.name} = ${this.runtime("component")}(${JSON.stringify(node.name)}, function (props, children) {`).nl();
    w.indent += 1;
    const previousDepth = this.functionDepth;
    this.functionDepth += 1;
    const previousScope = this.scope;
    this.scope = scope;
    for (const child of node.body) {
      if (child.type === "View") continue;
      this.statement(child);
    }
    this.scope = previousScope;
    this.functionDepth = previousDepth;
    const view = views[0] ?? null;
    if (view) {
      w.lineStart(view).write("return function () {").nl();
      w.indent += 1;
      const markup = this.template(view.template.children, scope);
      w.write(`return ${markup};`).nl();
      w.indent -= 1;
      w.write("};").nl();
    } else {
      w.write("return function () { return []; };").nl();
    }
    w.indent -= 1;
    w.write("});").nl();
    this.component = previousComponent;
    if (node.exported) this.exportEntries.push({ local: node.name, exported: node.name });
  }

  ifStatement(node) {
    const w = this.writer;
    w.lineStart(node).write(`if (${this.expression(node.test)}) {`).nl();
    this.block(node.consequent, this.scope.child("if"));
    if (node.alternate) {
      if (Array.isArray(node.alternate)) {
        w.write("} else {").nl();
        this.block(node.alternate, this.scope.child("else"));
        w.write("}").nl();
      } else {
        // else-if chains keep their own block, so we write the header inline.
        w.write("} else ");
        const inner = new Writer();
        const saved = this.writer;
        this.writer = inner;
        inner.indent = 0;
        this.ifStatement(node.alternate);
        this.writer = saved;
        w.write(inner.out.trimStart());
        if (!inner.out.endsWith("\n")) w.nl();
      }
    } else {
      w.write("}").nl();
    }
  }

  forStatement(node) {
    const w = this.writer;
    const scope = this.scope.child("for");
    const list = this.tempCount++;
    w.lineStart(node).write(`{`).nl();
    w.indent += 1;
    w.write(`const $list${list} = ${this.runtime("iterate")}(${this.expression(node.iterable)});`).nl();
    w.write(`for (let $i${list} = 0; $i${list} < $list${list}.length; $i${list} += 1) {`).nl();
    w.indent += 1;
    scope.bindings.set(node.name, { name: node.name, kind: "let" });
    w.write(`const ${node.name} = $list${list}[$i${list}];`).nl();
    if (node.index) {
      scope.bindings.set(node.index, { name: node.index, kind: "let" });
      w.write(`const ${node.index} = $i${list};`).nl();
    }
    const previous = this.scope;
    this.scope = scope;
    for (const child of node.body) this.statement(child);
    this.scope = previous;
    w.indent -= 1;
    w.write("}").nl();
    w.indent -= 1;
    w.write("}").nl();
  }

  // -------------------------------------------------------------- expressions

  expressionInContext(node, scope) {
    const previous = this.scope;
    this.scope = scope;
    try {
      return this.expression(node);
    } finally {
      this.scope = previous;
    }
  }

  expression(node) {
    switch (node.type) {
      case "Number":
        return String(node.value);
      case "Literal":
        return node.value === null ? "null" : String(node.value);
      case "String":
        return this.stringExpression(node);
      case "Identifier":
        return this.identifier(node);
      case "Array":
        return `[${node.items.map((item) => (item.type === "Spread" ? `...${this.expression(item.value)}` : this.expression(item))).join(", ")}]`;
      case "Object":
        return `{ ${node.properties
          .map((property) => {
            if (property.type === "spread") return `...${this.expression(property.value)}`;
            const key = property.quoted || !/^[A-Za-z_$][\w$]*$/.test(property.key) ? JSON.stringify(property.key) : property.key;
            return `${key}: ${this.expression(property.value)}`;
          })
          .join(", ")} }`;
      case "Unary":
        return `(${node.operator}${this.expression(node.value)})`;
      case "Binary":
        return `(${this.expression(node.left)} ${node.operator} ${this.expression(node.right)})`;
      case "Conditional":
        return `(${this.expression(node.test)} ? ${this.expression(node.consequent)} : ${this.expression(node.alternate)})`;
      case "Assign":
        return this.assignExpression(node);
      case "Update":
        return this.updateExpression(node);
      case "Member": {
        const object = this.expression(node.object);
        if (node.computed) return `${object}${node.optional ? "?." : ""}[${this.expression(node.property)}]`;
        return `${object}${node.optional ? "?." : "."}${node.property}`;
      }
      case "Call": {
        const callee = this.expression(node.callee);
        const args = node.args.map((arg) => this.expression(arg)).join(", ");
        return `${callee}(${args})`;
      }
      case "FunctionExpression":
        return this.functionExpression(node);
      default:
        return this.error(`Cannot compile expression '${node.type}'`, node);
    }
  }

  functionExpression(node) {
    const scope = this.scope.child("function");
    const params = node.params.map((param) => {
      scope.declare(param.name, { kind: "param" }, param, (message, at) => this.error(message, at));
      return param.default ? `${param.name} = ${this.expressionInContext(param.default, scope)}` : param.name;
    });
    const saved = this.writer;
    const inner = new Writer();
    this.writer = inner;
    const previous = this.scope;
    const previousDepth = this.functionDepth;
    const previousComponent = this.component;
    this.scope = scope;
    this.functionDepth += 1;
    this.component = null;
    inner.indent = 0;
    inner.nl();
    for (const child of node.body) this.statement(child);
    inner.indent = 0;
    this.component = previousComponent;
    this.functionDepth = previousDepth;
    this.scope = previous;
    this.writer = saved;
    const body = inner.out.replace(/^\n/, "").replace(/\n$/, "");
    const name = node.name ? ` ${node.name}` : "";
    if (!body.includes("\n")) return `function${name}(${params.join(", ")}) { ${body} }`;
    return `function${name}(${params.join(", ")}) {\n${indentText(body, this.writer.indent + 1)}\n${"  ".repeat(this.writer.indent)}}`;
  }

  stringExpression(node) {
    if (!node.parts.length) return '""';
    if (node.parts.every((part) => part.type === "text")) return JSON.stringify(node.parts.map((part) => part.value).join(""));
    const pieces = node.parts.map((part) => (part.type === "text" ? JSON.stringify(part.value) : `(${this.expression(part.value)})`));
    if (node.parts[0].type !== "text") pieces.unshift('""');
    return `(${pieces.join(" + ")})`;
  }

  identifier(node) {
    const binding = this.scope.lookup(node.name);
    if (binding) {
      if (binding.kind === "state") return `${binding.cell}.get()`;
      if (binding.kind === "import" && binding.namespace) return `${binding.namespace}.${binding.imported}`;
      if (binding.kind === "prop") {
        return binding.fallback != null
          ? `${this.runtime("prop")}(props, ${JSON.stringify(node.name)}, ${binding.fallback})`
          : `props.${node.name}`;
      }
      return node.name;
    }
    if (RUNTIME_NAMES.has(node.name)) return this.runtime(node.name);
    return node.name;
  }

  assignExpression(node) {
    const { operator, target, value } = node;
    const rhs = this.expression(value);
    if (target.type === "Identifier") {
      const binding = this.scope.lookup(target.name);
      if (binding?.kind === "state") {
        if (operator === "=") return `${binding.cell}.set(${rhs})`;
        if (operator === "??=") return `${binding.cell}.set(${binding.cell}.get() ?? ${rhs})`;
        return `${binding.cell}.set(${binding.cell}.get() ${operator[0]} ${rhs})`;
      }
      if (binding?.kind === "prop") {
        this.error(`'${target.name}' is a component prop and props are read-only`, target, {
          help: `pass the change up to the parent instead, or keep a local copy: state mine = ${target.name}`,
        });
      }
      if (binding?.kind === "component" || binding?.kind === "function") {
        this.error(`Cannot assign to '${target.name}' because it is a ${binding.kind}`, target);
      }
      return `(${target.name} ${operator} ${rhs})`;
    }
    if (target.type === "Member") {
      return `(${this.expression(target)} ${operator} ${rhs})`;
    }
    return this.error("Invalid assignment target", target);
  }

  updateExpression(node) {
    const { operator, target } = node;
    const delta = operator === "++" ? "+ 1" : "- 1";
    if (target.type === "Identifier") {
      const binding = this.scope.lookup(target.name);
      if (binding?.kind === "state") {
        return `${binding.cell}.set(${binding.cell}.get() ${delta})`;
      }
      if (binding?.kind === "prop") this.error(`'${target.name}' is a component prop and props are read-only`, target);
      return node.prefix ? `(++${target.name})` : `(${target.name}++)`;
    }
    if (target.type === "Member") {
      const object = this.expression(target);
      return node.prefix ? `(++${object})` : `(${object}++)`;
    }
    return this.error("Invalid update target", target);
  }

  // ------------------------------------------------------------------ markup

  template(nodes, scope) {
    if (!nodes.length) return "[]";
    const previous = this.scope;
    this.scope = scope;
    try {
      // Items are either literal text or emitted JavaScript. Text is merged
      // across adjacent nodes so `Hello {name}!` becomes one string.
      const items = [];
      for (const node of nodes) {
        if (node.type === "Comment") continue;
        if (node.type === "Text") {
          if (!node.value) continue;
          const last = items.at(-1);
          if (last && "text" in last) last.text += node.value;
          else items.push({ text: node.value });
          continue;
        }
        items.push({ code: this.templateNode(node) });
      }
      if (!items.length) return "[]";
      return `[${items.map((item) => ("text" in item ? JSON.stringify(item.text) : item.code)).join(", ")}]`;
    } finally {
      this.scope = previous;
    }
  }

  templateNode(node) {
    switch (node.type) {
      case "Element":
        return this.element(node);
      case "Expr": {
        const value = this.expression(node.node);
        return value;
      }
      case "If": {
        const consequent = this.template(node.consequent, this.scope);
        const alternate = node.alternate ? this.template(node.alternate, this.scope) : "[]";
        return `(${this.expression(node.test)} ? ${consequent} : ${alternate})`;
      }
      case "For":
        return this.forTemplate(node);
      case "Text":
        return JSON.stringify(node.value);
      default:
        return this.error(`Cannot render '${node.type}'`, node);
    }
  }

  forTemplate(node) {
    const scope = this.scope.child("for");
    scope.bindings.set(node.name, { name: node.name, kind: "let" });
    const indexName = node.index ?? null;
    if (indexName) scope.bindings.set(indexName, { name: indexName, kind: "let" });
    const previous = this.scope;
    this.scope = scope;
    let children;
    let keyFn = "null";
    try {
      children = this.template(node.children, scope);
      if (node.key) keyFn = `function (${[node.name, indexName].filter(Boolean).join(", ")}) { return ${this.expression(node.key)}; }`;
    } finally {
      this.scope = previous;
    }
    const params = [node.name, indexName].filter(Boolean).join(", ");
    return `${this.runtime("list")}(${this.expression(node.iterable)}, function (${params}) { return ${children}; }, ${keyFn})`;
  }

  element(node) {
    const props = [];
    let key = null;
    for (const attribute of node.attributes) {
      if (attribute.name === "key") {
        if (attribute.value.kind === "expr") key = this.expression(attribute.value.node);
        else if (attribute.value.kind === "static") key = JSON.stringify(attribute.value.value);
        continue;
      }
      props.push(`${JSON.stringify(attribute.name)}: ${this.attributeValue(attribute)}`);
    }
    if (node.events.length) {
      const handlers = node.events.map((event) => `${JSON.stringify(event.name)}: ${this.handler(event.handler)}`);
      props.push(`"on": { ${handlers.join(", ")} }`);
    }
    if (key !== null) props.push(`"key": ${key}`);
    const propsSource = props.length ? `{ ${props.join(", ")} }` : "{}";
    const children = this.template(node.children, this.scope);
    if (node.isComponent) {
      const name = this.resolveComponent(node);
      return `${this.runtime("cnode")}(${name}, ${propsSource}, ${children})`;
    }
    // Official UI tags go through `$tab.ui`, which maps the name to markup in
    // runtime/ui.js. Plain HTML elements still use `$tab.el`.
    const factory = isUITag(node.tag) ? "ui" : "el";
    return `${this.runtime(factory)}(${JSON.stringify(node.tag)}, ${propsSource}, ${children})`;
  }

  /**
   * An event handler is either already callable (`{save}`, `{store.add}`) or an
   * inline statement such as `{count = count + 1}` or `{save()}`. The latter
   * becomes a function that runs it when the event fires.
   */
  handler(node) {
    if (node.type === "FunctionExpression" || node.type === "Identifier" || node.type === "Member") {
      return this.expression(node);
    }
    return `function () { ${this.expression(node)} }`;
  }

  attributeValue(attribute) {
    const value = attribute.value;
    if (value.kind === "none") return "true";
    if (value.kind === "static") return JSON.stringify(value.value);
    return this.expression(value.node);
  }

  resolveComponent(node) {
    const root = node.tag.split(".")[0];
    const binding = this.scope.lookup(root);
    if (!binding) {
      const candidates = [...this.scope.names(), ...this.moduleScope.names()];
      this.error(`Unknown component '${node.tag}'`, node, {
        help: withSuggestion(`import it, or declare it with \`do ${node.tag}(props) { view { ... } }\``, root, candidates) ?? "import the component or declare it in this file",
      });
    }
    if (binding.kind === "state") this.error(`'${root}' is state, not a component`, node, { help: "components are declared with `do Name(props) { view { ... } }`" });
    if (binding.kind === "import" && binding.namespace) {
      return [binding.namespace + "." + binding.imported, ...node.tag.split(".").slice(1)].join(".");
    }
    return node.tag;
  }

  // ---------------------------------------------------------------- finishing

  finish(program) {
    const code = this.writer.out;
    const componentNames = new Set(program.body.filter((node) => node.type === "Function" && node.isComponent).map((node) => node.name));
    const result = {
      code,
      mappings: this.writer.mappings.map((mapping) => ({ ...mapping, source: this.filename })),
      ast: program,
      imports: this.imports,
      exports: this.exportEntries,
      components: componentNames,
      usesRuntime: this.usedRuntime,
      format: this.format,
    };
    return result;
  }
}

function indentText(text, indent) {
  const prefix = "  ".repeat(indent);
  return text.split("\n").map((line) => `${prefix}${line}`).join("\n");
}

/**
 * Compile Tab source to JavaScript.
 *
 * options:
 *   filename     path used in errors and source maps (default "<input>")
 *   moduleId     stable id used for dev-mode state keys
 *   format       "esm" (default) or "module" (function wrapper for bundles)
 *   runtimePath  specifier for the runtime import (esm only)
 *   mount        selector for the root view (default "#app")
 *   ssr          emit `$tab.hydrate(...)` instead of `$tab.mount(...)`
 */
export function compile(source, options = {}) {
  return new Compiler(source, options).run();
}

export { RESERVED_JS };
