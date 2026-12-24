// Optional type checking. Off unless you ask for it (`tab build --types`).
//
// Tab only checks what you annotate: `state count: number = 0` makes `count`
// a number everywhere, so `count = "many"` and `count.toFixed("x")` are
// errors. Unannotated values are inferred from their initialiser and stay
// flexible. Imports are treated as `any` because each file is checked on its
// own, which keeps `tab run` fast and forgiving.
import { TabError, didYouMean } from "./diagnose.js";

const PRIMITIVE_NAMES = ["number", "string", "boolean", "any", "null"];
const KNOWN_TYPES = [...PRIMITIVE_NAMES, "array", "object", "void"];

const ANY = { k: "any" };
const NUMBER = { k: "number" };
const STRING = { k: "string" };
const BOOLEAN = { k: "boolean" };
const NULL = { k: "null" };
const VOID = { k: "void" };
const arrayOf = (of) => ({ k: "array", of });
const objectOf = (fields) => ({ k: "object", fields });
const fnOf = (params, returns) => ({ k: "fn", params, returns });

export function typeName(type) {
  switch (type.k) {
    case "array":
      return `array<${typeName(type.of)}>`;
    case "object":
      return `{ ${[...type.fields].map(([name, field]) => `${name}: ${typeName(field)}`).join(", ")} }`;
    case "union":
      return type.of.map((option) => typeName(option)).join(" | ");
    case "fn":
      return `do(${type.params.map((param) => typeName(param.type)).join(", ")}) -> ${typeName(type.returns)}`;
    case "void":
      return "void";
    default:
      return type.k;
  }
}

function unionOf(options) {
  const flat = [];
  for (const option of options) {
    if (option.k === "union") flat.push(...option.of);
    else flat.push(option);
  }
  const unique = [];
  for (const option of flat) {
    if (!unique.some((existing) => sameType(existing, option))) unique.push(option);
  }
  if (unique.length === 0) return VOID;
  if (unique.length === 1) return unique[0];
  if (unique.some((option) => option.k === "any")) return ANY;
  return { k: "union", of: unique };
}

function sameType(a, b) {
  if (a === b) return true;
  if (!a || !b || a.k !== b.k) return false;
  if (a.k === "array") return sameType(a.of, b.of);
  if (a.k === "union") return a.of.length === b.of.length && a.of.every((option, index) => sameType(option, b.of[index]));
  return true;
}

export function assignable(target, value) {
  if (!target || !value) return true;
  if (target.k === "any" || value.k === "any") return true;
  if (target.k === "union") return target.of.some((option) => assignable(option, value));
  if (value.k === "union") return value.of.every((option) => assignable(target, option));
  if (target.k !== value.k) return false;
  if (target.k === "array") return assignable(target.of, value.of);
  if (target.k === "object") {
    for (const [name, field] of target.fields) {
      if (!value.fields.has(name)) return false;
      if (!assignable(field, value.fields.get(name))) return false;
    }
    return true;
  }
  return true;
}

/** Convert a parsed annotation node into an internal type. */
export function fromAnnotation(node, fail) {
  if (!node) return ANY;
  if (node.kind === "union") return unionOf(node.parts.map((part) => fromAnnotation(part, fail)));
  if (node.kind === "object") {
    const fields = new Map();
    for (const field of node.fields) fields.set(field.name, fromAnnotation(field.type, fail));
    return objectOf(fields);
  }
  const name = node.name;
  if (name === "array" || name === "list") {
    return arrayOf(node.args[0] ? fromAnnotation(node.args[0], fail) : ANY);
  }
  if (!KNOWN_TYPES.includes(name)) {
    fail(`Unknown type '${name}'`, node, {
      help: didYouMean(name, KNOWN_TYPES) ?? `known types are ${KNOWN_TYPES.filter((type) => type !== "object").join(", ")}`,
    });
    return ANY;
  }
  switch (name) {
    case "number": return NUMBER;
    case "string": return STRING;
    case "boolean": return BOOLEAN;
    case "null": return NULL;
    case "void": return VOID;
    default: return ANY;
  }
}

class TypeScope {
  constructor(parent = null) {
    this.parent = parent;
    this.bindings = new Map();
  }

  declare(name, binding) {
    this.bindings.set(name, binding);
    return binding;
  }

  lookup(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding) return binding;
    }
    return null;
  }

  child() {
    return new TypeScope(this);
  }

  names() {
    const found = new Set();
    for (let scope = this; scope; scope = scope.parent) {
      for (const name of scope.bindings.keys()) found.add(name);
    }
    return [...found];
  }
}

