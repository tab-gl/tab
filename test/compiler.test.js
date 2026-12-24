import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/codegen.js";
import { Parser } from "../src/parser.js";
import { TabError } from "../src/lexer.js";

test("parses functions, closures, control flow, and declarations into an AST", () => {
  const ast = new Parser(`let values = [1, 2]
fn sum() {
  let result = 0
  while (result < 2) {
    result = result + 1
  }
  return fn() { return result }
}`).program();
  assert.equal(ast.body[0].type, "Let");
  assert.equal(ast.body[1].body[1].type, "While");
  assert.equal(ast.body[1].body[2].value.type, "FunctionExpression");
});

test("compiles reactive state and view event handlers", () => {
  const { code } = compile(`state clicks = 0
fn add() { clicks = clicks + 1 }
view { <button title={clicks} on:click={add}>Clicks: {clicks}</button> }`, { filename: "counter.tab" });
  assert.match(code, /state as \$tab_state/);
  assert.match(code, /\$tab_clicks\.set\(\(\$tab_clicks\.get\(\) \+ 1\)\)/);
  assert.match(code, /data-tab-event-0/);
  assert.match(code, /Clicks: \$\{\$tab_clicks\.get\(\)\}/);
  assert.match(code, /title="\$\{\$tab_clicks\.get\(\)\}"/);
});

test("reports syntax errors with source coordinates", () => {
  assert.throws(
    () => new Parser("let value = @", "bad.tab").program(),
    (error) => error instanceof TabError && error.message.startsWith("bad.tab:1:13:")
  );
});

test("supports interpolated strings and named module imports", () => {
  const { code, imports } = compile(`import { greeting as hello } from "./words.tab"
let name = "Tab"
let message = "Hello {name}"`, { filename: "main.tab" });
  assert.deepEqual(imports, ["./words.tab"]);
  assert.match(code, /from "\.\/words\.js"/);
  assert.match(code, /`Hello \$\{name\}`/);
  assert.match(code, /greeting as hello/);
});
