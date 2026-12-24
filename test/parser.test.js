import test from "node:test";
import assert from "node:assert/strict";
import { Parser, parse } from "../src/parser.js";
import { TabError } from "../src/diagnose.js";

const body = (source) => parse(source, "test.tab").body;

test("parses declarations, control flow and expressions", () => {
  const program = body(`let values = [1, 2]
state count = 0
do sum(items) {
  let total = 0
  for (item of items) {
    total = total + item
  }
  while (total > 100) {
    total = total - 1
  }
  return total
}`);
  assert.equal(program[0].type, "Let");
  assert.equal(program[1].type, "State");
  const fn = program[2];
  assert.equal(fn.type, "Function");
  assert.equal(fn.name, "sum");
  assert.deepEqual(fn.params.map((param) => param.name), ["items"]);
  assert.equal(fn.body[1].type, "For");
  assert.equal(fn.body[1].name, "item");
  assert.equal(fn.body[2].type, "While");
  assert.equal(fn.body[3].type, "Return");
});

test("distinguishes components from plain functions", () => {
  const [component, fn] = body(`do Card(title) {
  view { <h1>{title}</h1> }
}
do helper(x) { return x + 1 }`);
  assert.equal(component.type, "Function");
  assert.equal(component.isComponent, true);
  assert.equal(fn.isComponent, false);
});

test("parses if / else if / else chains", () => {
  const [statement] = body(`if (a) {
  x = 1
} else if (b) {
  x = 2
} else {
  x = 3
}`);
  assert.equal(statement.type, "If");
  assert.equal(statement.alternate.type, "If");
  assert.equal(Array.isArray(statement.alternate.alternate), true);
});

test("parses ternary, nullish coalescing and optional chaining", () => {
  const [statement] = body(`let label = user?.name ?? "anonymous"`);
  const init = statement.init;
  assert.equal(init.type, "Binary");
  assert.equal(init.operator, "??");
  assert.equal(init.left.type, "Member");
  assert.equal(init.left.optional, true);

  const [ternary] = body(`let size = count > 5 ? "big" : "small"`);
  assert.equal(ternary.init.type, "Conditional");
});

test("parses types on state, let and parameters", () => {
  const [state, , fn] = body(`state count: number = 0
let names: array<string> = []
do greet(name: string, times: number = 1): string {
  return name
}`);
  assert.equal(state.annotation.kind, "named");
  assert.equal(state.annotation.name, "number");
  assert.equal(fn.params[0].annotation.name, "string");
  assert.equal(fn.params[1].default.value, 1);
  assert.equal(fn.returnType.name, "string");
});

test("parses imports, exports and re-exports", () => {
  const program = body(`import { format, parse as read } from "./format.tab"
import * as strings from "./strings.tab"
export let version = "1.0"
export do Badge(text) { view { <b>{text}</b> } }
export { version as v }
export { helper } from "./helpers.tab"`);
  assert.equal(program[0].type, "Import");
  assert.deepEqual(program[0].names.map((entry) => [entry.imported, entry.local]), [["format", "format"], ["parse", "read"]]);
  assert.equal(program[0].source, "./format.tab");
  assert.equal(program[1].namespace, "strings");
  assert.equal(program[2].exported, true);
  assert.equal(program[3].exported, true);
  assert.equal(program[3].isComponent, true);
  assert.equal(program[4].type, "ExportList");
  assert.equal(program[5].type, "ReExport");
});

test("parses the view block into markup nodes", () => {
  const [view] = body(`view {
  <main class="app">
    <h1>Hello {name}</h1>
    <button on:click={save}>Save</button>
    {if (ready) { <p>ready</p> }}
    {for (item of items) key={item.id} { <li>{item.text}</li> }}
  </main>
}`);
  assert.equal(view.type, "View");
  const [main] = view.template.children;
  assert.equal(main.tag, "main");
  assert.equal(main.attributes[0].name, "class");
  assert.equal(main.children[1].events[0].name, "click");
  assert.equal(main.children[2].type, "If");
  assert.equal(main.children[3].type, "For");
  assert.equal(main.children[3].key.type, "Member");
});

test("parses object spread, shorthand and array spread", () => {
  const [statement] = body(`let next = { ...todo, done: true, id }`);
  assert.equal(statement.init.properties[0].type, "spread");
  assert.equal(statement.init.properties[2].shorthand, true);
});

test("string interpolation becomes parts", () => {
  const [statement] = body(`let greeting = "Hello {name}, you have {count} items"`);
  const parts = statement.init.parts;
  assert.deepEqual(parts.map((part) => part.type), ["text", "expr", "text", "expr", "text"]);
  assert.equal(parts[1].value.name, "name");
});

test("escaped braces stay literal", () => {
  const [statement] = body(`let json = "\\{not code\\}"`);
  assert.deepEqual(statement.init.parts, [{ type: "text", value: "{not code}" }]);
});

test("reports a helpful error for legacy 'fn'", () => {
  assert.throws(
    () => body(`fn work() { return 1 }`),
    (error) => error instanceof TabError && /use 'do'/.test(error.help ?? ""),
  );
});

test("reports missing separators and unclosed blocks", () => {
  assert.throws(() => body("let a = 1 let b = 2"), /Expected a newline between statements/);
  assert.throws(() => body("do a() {\n  let x = 1\n"), /Unclosed block/);
});

test("requires parentheses after if in code", () => {
  assert.throws(() => body("if a { }"), /Expected '\(' after 'if'/);
});

test("an anonymous do() is a function expression", () => {
  const [statement] = body(`let double = do(x) { return x * 2 }`);
  assert.equal(statement.init.type, "FunctionExpression");
  assert.deepEqual(statement.init.params.map((param) => param.name), ["x"]);
});

test("Parser.expression parses a standalone expression with a position", () => {
  const node = Parser.expression("a + b", "inline.tab", 4, 9);
  assert.equal(node.type, "Binary");
  assert.throws(() => Parser.expression("a +", "inline.tab", 4, 9), (error) => error.line === 4);
});

test("break and continue are only allowed in loops", () => {
  const [loop] = body(`while (ready) {
  if (done) { break }
  continue
}`);
  assert.equal(loop.body[0].consequent[0].type, "Break");
  assert.equal(loop.body[1].type, "Continue");
  assert.throws(() => body("break"), /only be used inside a loop/);
});

test("state cannot be exported, with guidance", () => {
  assert.throws(() => body("export state count = 0"), /State cannot be exported/);
});