// Names every browser already provides; typed as `any` so they never warn.
const GLOBALS = new Set([
  "document", "window", "location", "history", "console", "Math", "JSON", "Date",
  "Promise", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "fetch",
  "localStorage", "navigator", "alert", "confirm", "prompt", "event", "undefined",
  "Number", "String", "Boolean", "Array", "Object", "parseInt", "parseFloat",
  "isNaN", "encodeURIComponent", "decodeURIComponent", "structuredClone",
  "globalThis", "self", "addEventListener", "removeEventListener",
  "requestAnimationFrame", "cancelAnimationFrame", "queueMicrotask",
  "Error", "Map", "Set", "RegExp", "Symbol", "BigInt", "Intl", "crypto",
]);

const STDLIB_SIGNATURES = {
  push: (args) => (args[0]?.k === "array" ? unionOf([args[0], arrayOf(args[1] ?? ANY)]) : arrayOf(args[1] ?? ANY)),
  pop: (args) => (args[0]?.k === "array" ? args[0] : arrayOf(ANY)),
  filter: (args) => (args[0]?.k === "array" ? args[0] : arrayOf(ANY)),
  map: (args) => arrayOf(ANY),
  join: () => STRING,
  fetchJSON: () => ANY,
  store: (args) => args[1] ?? ANY,
  raw: () => ANY,
  onMount: () => ANY,
  onCleanup: () => ANY,
  navigate: () => VOID,
  escapeHTML: () => STRING,
};

export class TypeChecker {
  constructor(options = {}) {
    this.filename = options.filename ?? "<input>";
    this.errors = [];
    this.scope = new TypeScope();
    this.components = new Map();
    this.functions = new Map();
    this.returnType = null;
    this.currentComponent = null;
  }

  error(message, node, extra = {}) {
    this.errors.push(
      new TabError(message, {
        filename: this.filename,
        line: node?.line ?? 1,
        column: node?.column ?? 1,
        length: node?.length ?? 1,
        ...extra,
      }),
    );
  }

  annotation(node) {
    return fromAnnotation(node, (message, at, extra) => this.error(message, at, extra));
  }

  run(program) {
    this.hoistDeclarations(program.body);
    for (const node of program.body) this.statement(node);
    return this.errors;
  }

  /** Params, return type and node for a `do`, with or without annotations. */
  signatureOf(node) {
    const params = node.params.map((param) => ({ name: param.name, type: this.annotation(param.annotation), optional: param.default != null }));
    const returns = node.returnType ? this.annotation(node.returnType) : null;
    return { kind: "function", params, returns, node };
  }

  hoistDeclarations(body) {
    for (const node of body) {
      if (node.type === "Import") {
        for (const { local } of node.names) this.scope.declare(local, { kind: "import", type: ANY });
        if (node.namespace) this.scope.declare(node.namespace, { kind: "import", type: ANY });
      }
      if (node.type === "Let" || node.type === "State") {
        const type = this.annotation(node.annotation);
        this.scope.declare(node.name, { kind: node.type === "State" ? "state" : "let", type, declared: type, node });
      }
      if (node.type === "Function") {
        const signature = this.signatureOf(node);
        this.scope.declare(node.name, { kind: node.isComponent ? "component" : "function", type: fnOf(signature.params, signature.returns ?? ANY) });
        this.localComponents = this.localComponents ?? new Set();
        this.localComponents.add(node.name);
        this.functions.set(node.name, signature);
        if (node.isComponent) this.components.set(node.name, signature);
      }
    }
  }

  statement(node) {
    switch (node.type) {
      case "Import":
      case "ExportList":
      case "ReExport":
        return;
      case "Let":
      case "State":
        return this.declaration(node);
      case "Function":
        return this.functionDeclaration(node);
      case "ExpressionStatement":
        this.expression(node.expression);
        return;
      case "If":
        this.expectBoolean(node.test, "if");
        this.block(node.consequent);
        if (Array.isArray(node.alternate)) this.block(node.alternate);
        else if (node.alternate) this.statement(node.alternate);
        return;
      case "While":
        this.expectBoolean(node.test, "while");
        this.block(node.body);
        return;
      case "For": {
        const iterable = this.expression(node.iterable);
        const element = iterable.k === "array" ? iterable.of : ANY;
        const scope = this.scope.child();
        const previous = this.scope;
        this.scope = scope;
        scope.declare(node.name, { kind: "let", type: element });
        if (node.index) scope.declare(node.index, { kind: "let", type: NUMBER });
        this.block(node.body, scope);
        this.scope = previous;
        return;
      }
      case "Return": {
        const value = node.value ? this.expression(node.value) : VOID;
        if (this.returnType && node.value && !assignable(this.returnType, value)) {
          this.error(`This function returns ${typeName(this.returnType)} but returns ${typeName(value)}`, node, {
            help: "change the value or the return type annotation",
          });
        }
        return;
      }
      case "Break":
      case "Continue":
        return;
      case "View":
        this.template(node.template.children);
        return;
      default:
        return;
    }
  }

