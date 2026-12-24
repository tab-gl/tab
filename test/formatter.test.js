import test from "node:test";
import assert from "node:assert/strict";
import { format, formatExpression } from "../src/formatter.js";
import { parse } from "../src/parser.js";

const strip = (value) => {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      if (["line", "column", "length", "raw", "filename", "source", "comments"].includes(key)) continue;
      if (key === "value" && value.type === "String") continue; // raw source text differs
      out[key] = strip(inner);
    }
    return out;
  }
  return value;
};

const sameAst = (a, b) => assert.deepEqual(strip(parse(a, "a.tab")), strip(parse(b, "a.tab")));

test("formats a messy file into the canonical style", () => {
  const source = `state   count=0
do add(){count=count+1}
view{<button on:click={add}>{count}</button>}`;
  assert.equal(
    format(source),
    `state count = 0

do add() {
  count = count + 1
}

view {
  <button on:click={add}>{count}</button>
}
`,
  );
});

test("formatting is idempotent", () => {
  const source = `import {a} from "./a.tab"
export do Card(title, kind = "note") {
state open=true
do toggle(){open=!open}
view{
<section class={kind}>
<h2>{title}</h2>
{if (open) {<p>open</p>} else if (count > 1) {<p>many</p>} else {<p>closed</p>}}
{for (item of items) key={item.id} {<li>{item.text}</li>}}
</section>
}
}
view{<main><Card title="Hi"/></main>}`;
  const once = format(source);
  assert.equal(format(once), once);
  sameAst(source, once);
});

test("keeps line and block comments attached to declarations", () => {
  const source = `// the counter
state count = 0
/* block
   note */
do add() {
  // inside
  count = count + 1
}`;
  const formatted = format(source);
  assert.match(formatted, /^\/\/ the counter\nstate count = 0/);
  assert.match(formatted, /\/\* block\n\s+note \*\//);
  assert.match(formatted, /\/\/ inside\n {2}count = count \+ 1/);
  assert.equal(format(formatted), formatted);
});

test("keeps comments that live inside markup", () => {
  const source = `view {
  <div>
    {/* a note about the list */}
    <ul>
      {for (item of items) {
        // each item
        <li>{item}</li>
      }}
    </ul>
  </div>
}`;
  const formatted = format(source);
  assert.match(formatted, /\{\/\* a note about the list \*\/\}/);
  assert.match(formatted, /\/\/ each item/);
  sameAst(source, formatted);
});

test("strings keep their interpolation and escape braces", () => {
  const formatted = format(`let a = "hello {name} and {count + 1}"`);
  assert.equal(formatted, `let a = "hello {name} and {count + 1}"\n`);
  const literal = format(`let a = "100\\{literal\\}"`);
  assert.match(literal, /100\\\{literal\}/, "the opening brace stays escaped");
  sameAst(`let a = "100\\{literal\\}"`, literal);
});

test("object, array and expression shapes are stable", () => {
  for (const source of [
    "let a = { id: 1, done: false }",
    "let b = [1, 2, 3]",
    "let c = item?.name ?? \"none\"",
    "let d = ready ? \"yes\" : \"no\"",
    "let e = count > 1 && !busy",
    "let f = { ...todo, done: !todo.done }",
    "let g = items.filter(do(item) { return item.done })",
  ]) {
    const once = format(source).trim();
    assert.equal(format(`${once}\n`).trim(), once, `stable: ${source}`);
    sameAst(source, once);
  }
});

test("long attribute lists wrap one per line", () => {
  const source = `view {
  <button class="a-very-long-class-name" data-role="primary-action" title="Press this button to add one" on:click={add}>Add one</button>
}`;
  const formatted = format(source);
  assert.match(formatted, /<button\n\s+class="a-very-long-class-name"\n\s+data-role="primary-action"/);
  sameAst(source, formatted);
});

test("else-if chains format as else if, not nested blocks", () => {
  const formatted = format(`view { <div>{if (a) { <p>a</p> } else if (b) { <p>b</p> } else { <p>c</p> }}</div> }`);
  assert.match(formatted, /\} else if \(b\) \{/);
  sameAst(`view { <div>{if (a) { <p>a</p> } else if (b) { <p>b</p> } else { <p>c</p> }}</div> }`, formatted);
});

test("void elements stay unclosed and components self-close", () => {
  const formatted = format(`view { <form><input type="text" value={name}><br><img src="a.png"><Card title="x" /></form> }`);
  assert.match(formatted, /<input type="text" value=\{name\}>/);
  assert.match(formatted, /<br>/);
  assert.match(formatted, /<Card title="x" \/>/);
});

test("types are formatted", () => {
  const formatted = format(`state items:array<{id:number,text:string}>=[]`);
  assert.equal(formatted.trim(), "state items: array<{ id: number, text: string }> = []");
  const union = format(`do pick(value: string | number): string { return "x" }`);
  assert.match(union, /value: string \| number/);
});

test("formatExpression is exported for editors", () => {
  const ast = parse("let value = 1 + 2 * 3", "a.tab").body[0].init;
  assert.equal(formatExpression(ast), "1 + 2 * 3");
});

test("an empty view and empty function bodies format", () => {
  assert.equal(format("view {}").trim(), "view {}");
  assert.equal(format("do noop() {}").trim(), "do noop() {}");
});

test("exports and imports group without blank lines between them", () => {
  const source = `import { a } from "./a.tab"
import { b } from "./b.tab"
export let c = a + b`;
  assert.equal(
    format(source),
    `import { a } from "./a.tab"\nimport { b } from "./b.tab"\n\nexport let c = a + b\n`,
  );
});

test("statement else-if chains keep their braces", () => {
  const source = `do grade(score) {
  if (score > 90) {
    return "A"
  } else if (score > 80) {
    return "B"
  } else {
    return "C"
  }
}`;
  const output = format(source);
  assert.match(output, /\} else if \(score > 80\) \{/);
  assert.match(output, /^\}$/m);
  sameAst(source, output);
});

test("text and lambdas stay on the element's line", () => {
  const source = `view { <label class="field">Step <input value={step} on:input={do(event) { step = event.target.value }}></label> }`;
  const output = format(source);
  assert.equal(output, `view {\n  <label class="field">Step <input value={step} on:input={do(event) { step = event.target.value }}></label>\n}\n`);
});

test("a multi-line attribute value spreads the tag out", () => {
  const source = `view { <input on:input={do(event) { a = 1\nb = 2 }}> }`;
  const output = format(source);
  assert.equal(
    output,
    `view {\n  <input\n    on:input={do(event) {\n      a = 1\n      b = 2\n    }}\n  >\n}\n`,
  );
  assert.equal(format(output), output);
});

test("plain declarations are not split by blank lines", () => {
  const source = `import { a } from "./a.tab"\nstate x = 1\nstate y = 2\nlet z = 3\nview { <p>{x}</p> }`;
  const output = format(source);
  assert.match(output, /state x = 1\nstate y = 2\nlet z = 3\n\nview/);
});

test("apostrophes in text survive a round trip", () => {
  const source = `view { <p class="ok">Thanks, {name}! We'll reply to you.</p> }`;
  const output = format(source);
  assert.match(output, /We'll reply/);
  sameAst(source, output);
});
