import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/codegen.js";
import { TabError, closest, didYouMean, excerpt, formatError, report } from "../src/diagnose.js";

test("closest picks a near match and ignores distant names", () => {
  assert.equal(closest("cuont", ["count", "user"]), "count");
  assert.equal(closest("nmae", ["name"]), "name");
  assert.equal(closest("totally-different", ["count"]), null);
  assert.equal(didYouMean("cuont", ["count", "user"]), "did you mean 'count'?");
});

test("excerpt draws a caret under the column", () => {
  const frame = excerpt("let a = 1\nlet b = = 2\n", 2, 9, 1);
  assert.match(frame, /2 \| let b = = 2/);
  assert.match(frame, /\^/);
  const caretLine = frame.split("\n")[2];
  assert.equal(caretLine.indexOf("^"), " | ".length + 1 + 8, "caret sits under the 9th column");
});

test("formatError prints the header, location, excerpt and help", () => {
  const error = new TabError("Unknown component 'Countr'", {
    filename: "src/main.tab",
    line: 3,
    column: 8,
    length: 6,
    help: "did you mean 'Counter'?",
  });
  const source = `do Counter(step) { view { <p>{step}</p> } }
view {
  <Countr step={1} />
}`;
  const text = formatError(error, source, { color: false });
  assert.match(text, /^error: Unknown component 'Countr'/);
  assert.match(text, /--> src\/main\.tab:3:8/);
  assert.match(text, /3 \|   <Countr step=\{1\} \/>/);
  assert.match(text, /\^{6}/);
  assert.match(text, /= help: did you mean 'Counter'\?/);
});

test("formatError works without a source", () => {
  const error = new TabError("Boom", { filename: "x.tab", line: 1, column: 1 });
  assert.match(formatError(error, null, { color: false }), /error: Boom/);
});

test("report prints a stack for non-Tab errors", () => {
  assert.match(report(new Error("plain failure"), null, { color: false }), /plain failure/);
});

test("parse errors carry the file position of the offending token", () => {
  let caught = null;
  try {
    compile(`state count = 0\nview {\n  <p>{count}</p>\n  <span>ok</span>\n}\nlet x = )`, { filename: "src/app.tab" });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof TabError);
  assert.equal(caught.filename, "src/app.tab");
  assert.equal(caught.line, 6);
  assert.equal(caught.column, 9);
});

test("view errors point inside the markup", () => {
  assert.throws(
    () => compile(`view {\n  <div>\n    <p>{count}</p>\n  </span>\n}`, { filename: "v.tab" }),
    (error) => error instanceof TabError && error.line === 4 && /Expected '<\/div>'/.test(error.message),
  );
});

test("malformed interpolation reports the brace position", () => {
  assert.throws(
    () => compile(`let text = "hello {name"`, { filename: "s.tab" }),
    (error) => error instanceof TabError && /Unclosed interpolation in string/.test(error.message) && error.line === 1,
  );
});

test("unknown names suggest the closest declared name", () => {
  let caught = null;
  try {
    compile(`do Header(title) { view { <h1>{title}</h1> } }\nview { <Headr title="x" /> }`, { filename: "m.tab" });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof TabError);
  assert.match(caught.help, /did you mean 'Header'/);
});

test("errors include the tip for legacy keywords", () => {
  assert.throws(
    () => compile("fn work() { return 1 }"),
    (error) => /use 'do'/.test(error.help ?? ""),
  );
});
