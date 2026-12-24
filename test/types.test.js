import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "../src/parser.js";
import { typeCheck, typeName, assignable, fromAnnotation, TypeChecker } from "../src/types.js";

const check = (source) => typeCheck(parse(source, "types.tab"), { filename: "types.tab" });
const ok = (source) => assert.deepEqual(check(source).map((error) => error.message), []);
const fails = (source, pattern) => {
  const errors = check(source);
  assert.ok(errors.length > 0, `expected an error for:\n${source}`);
  assert.match(errors.map((error) => error.message).join("\n"), pattern);
  return errors;
};

test("type names render readably", () => {
  assert.equal(typeName({ k: "number" }), "number");
  assert.equal(typeName({ k: "array", of: { k: "string" } }), "array<string>");
  assert.equal(typeName({ k: "object", fields: new Map([["id", { k: "number" }]]) }), "{ id: number }");
});

test("assignability follows unions, arrays and objects", () => {
  const number = { k: "number" };
  const string = { k: "string" };
  assert.ok(assignable(number, number));
  assert.ok(!assignable(number, string));
  assert.ok(assignable({ k: "any" }, string));
  assert.ok(assignable({ k: "union", of: [number, string] }, string));
  assert.ok(assignable({ k: "array", of: number }, { k: "array", of: number }));
  assert.ok(!assignable({ k: "array", of: number }, { k: "array", of: string }));
  const target = { k: "object", fields: new Map([["id", number]]) };
  const value = { k: "object", fields: new Map([["id", number], ["extra", string]]) };
  assert.ok(assignable(target, value), "extra fields are allowed");
});

test("annotations convert to internal types", () => {
  const program = parse("state a: array<number> = []", "a.tab");
  const type = fromAnnotation(program.body[0].annotation, () => {});
  assert.equal(type.k, "array");
  assert.equal(type.of.k, "number");
});

test("a well typed program passes", () => {
  ok(`state count: number = 0
do increment(by: number) {
  count = count + by
}
do label(value: number): string {
  return "value: " + value
}
view { <button on:click={do() { increment(2) }}>{label(count)}</button> }`);
});

test("annotated state rejects a mismatched initialiser", () => {
  fails("state count: number = \"zero\"", /declared as number but initialised with string/);
});

test("assignment to annotated state is checked", () => {
  fails(`state count: number = 0
do break_it() { count = "many" }`, /Cannot assign string to number/);
});

test("function arguments are checked", () => {
  fails(`do greet(name: string) { return name }
greet(42)`, /Argument 1 of 'greet' is string but got number/);
});

test("argument count is checked", () => {
  fails(`do pair(a, b) { return a }
pair(1)`, /'pair' takes 2 arguments but got 1/);
});

test("return type is checked", () => {
  fails(`do label(): string { return 1 }`, /returns string but returns number/);
});

test("conditions must be boolean", () => {
  fails(`state count = 0
if (count) { count = 1 }`, /'if' needs a boolean condition but got number/);
  fails(`state name = "x"
view { <p>{if (name) { <b>hi</b> }}</p> }`, /'if' needs a boolean condition but got string/);
});

test("unknown names are reported with a suggestion", () => {
  const errors = fails(`state count = 0
view { <p>{cuont}</p> }`, /Unknown name 'cuont'/);
  assert.match(errors[0].help, /did you mean 'count'/);
});

test("component props are checked against their annotations", () => {
  fails(`do Badge(count: number) { view { <b>{count}</b> } }
view { <Badge count="many" /> }`, /Prop 'count' of 'Badge' is number but got a string/);
  fails(`do Badge(count: number) { view { <b>{count}</b> } }
view { <Badge /> }`, /Component 'Badge' is missing prop 'count'/);
  fails(`do Badge(count: number) { view { <b>{count}</b> } }
view { <Badge cuont={1} /> }`, /Component 'Badge' has no prop 'cuont'/);
});

test("object fields are checked", () => {
  fails(`state todo: { title: string } = { title: "a", done: false }
view { <p>{todo.titel}</p> }`, /'titel' does not exist/);
  fails(`state todo = { title: "a" }
view { <p>{todo.titel}</p> }`, /'titel' does not exist/);
});

test("arrays and list helpers keep element types", () => {
  ok(`state items: array<string> = ["a"]
state first: string = items[0]
view { <p>{join(items, ", ")}</p> }`);
  fails(`state items: array<number> = ["a"]`, /array<number> but initialised with array<string>/);
});

test("type names must be known", () => {
  fails("state count: nubmer = 0", /Unknown type 'nubmer'/);
  const errors = check("state count: nubmer = 0");
  assert.match(errors[0].help, /did you mean 'number'/);
});

test("string interpolations are checked", () => {
  fails(`state count = 0
let text = "count: {cuont}"`, /Unknown name 'cuont'/);
});

test("type checking is opt-in and does not run during compile", async () => {
  const { compile } = await import("../src/codegen.js");
  // Compiling an untyped program with a type bug is fine: types are separate.
  assert.doesNotThrow(() => compile(`state count = 0\nlet x = count + "a"`, { filename: "loose.tab" }));
});

test("errors carry positions from the original file", () => {
  const errors = check(`do greet(name: string) {
  return name
}
greet(42)`);
  assert.equal(errors[0].filename, "types.tab");
  assert.equal(errors[0].line, 4);
});

test("checker collects several errors at once", () => {
  const errors = check(`state a: number = "x"
state b: boolean = 1
if (a) { a = 1 }`);
  assert.ok(errors.length >= 3);
  assert.ok(errors.every((error) => error instanceof Error && error.filename === "types.tab"));
});

test("the checker is exported for the CLI", () => {
  assert.equal(typeof TypeChecker, "function");
});

test("helpers declared inside a component are in scope", () => {
  const errors = check(`export do Counter(step = 1) {
  state count: number = 0
  do add() { count = count + step }
  do reset() { count = 0 }
  view { <button on:click={add}>+{step}</button> }
}`);
  assert.deepEqual(errors.map((error) => error.message), []);
});

test("closures see the locals of the function around them", () => {
  const errors = check(`state seconds = 0
onMount(do() {
  let timer = setInterval(do() { seconds = seconds + 1 }, 1000)
  onCleanup(do() { clearInterval(timer) })
})`);
  assert.deepEqual(errors.map((error) => error.message), []);
});

test("browser globals are known names", () => {
  const errors = check(`state hash = globalThis.location ? location.hash : ""
view { <p>{hash}</p> }`);
  assert.deepEqual(errors.map((error) => error.message), []);
});

test("a type error inside a nested function is still reported", () => {
  const errors = check(`do outer() {
  do inner(value: number) {
    return value
  }
  return inner("text")
}`);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /number/);
});