  block(body, scope = this.scope.child()) {
    const previous = this.scope;
    this.scope = scope;
    // `do` helpers written inside a component or a function are visible to the
    // whole block, exactly like top-level functions.
    this.hoistDeclarations(body);
    for (const node of body) this.statement(node);
    this.scope = previous;
  }

  declaration(node) {
    const declared = this.annotation(node.annotation);
    const value = this.expression(node.init);
    const binding = this.scope.lookup(node.name);
    const expected = node.annotation ? declared : value;
    if (node.annotation && !assignable(declared, value)) {
      this.error(`${node.type === "State" ? "State" : "Variable"} '${node.name}' is declared as ${typeName(declared)} but initialised with ${typeName(value)}`, node.init, {
        help: `write a ${typeName(declared)} value, or change the annotation to ${typeName(value)}`,
      });
    }
    if (binding) binding.type = expected;
    return expected;
  }

  functionDeclaration(node) {
    const signature = this.functions.get(node.name) ?? this.signatureOf(node);
    const scope = this.scope.child();
    for (const param of signature.params) scope.declare(param.name, { kind: "param", type: param.type });
    if (node.isComponent) {
      scope.declare("children", { kind: "children", type: ANY });
      scope.declare("props", { kind: "props", type: ANY });
    }
    const previousReturn = this.returnType;
    const previousComponent = this.currentComponent;
    this.returnType = signature.returns;
    this.currentComponent = node.isComponent ? node : null;
    this.block(node.body, scope);
    this.returnType = previousReturn;
    this.currentComponent = previousComponent;
  }

  expectBoolean(node, context) {
    const type = this.expression(node);
    if (["number", "string", "array", "object"].includes(type.k)) {
      this.error(`'${context}' needs a boolean condition but got ${typeName(type)}`, node, {
        help: type.k === "number" ? "compare it, as in `count > 0`" : "compare it, as in `name !== \"\"`",
      });
    }
  }

  // -------------------------------------------------------------- expressions

  expression(node) {
    switch (node.type) {
      case "Number":
        return NUMBER;
      case "String":
        for (const part of node.parts) if (part.type === "expr") this.expression(part.value);
        return STRING;
      case "Literal":
        if (node.value === null) return NULL;
        return BOOLEAN;
      case "Identifier":
        return this.identifier(node);
      case "Array": {
        const elements = node.items.map((item) => this.expression(item.type === "Spread" ? item.value : item));
        return arrayOf(elements.length ? unionOf(elements) : ANY);
      }
      case "Object": {
        const fields = new Map();
        for (const property of node.properties) {
          if (property.type === "spread") {
            const spread = this.expression(property.value);
            if (spread.k === "object") for (const [name, type] of spread.fields) fields.set(name, type);
            continue;
          }
          fields.set(property.key, this.expression(property.value));
        }
        return objectOf(fields);
      }
      case "Unary": {
        const value = this.expression(node.value);
        if (node.operator === "!") return BOOLEAN;
        if (value.k !== "number" && value.k !== "any") {
          this.error(`'${node.operator}' expects a number but got ${typeName(value)}`, node);
        }
        return NUMBER;
      }
      case "Binary":
        return this.binary(node);
      case "Conditional": {
        const test = this.expression(node.test);
        if (["number", "string", "array", "object"].includes(test.k)) {
          this.error(`A conditional needs a boolean test but got ${typeName(test)}`, node.test);
        }
        return unionOf([this.expression(node.consequent), this.expression(node.alternate)]);
      }
      case "Assign": {
        const target = this.expression(node.target);
        const value = this.expression(node.value);
        if (!assignable(target, value)) {
          this.error(`Cannot assign ${typeName(value)} to ${typeName(target)}`, node, {
            help: "change the value or remove the annotation",
          });
        }
        return target;
      }
      case "Update": {
        const target = this.expression(node.target);
        if (target.k !== "number" && target.k !== "any") this.error(`'${node.operator}' expects a number but got ${typeName(target)}`, node);
        return NUMBER;
      }
      case "Member":
        return this.member(node);
      case "Call":
        return this.call(node);
      case "FunctionExpression": {
        const params = node.params.map((param) => ({ name: param.name, type: this.annotation(param.annotation), optional: param.default != null }));
        const returns = node.returnType ? this.annotation(node.returnType) : null;
        const scope = this.scope.child();
        for (const param of params) scope.declare(param.name, { kind: "param", type: param.type });
        const previousReturn = this.returnType;
        this.returnType = returns;
        this.block(node.body, scope);
        this.returnType = previousReturn;
        return fnOf(params, returns ?? ANY);
      }
      default:
        return ANY;
    }
  }

