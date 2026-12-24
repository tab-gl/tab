import test from "node:test";
import assert from "node:assert/strict";
import { Lexer, decodeString, KEYWORDS } from "../src/lexer.js";
import { TabError } from "../src/diagnose.js";

const values = (source) => new Lexer(source).tokenize().filter((token) => token.type !== "newline" && token.type !== "eof").map((token) => token.value);
const types = (source) => new Lexer(source).tokenize().filter((token) => token.type !== "newline").map((token) => token.type);

test("lexes the keyword set", () => {
  for (const keyword of ["let", "state", "do", "view", "if", "else", "while", "return", "break", "continue", "import", "export"]) {
    assert.ok(KEYWORDS.has(keyword), `${keyword} should be a keyword`);
  }
  assert.ok(!KEYWORDS.has("fn"), "'fn' is gone in favour of 'do'");
  assert.deepEqual(types("do counter()"), ["keyword", "identifier", "punctuation", "punctuation", "eof"]);
});

test("tracks line and column for every token", () => {
  const tokens = new Lexer("let a = 1\nlet b = 2").tokenize();
  const b = tokens.find((token) => token.value === "b");
  assert.equal(b.line, 2);
  assert.equal(b.column, 5);
});

test("keeps strings raw so interpolation can be parsed later", () => {
  const [token] = new Lexer('"hello {name}"').tokenize();
  assert.equal(token.type, "string");
  assert.equal(token.value, "hello {name}");
  assert.equal(decodeString(token.value), "hello {name}");
  assert.equal(decodeString("a\\nb"), "a\nb");
  assert.equal(decodeString("say \\\"hi\\\""), 'say "hi"');
});

test("captures a view block as raw markup with a start position", () => {
  const lexer = new Lexer("view {\n  <p>hi</p>\n}\nlet x = 1");
  const view = lexer.next();
  assert.equal(view.value, "view");
  const template = lexer.readTemplate(view);
  assert.equal(template.raw.trim(), "<p>hi</p>");
  assert.equal(template.bodyLine, 1, "raw markup starts right after the opening brace");
  assert.equal(template.bodyColumn, 7, "the column just past `view {`");
  let token = lexer.next();
  while (token.type === "newline") token = lexer.next();
  assert.equal(token.value, "let", "lexing resumes after the closing brace");
});

test("view capture matches nested braces and skips strings", () => {
  const lexer = new Lexer('view { <p>{if (x) { "}" }}</p> }');
  const template = lexer.readTemplate(lexer.next());
  assert.equal(template.raw.trim(), '<p>{if (x) { "}" }}</p>');
});

test("skips line and block comments", () => {
  assert.deepEqual(values("1 // comment\n2"), ["1", "2"]);
  assert.deepEqual(values("1 /* inline */ 2"), ["1", "2"]);
  const tokens = new Lexer("/* a\nb */ 3").tokenize();
  assert.ok(tokens.some((token) => token.type === "newline"), "a multi-line comment keeps the line break");
});

test("supports the operator set including nullish, optional and spread", () => {
  assert.deepEqual(values("a ?? b ?. c ... d"), ["a", "??", "b", "?.", "c", "...", "d"]);
  assert.deepEqual(values("a === b !== c <= d"), ["a", "===", "b", "!==", "c", "<=", "d"]);
});

test("reports unclosed strings and views with positions", () => {
  assert.throws(
    () => new Lexer('"oops', "bad.tab").tokenize(),
    (error) => error instanceof TabError && error.line === 1 && error.column === 1 && /Unclosed string/.test(error.message),
  );
  const lexer = new Lexer("view { <p>", "bad.tab");
  assert.throws(() => lexer.readTemplate(lexer.next()), /Unclosed view block/);
});

test("numbers can have decimals and exponents", () => {
  assert.deepEqual(values("1 2.5 3e2 0.5"), ["1", "2.5", "3e2", "0.5"]);
});

test("an apostrophe in markup text is not a string", () => {
  const lexer = new Lexer("view { <p>It's a test</p> }");
  const template = lexer.readTemplate(lexer.next());
  assert.equal(template.raw.trim(), "<p>It's a test</p>");
});

test("quotes around a mustache stay text, not an unclosed string", () => {
  const lexer = new Lexer('view { <text>said "{name}"</text> }');
  const template = lexer.readTemplate(lexer.next());
  assert.equal(template.raw.trim(), '<text>said "{name}"</text>');
});

test("an attribute string still ends at its closing quote", () => {
  const lexer = new Lexer('view { <field placeholder="a {b}" /> }');
  const template = lexer.readTemplate(lexer.next());
  assert.equal(template.raw.trim(), '<field placeholder="a {b}" />');
});

test("markup text keeps URLs and angle brackets", () => {
  const lexer = new Lexer("view { <p>See https://example.com for a < b</p> }");
  const template = lexer.readTemplate(lexer.next());
  assert.equal(template.raw.trim(), "<p>See https://example.com for a < b</p>");
});
