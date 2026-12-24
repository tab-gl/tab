import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/codegen.js";
import { TabError } from "../src/diagnose.js";

const code = (source, options = {}) => compile(source, { filename: "app.tab", ...options }).code;

test("imports the runtime as a namespace so user names never clash", () => {
  const output = code("state state2 = 1", { runtimePath: "./runtime.js" });
  assert.match(output, /^import \* as \$tab from "\.\/runtime\.js";/);
  assert.match(output, /\$tab\.state\(1, "app\.tab#state2"\)/);
});

test("state reads and writes go through the cell", () => {
  const output = code(`state count = 0
do add() {
  count = count + 1
  count += 2
  count++
}`);
  assert.match(output, /const \$s0 = \$tab\.state\(0, "app\.tab#count"\);/);
  assert.match(output, /\$s0\.set\(\(\$s0\.get\(\) \+ 1\)\)/);
  assert.match(output, /\$s0\.set\(\$s0\.get\(\) \+ 2\)/);
  assert.match(output, /\$s0\.set\(\$s0\.get\(\) \+ 1\)/);
});

test("components become runtime components with props read through props", () => {
  const output = code(`do Counter(step, start = 5) {
  state count = start
  view { <p>{count}</p> }
}`);
  assert.match(output, /const Counter = \$tab\.component\("Counter", function \(props, children\) {/);
  assert.match(output, /\$tab\.prop\(props, "start", 5\)/);
  assert.match(output, /return function \(\) \{/);
});

test("dom tags and component tags compile to different calls", () => {
  const output = code(`do Card(title) { view { <b>{title}</b> } }
view { <div><Card title="hi" /></div> }`);
  assert.match(output, /\$tab\.el\("div", \{\}, \[\$tab\.cnode\(Card, \{ "title": "hi" \}, \[\]\)\]\)/);
});

test("keyed loops pass a key function", () => {
  const output = code(`state items = []
view { <ul>{for (item of items) key={item.id} { <li>{item.text}</li> }}</ul> }`);
  assert.match(output, /\$tab\.list\(\$s0\.get\(\), function \(item\) \{ return \[\$tab\.el\("li", \{\}, \[item\.text\]\)\]; \}, function \(item\) \{ return item\.id; \}\)/);
});

test("conditional markup compiles to a ternary of arrays", () => {
  const output = code(`view { <div>{if (ready) { <p>yes</p> } else { <p>no</p> }}</div> }`);
  assert.match(output, /\(ready \? \[\$tab\.el\("p", \{\}, \["yes"\]\)\] : \[\$tab\.el\("p", \{\}, \["no"\]\)\]\)/);
});

test("events become an on map", () => {
  const output = code("view { <button on:click={save} disabled={busy}>Go</button> }");
  assert.match(output, /"disabled": busy/);
  assert.match(output, /"on": \{ "click": save \}/);
});

test("static attributes and interpolated text stay strings", () => {
  const output = code(`view { <p class="lead">Hello {"world"}</p> }`);
  assert.match(output, /\$tab\.el\("p", \{ "class": "lead" \}, \["Hello ", "world"\]\)/);
});

test("exports are collected into one export block", () => {
  const { code: output, exports, imports } = compile(`import { helper } from "./helpers.tab"
export let version = "1"
export do Badge(text) { view { <b>{text}</b> } }
export { helper }`, { filename: "lib.tab" });
  assert.deepEqual(imports, ["./helpers.tab"]);
  assert.deepEqual(exports, [{ local: "version", exported: "version" }, { local: "Badge", exported: "Badge" }, { local: "helper", exported: "helper" }]);
  assert.match(output, /export \{ version, Badge, helper \};/);
});

test("module format emits the body the bundler wraps", () => {
  const output = code(`export let name = "tab"`, { format: "module" });
  // The bundler owns the `function ($exports, $require, $tab) { … }` wrapper,
  // so the codegen output is a bare module body with getter exports.
  assert.doesNotMatch(output, /^function \(\$exports/);
  assert.match(output, /^let name = "tab";/);
  assert.match(output, /Object\.defineProperty\(\$exports, "name", \{ get: function \(\) \{ return name; \}, enumerable: true \}\);/);
});

test("reports unknown components with a suggestion", () => {
  assert.throws(
    () => code(`do Counter(step) { view { <p>{step}</p> } }
view { <Countr step={1} /> }`),
    (error) => error instanceof TabError && /Unknown component 'Countr'/.test(error.message) && /did you mean 'Counter'/.test(error.help ?? ""),
  );
});

test("props are read-only inside a component", () => {
  assert.throws(
    () => code(`do Row(item) {
  do rename() { item = "x" }
  view { <p>{item}</p> }
}`),
    /props are read-only/,
  );
});

test("state cannot live inside a plain function", () => {
  assert.throws(
    () => code("do helper() {\n  state hidden = 1\n  return hidden\n}"),
    /must be declared at the top level or directly inside a component/,
  );
});

test("duplicate declarations are reported", () => {
  assert.throws(() => code("let a = 1\nlet a = 2"), /'a' is already declared/);
});

test("source maps point generated lines back at .tab lines", () => {
  const result = compile(`state count = 0
view { <p>{count}</p> }`, { filename: "main.tab" });
  const lines = result.code.split("\n");
  const entry = result.mappings.find((mapping) => mapping.line === 2);
  assert.ok(entry, "the view line has a mapping");
  assert.equal(entry.source, "main.tab");
  assert.ok(lines[entry.generatedLine - 1] !== undefined);
});

test("import paths must be relative", () => {
  assert.throws(() => code(`import { x } from "lodash"`), /must start with '\.\/' or '\.\.\/'/);
});