  identifier(node) {
    const binding = this.scope.lookup(node.name);
    if (binding) return binding.type ?? ANY;
    if (node.name in STDLIB_SIGNATURES || typeof STDLIB_SIGNATURES[node.name] === "function") return fnOf([], ANY);
    if (GLOBALS.has(node.name)) return ANY;
    const candidates = this.scope.names();
    this.error(`Unknown name '${node.name}'`, node, {
      help: didYouMean(node.name, candidates) ?? (candidates.length ? `names in scope: ${candidates.slice(0, 6).join(", ")}` : null),
    });
    return ANY;
  }

  binary(node) {
    const left = this.expression(node.left);
    const right = this.expression(node.right);
    const operator = node.operator;
    if (["==", "!=", "===", "!==", "<", ">", "<=", ">="].includes(operator)) {
      if (!assignable(left, right) && !assignable(right, left) && left.k !== "any" && right.k !== "any") {
        this.error(`Cannot compare ${typeName(left)} with ${typeName(right)}`, node);
      }
      return BOOLEAN;
    }
    if (operator === "&&" || operator === "||") {
      return unionOf([left, right]);
    }
    if (operator === "??") {
      return unionOf([left, right]);
    }
    if (operator === "+") {
      if (left.k === "string" || right.k === "string") return STRING;
      if (left.k === "any" || right.k === "any") return ANY;
      if (left.k !== "number" || right.k !== "number") {
        this.error(`Cannot add ${typeName(left)} and ${typeName(right)}`, node, { help: "convert with a string or use two numbers" });
      }
      return NUMBER;
    }
    if (left.k !== "number" && left.k !== "any") this.error(`'${operator}' expects numbers but got ${typeName(left)}`, node);
    if (right.k !== "number" && right.k !== "any") this.error(`'${operator}' expects numbers but got ${typeName(right)}`, node);
    return NUMBER;
  }

  member(node) {
    const object = this.expression(node.object);
    const property = node.computed ? node.property.value : node.property;
    if (object.k === "object" && typeof property === "string") {
      if (object.fields.has(property)) return object.fields.get(property);
      this.error(`'${property}' does not exist on ${typeName(object)}`, node, {
        help: didYouMean(property, [...object.fields.keys()]) ?? `fields are ${[...object.fields.keys()].join(", ") || "none"}`,
      });
      return ANY;
    }
    if (object.k === "array") {
      if (property === "length") return NUMBER;
      if (["push", "pop", "shift", "unshift", "splice", "slice", "concat", "indexOf", "includes", "join", "map", "filter", "find"].includes(property)) return fnOf([], ANY);
      return ANY;
    }
    if (object.k === "string") {
      if (["length", "indexOf"].includes(property)) return NUMBER;
      return ANY;
    }
    return ANY;
  }

  call(node) {
    if (node.callee.type === "Identifier") {
      const name = node.callee.name;
      const signature = this.functions.get(name);
      const args = node.args.map((arg) => this.expression(arg));
      if (signature) {
        const required = signature.params.filter((param) => !param.optional).length;
        if (args.length < required || args.length > signature.params.length) {
          this.error(
            `'${name}' takes ${signature.params.length === required ? required : `${required}-${signature.params.length}`} argument${required === 1 ? "" : "s"} but got ${args.length}`,
            node,
            { help: `signature: ${name}(${signature.params.map((param) => `${param.name}${param.optional ? "?" : ""}: ${typeName(param.type)}`).join(", ")})` },
          );
        }
        signature.params.forEach((param, index) => {
          const value = args[index];
          if (!value) return;
          if (!assignable(param.type, value)) {
            this.error(`Argument ${index + 1} of '${name}' is ${typeName(param.type)} but got ${typeName(value)}`, node.args[index]);
          }
        });
        return signature.returns ?? ANY;
      }
      if (name in STDLIB_SIGNATURES) {
        return STDLIB_SIGNATURES[name](args);
      }
      const binding = this.scope.lookup(name);
      if (binding?.type?.k === "fn") {
        return binding.type.returns ?? ANY;
      }
      return ANY;
    }
    for (const arg of node.args) this.expression(arg);
    if (node.callee.type === "Member") {
      this.expression(node.callee.object);
    } else {
      this.expression(node.callee);
    }
    return ANY;
  }

  // ------------------------------------------------------------------ markup

  template(nodes) {
    for (const node of nodes) {
      if (node.type === "Text") continue;
      if (node.type === "Expr") {
        this.expression(node.node);
        continue;
      }
      if (node.type === "If") {
        this.expectBoolean(node.test, "if");
        this.template(node.consequent);
        if (node.alternate) this.template(node.alternate);
        continue;
      }
      if (node.type === "For") {
        const iterable = this.expression(node.iterable);
        if (iterable.k !== "array" && iterable.k !== "any") {
          this.error(`A list should be an array but got ${typeName(iterable)}`, node.iterable, {
            help: "wrap the value with filter/map, or initialise the state as an array",
          });
        }
        const element = iterable.k === "array" ? iterable.of : ANY;
        const scope = this.scope.child();
        scope.declare(node.name, { kind: "let", type: element });
        if (node.index) scope.declare(node.index, { kind: "let", type: NUMBER });
        const previous = this.scope;
        this.scope = scope;
        if (node.key) this.expression(node.key);
        this.template(node.children);
        this.scope = previous;
        continue;
      }
      if (node.type === "Element") {
        for (const attribute of node.attributes) {
          if (attribute.value.kind === "expr") this.expression(attribute.value.node);
        }
        for (const event of node.events) this.expression(event.handler);
        if (node.isComponent) this.checkComponent(node);
        this.template(node.children);
      }
    }
  }

  checkComponent(node) {
    const name = node.tag.split(".")[0];
    const signature = this.components.get(name);
    const local = this.localComponents?.has(name);
    if (!local) {
      // Imported component: its prop shape is not visible in this file, so
      // only check that the values themselves type check.
      for (const attribute of node.attributes) if (attribute.value.kind === "expr") this.expression(attribute.value.node);
      return;
    }
    if (!signature) return;
    const known = new Set(signature.params.map((param) => param.name));
    for (const attribute of node.attributes) {
      if (attribute.name === "key") continue;
      if (!known.has(attribute.name)) {
        this.error(`Component '${name}' has no prop '${attribute.name}'`, attribute, {
          help: didYouMean(attribute.name, [...known]) ?? (known.size ? `props are ${[...known].join(", ")}` : "it takes no props"),
        });
        continue;
      }
      const param = signature.params.find((item) => item.name === attribute.name);
      if (attribute.value.kind !== "expr") {
        if (attribute.value.kind === "static" && !assignable(param.type, STRING)) {
          this.error(`Prop '${attribute.name}' of '${name}' is ${typeName(param.type)} but got a string`, attribute);
        }
        if (attribute.value.kind === "none" && !assignable(param.type, BOOLEAN)) {
          this.error(`Prop '${attribute.name}' of '${name}' is ${typeName(param.type)} but got true`, attribute);
        }
        continue;
      }
      const value = this.expression(attribute.value.node);
      if (!assignable(param.type, value)) {
        this.error(`Prop '${attribute.name}' of '${name}' is ${typeName(param.type)} but got ${typeName(value)}`, attribute.value.node, {
          help: `pass a ${typeName(param.type)} value, or change the annotation in \`do ${name}(...) {}\``,
        });
      }
    }
    for (const param of signature.params) {
      const provided = node.attributes.some((attribute) => attribute.name === param.name);
      if (!provided && !param.optional) {
        this.error(`Component '${name}' is missing prop '${param.name}'`, node, {
          help: `pass ${param.name} like <${name} ${param.name}={...} />`,
        });
      }
    }
  }
}

/**
 * Type check a parsed program.
 * Returns an array of TabError (empty when the program is fine).
 */
export function typeCheck(program, options = {}) {
  return new TypeChecker(options).run(program);
}
