// Template parser for `view { ... }` blocks.
//
// Markup is parsed separately from code because it has its own rules: tag
// names, attributes, `{expression}` holes, and the two block forms that make
// conditional content and lists readable:
//
//   {if (ready) { <p>Done</p> } else { <p>Loading…</p> }}
//   {for (item of items) key={item.id} { <li>{item.text}</li> }}
//
// Every node carries a real file position, so errors inside markup point at
// the original `.tab` line and column.
import { TabError } from "./diagnose.js";
// A namespace import, not `{ Parser }`: the parser and this template parser
// import each other, and a live namespace binding is what makes that cycle
// work (also when both are bundled into one file).
import * as parserModule from "./parser.js";
import { UI_VOID_TAGS } from "../runtime/ui.js";

const TAG_START = /[A-Za-z]/;
const TAG_NAME = /[A-Za-z][A-Za-z0-9._:-]*/;
const ATTRIBUTE_NAME = /[A-Za-z_:@$][A-Za-z0-9_:@$.-]*/;

// Tags that never have children, so `<input>` and `<br>` can stay unclosed.
// HTML void elements plus the UI tags that render one (`<field>`, `<pic>`, …),
// so `<field value={name}>` never asks for a closing tag.
//
// `<col>` and `<link>` are HTML void elements, but in Tab they are UI tags — a
// layout column and an anchor — so they take children like any other tag.
const VOID_TAGS = new Set([
  "area", "base", "br", "embed", "hr", "img", "input", "meta",
  "param", "source", "track", "wbr",
  ...UI_VOID_TAGS,
]);

// Events are written `on:click={save}`. The HTML spelling `onclick={save}` and
// `@click` are accepted for the same DOM events; `tab fmt` writes the `on:` form.
const DOM_EVENTS = new Set([
  "blur", "change", "click", "contextmenu", "dblclick", "dragstart", "drop",
  "ended", "error", "focus", "input", "keydown", "keypress", "keyup", "load",
  "mousedown", "mouseenter", "mouseleave", "mousemove", "mouseup", "pause",
  "play", "pointerdown", "pointerup", "reset", "resize", "scroll", "select",
  "submit", "timeupdate", "touchend", "touchstart", "wheel",
]);

function eventAttributeName(name) {
  if (name.startsWith("on:")) return name.slice(3);
  if (name.startsWith("@")) return name.slice(1);
  if (name.startsWith("on") && DOM_EVENTS.has(name.slice(2))) return name.slice(2);
  return null;
}

export function parseTemplate(captured, filename) {
  const parser = new TemplateParser(captured, filename);
  const children = trimEdges(parser.parseNodes(0));
  if (parser.offset < parser.text.length) {
    throw parser.error("Unexpected markup after the end of the view", parser.offset);
  }
  return { type: "Template", children, line: captured.line, column: captured.column };
}

class TemplateParser {
  constructor(captured, filename) {
    this.text = captured.raw;
    this.filename = filename;
    this.offset = 0;
    this.bodyLine = captured.bodyLine;
    this.bodyColumn = captured.bodyColumn;
    this.baseLine = captured.line;
    this.baseColumn = captured.column;
    this.lineStarts = [0];
    for (let index = 0; index < this.text.length; index += 1) {
      if (this.text[index] === "\n") this.lineStarts.push(index + 1);
    }
  }

  position(offset = this.offset) {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.lineStarts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    const line = this.bodyLine + low;
    const column = low === 0 ? this.bodyColumn + (offset - this.lineStarts[0]) : offset - this.lineStarts[low] + 1;
    return { line, column };
  }

  error(message, offset = this.offset, extra = {}) {
    const position = this.position(Math.min(offset, this.text.length));
    return new TabError(message, {
      filename: this.filename,
      line: position.line,
      column: position.column,
      ...extra,
    });
  }

  get current() {
    return this.text[this.offset];
  }

  startsWith(value, offset = this.offset) {
    return this.text.startsWith(value, offset);
  }

  skipWhitespace() {
    while (this.offset < this.text.length && /[ \t\r\n]/.test(this.text[this.offset])) this.offset += 1;
  }

  skipComments() {
    for (;;) {
      this.skipWhitespace();
      if (this.startsWith("//") && !this.inAttribute) {
        const end = this.text.indexOf("\n", this.offset);
        this.offset = end < 0 ? this.text.length : end + 1;
        continue;
      }
      if (this.startsWith("/*")) {
        const end = this.text.indexOf("*/", this.offset + 2);
        if (end < 0) throw this.error("Unclosed comment in view");
        this.offset = end + 2;
        continue;
      }
      if (this.startsWith("<!--")) {
        const end = this.text.indexOf("-->", this.offset + 4);
        if (end < 0) throw this.error("Unclosed HTML comment");
        this.offset = end + 3;
        continue;
      }
      return;
    }
  }

  parseNodes(depth) {
    const nodes = [];
    let text = "";
    let textStart = this.offset;
    const flush = () => {
      if (text) this.pushText(nodes, text, textStart);
      text = "";
    };
    for (;;) {
      if (this.offset >= this.text.length) {
        flush();
        return nodes;
      }
      const char = this.current;
      if (char === "}") {
        if (depth > 0) {
          flush();
          return nodes;
        }
        throw this.error("Unexpected '}' in view", this.offset, { help: "remove the stray '}' or add the opening '{'" });
      }
      if (char === "{") {
        flush();
        textStart = this.offset;
        const node = this.parseMustache(depth);
        if (node) nodes.push(node);
        textStart = this.offset;
        continue;
      }
      if (char === "<" && this.text[this.offset + 1] === "/") {
        flush();
        return nodes;
      }
      if (char === "/" && this.atLineStart() && (this.startsWith("//") || this.startsWith("/*"))) {
        flush();
        const comment = this.readMarkupComment();
        if (comment) nodes.push(comment);
        textStart = this.offset;
        continue;
      }
      if (char === "<" && (TAG_START.test(this.text[this.offset + 1] ?? "") || this.startsWith("<!--"))) {
        if (this.startsWith("<!--")) {
          flush();
          const start = this.offset;
          const comment = this.readMarkupComment();
          if (comment) nodes.push({ ...comment, html: true });
          textStart = this.offset;
          continue;
        }
        flush();
        nodes.push(this.parseElement(depth));
        textStart = this.offset;
        continue;
      }
      if (!text) textStart = this.offset;
      text += char;
      this.offset += 1;
    }
  }

  /** True when only whitespace precedes the cursor on this line. */
  atLineStart() {
    const lineStart = this.text.lastIndexOf("\n", this.offset - 1) + 1;
    return /^[ \t]*$/.test(this.text.slice(lineStart, this.offset));
  }

  readMarkupComment() {
    const start = this.position(this.offset);
    if (this.startsWith("<!--")) {
      const end = this.text.indexOf("-->", this.offset + 4);
      if (end < 0) throw this.error("Unclosed HTML comment");
      const text = this.text.slice(this.offset + 4, end).trim();
      this.offset = end + 3;
      return { type: "Comment", text, html: true, line: start.line, column: start.column };
    }
    if (this.startsWith("//")) {
      const end = this.text.indexOf("\n", this.offset);
      const text = this.text.slice(this.offset, end < 0 ? this.text.length : end);
      this.offset = end < 0 ? this.text.length : end;
      return { type: "Comment", text, line: start.line, column: start.column };
    }
    const end = this.text.indexOf("*/", this.offset + 2);
    if (end < 0) throw this.error("Unclosed comment in view");
    const text = `/*${this.text.slice(this.offset + 2, end)}*/`;
    this.offset = end + 2;
    return { type: "Comment", text, line: start.line, column: start.column };
  }

  pushText(nodes, value, start) {
    // Whitespace-only text that spans lines is just indentation between tags:
    // drop it. Inline spaces ("a {x} b") are kept.
    if (/^\s*$/.test(value) && value.includes("\n")) return;
    let collapsed = value.replace(/\s+/g, " ");
    if (/^\s*\n/.test(value)) collapsed = collapsed.replace(/^ /, "");
    if (/\n\s*$/.test(value)) collapsed = collapsed.replace(/ $/, "");
    if (collapsed === "") return;
    const position = this.position(start);
    nodes.push({ type: "Text", value: collapsed, line: position.line, column: position.column });
  }

  // ------------------------------------------------------------------ markup

  parseElement(depth) {
    const start = this.offset;
    const position = this.position(start);
    if (this.text[this.offset + 1] === "/") {
      throw this.error("Unexpected closing tag", start, { help: "remove the stray '</…>' or add an opening tag" });
    }
    this.offset += 1; // <
    const match = TAG_NAME.exec(this.text.slice(this.offset));
    if (!match) throw this.error("Expected a tag name after '<'", start);
    const tag = match[0];
    this.offset += tag.length;
    const attributes = [];
    const events = [];
    let selfClosing = false;
    for (;;) {
      this.skipComments();
      if (this.offset >= this.text.length) throw this.error(`Unclosed tag <${tag}>`, start, { help: `add '</${tag}>'` });
      if (this.startsWith("/>")) {
        this.offset += 2;
        selfClosing = true;
        break;
      }
      if (this.current === ">") {
        this.offset += 1;
        break;
      }
      const attributeStart = this.offset;
      const nameMatch = ATTRIBUTE_NAME.exec(this.text.slice(this.offset));
      if (!nameMatch) {
        throw this.error(`Expected an attribute name in <${tag}> but found '${this.current}'`, this.offset);
      }
      const name = nameMatch[0];
      this.offset += name.length;
      this.skipWhitespace();
      let value = null;
      if (this.current === "=") {
        this.offset += 1;
        this.skipWhitespace();
        value = this.parseAttributeValue(name, attributeStart);
      }
      const attributePosition = this.position(attributeStart);
      const eventName = eventAttributeName(name);
      if (eventName) {
        if (!value || value.kind !== "expr") {
          throw this.error(`Event '${name}' needs a handler, as in on:${eventName}={save}`, attributeStart, {
            help: "wrap the handler in braces: {name} or {do() { ... }}",
          });
        }
        events.push({ name: eventName, handler: value.node, line: attributePosition.line, column: attributePosition.column });
        continue;
      }
      attributes.push({ name, value: value ?? { kind: "none" }, line: attributePosition.line, column: attributePosition.column });
    }

    const isComponent = /^[A-Z]/.test(tag);
    if (selfClosing) {
      return { type: "Element", tag, attributes, events, children: [], selfClosing: true, isComponent, line: position.line, column: position.column, length: tag.length + 2 };
    }
    if (!isComponent && VOID_TAGS.has(tag.toLowerCase())) {
      const closing = new RegExp(`^\\s*</${tag}\\s*>`).exec(this.text.slice(this.offset));
      if (closing) this.offset += closing[0].length;
      return { type: "Element", tag, attributes, events, children: [], selfClosing: true, isComponent, line: position.line, column: position.column, length: tag.length + 2 };
    }

    const children = this.parseNodes(depth + 1);
    if (this.offset >= this.text.length || this.current === "}") {
      throw this.error(`Unclosed tag <${tag}>`, start, { help: `close the tag with </${tag}>` });
    }
    if (this.current !== "<" || this.text[this.offset + 1] !== "/") {
      const found = this.current === "{" ? "an unclosed '{'" : `'${this.current}'`;
      throw this.error(`Expected '</${tag}>' but found ${found}`, this.offset, { help: `close the tag: </${tag}>` });
    }
    this.offset += 2;
    const closingMatch = TAG_NAME.exec(this.text.slice(this.offset));
    const closing = closingMatch?.[0] ?? "";
    if (closing !== tag) {
      throw this.error(`Expected '</${tag}>' but found '</${closing}>'`, this.offset - 2, {
        help: `make the closing tag match the opening tag '<${tag}>'`,
      });
    }
    this.offset += closing.length;
    this.skipWhitespace();
    if (this.current !== ">") throw this.error(`Expected '>' to close </${tag}>`, this.offset);
    this.offset += 1;
    return { type: "Element", tag, attributes, events, children, selfClosing: false, isComponent, line: position.line, column: position.column, length: tag.length + 2 };
  }

  parseAttributeValue(name, attributeStart) {
    const char = this.current;
    if (char === '"' || char === "'") {
      const quote = char;
      this.offset += 1;
      let value = "";
      while (this.offset < this.text.length && this.current !== quote) {
        if (this.current === "\\") {
          this.offset += 1;
          value += this.text[this.offset] ?? "";
          this.offset += 1;
          continue;
        }
        value += this.current;
        this.offset += 1;
      }
      if (this.current !== quote) throw this.error(`Unclosed string in attribute '${name}'`, attributeStart);
      this.offset += 1;
      return { kind: "static", value };
    }
    if (char === "{") {
      this.offset += 1;
      const expressionStart = this.offset;
      const close = this.findClosingBrace(this.offset, attributeStart);
      const source = this.text.slice(expressionStart, close);
      this.offset = close + 1;
      const position = this.position(expressionStart);
      if (!source.trim()) throw this.error(`Attribute '${name}' has an empty expression`, expressionStart);
      const node = parserModule.Parser.expression(source, this.filename, position.line, position.column);
      return { kind: "expr", node, line: position.line, column: position.column };
    }
    const match = /[^\s>]+/.exec(this.text.slice(this.offset));
    if (!match) throw this.error(`Expected a value for attribute '${name}'`, attributeStart);
    this.offset += match[0].length;
    return { kind: "static", value: match[0] };
  }

  /** Index of the `}` matching an already-consumed `{`, skipping strings. */
  findClosingBrace(from, errorAt) {
    let depth = 1;
    let index = from;
    while (index < this.text.length) {
      const char = this.text[index];
      if (char === '"' || char === "'") {
        const quote = char;
        index += 1;
        while (index < this.text.length && this.text[index] !== quote) {
          if (this.text[index] === "\\") index += 1;
          index += 1;
        }
        index += 1;
        continue;
      }
      if (char === "{" ) depth += 1;
      if (char === "}") {
        depth -= 1;
        if (depth === 0) return index;
      }
      index += 1;
    }
    throw this.error("Unclosed '{' in the view", errorAt, { help: "add the missing '}'" });
  }

  // --------------------------------------------------------------- mustaches

  parseMustache(depth) {
    const start = this.offset;
    this.offset += 1; // {
    const comment = this.readMustacheComment();
    if (comment) {
      this.skipWhitespace();
      if (this.current !== "}") throw this.error("Expected '}' after a comment", start);
      this.offset += 1;
      return comment;
    }
    this.skipWhitespace();
    const word = /^[A-Za-z]+/.exec(this.text.slice(this.offset))?.[0];
    if (word === "if") return this.parseIf(start);
    if (word === "for") return this.parseFor(start);

    const expressionStart = this.offset;
    const close = this.findClosingBrace(this.offset, start);
    const source = this.text.slice(expressionStart, close);
    if (!source.trim()) throw this.error("Empty '{}' in the view", start, { help: "put an expression inside the braces" });
    const position = this.position(expressionStart);
    const node = parserModule.Parser.expression(source, this.filename, position.line, position.column);
    this.offset = close + 1;
    return { type: "Expr", node, line: position.line, column: position.column, length: Math.max(1, close - expressionStart) };
  }

  readMustacheComment() {
    const position = this.position(this.offset);
    if (this.startsWith("/*")) {
      const end = this.text.indexOf("*/", this.offset + 2);
      if (end < 0) throw this.error("Unclosed comment");
      const text = `/*${this.text.slice(this.offset + 2, end)}*/`;
      this.offset = end + 2;
      return { type: "Comment", text, mustache: true, line: position.line, column: position.column };
    }
    if (this.startsWith("//")) {
      const end = this.text.indexOf("\n", this.offset);
      const text = this.text.slice(this.offset, end < 0 ? this.text.length : end).trimEnd();
      this.offset = end < 0 ? this.text.length : end;
      return { type: "Comment", text, mustache: true, line: position.line, column: position.column };
    }
    return null;
  }

  parseIf(start) {
    const position = this.position(start);
    const branches = [];
    let alternate = null;
    for (;;) {
      this.skipWhitespace();
      if (!this.startsWith("if")) throw this.error("Expected 'if'");
      this.offset += 2;
      this.skipWhitespace();
      const parenthesized = this.current === "(";
      if (parenthesized) this.offset += 1;
      const testStart = this.offset;
      const closeParen = parenthesized ? this.findClosingParen(testStart) : this.findTemplateBraceOpen(testStart);
      const testSource = this.text.slice(testStart, closeParen);
      const testPosition = this.position(testStart);
      const test = parserModule.Parser.expression(testSource, this.filename, testPosition.line, testPosition.column);
      this.offset = closeParen + (parenthesized ? 1 : 0);
      this.skipWhitespace();
      if (this.current !== "{") throw this.error("Expected '{' to open the 'if' body");
      this.offset += 1;
      const consequent = trimEdges(this.parseNodes(1));
      if (this.current !== "}") throw this.error("Expected '}' to close the 'if' body");
      this.offset += 1;
      branches.push({ test, consequent, line: testPosition.line, column: testPosition.column });
      this.skipWhitespace();
      if (/^else\b/.test(this.text.slice(this.offset))) {
        this.offset += 4;
        this.skipWhitespace();
        if (/^if\b/.test(this.text.slice(this.offset))) continue;
        if (this.current !== "{") throw this.error("Expected '{' or 'if' after 'else'");
        this.offset += 1;
        alternate = trimEdges(this.parseNodes(1));
        if (this.current !== "}") throw this.error("Expected '}' to close the 'else' body");
        this.offset += 1;
      }
      break;
    }
    this.skipWhitespace();
    if (this.current !== "}") throw this.error("Expected '}' to close the '{if …}' block", start);
    this.offset += 1;
    return buildIf(branches, alternate, position, start);
  }

  findClosingParen(from) {
    let depth = 1;
    let index = from;
    while (index < this.text.length) {
      const char = this.text[index];
      if (char === '"' || char === "'") {
        const quote = char;
        index += 1;
        while (index < this.text.length && this.text[index] !== quote) {
          if (this.text[index] === "\\") index += 1;
          index += 1;
        }
        index += 1;
        continue;
      }
      if (char === "(") depth += 1;
      if (char === ")") {
        depth -= 1;
        if (depth === 0) return index;
      }
      index += 1;
    }
    throw this.error("Expected ')' to close the condition", from);
  }

  /** For `{if cond { ... }}` without parentheses: find the `{` opening the body. */
  findTemplateBraceOpen(from) {
    let index = from;
    while (index < this.text.length) {
      const char = this.text[index];
      if (char === '"' || char === "'") {
        const quote = char;
        index += 1;
        while (index < this.text.length && this.text[index] !== quote) {
          if (this.text[index] === "\\") index += 1;
          index += 1;
        }
        index += 1;
        continue;
      }
      if (char === "{" || char === "}") return index;
      index += 1;
    }
    throw this.error("Expected '{' to open the 'if' body", from);
  }

  parseFor(start) {
    const position = this.position(start);
    this.offset += 3; // for
    this.skipWhitespace();
    if (this.current !== "(") throw this.error("Expected '(' after 'for'", start, { help: "write `{for (item of items) { … }}`" });
    this.offset += 1;
    const closeParen = this.findClosingParen(this.offset);
    const header = this.text.slice(this.offset, closeParen);
    const headerPosition = this.position(this.offset);
    const match = /^\s*([A-Za-z_$][\w$]*)\s*(?:,\s*([A-Za-z_$][\w$]*)\s*)?(?:of|in)\s+([\s\S]+?)\s*$/.exec(header);
    if (!match) {
      throw this.error("Expected a loop like `for (item of items)`", this.offset, {
        help: "the shape is `for (name of collection)`, optionally `for (name, index of collection)`",
      });
    }
    const [, first, second, iterableSource] = match;
    let name = first;
    let index = null;
    if (second) {
      index = first;
      name = second;
    }
    const iterableOffset = this.offset + header.indexOf(iterableSource, header.indexOf("of") + 2);
    const iterablePosition = this.position(iterableOffset + (header.slice(header.indexOf("of") + 2).match(/^\s*/)?.[0].length ?? 0));
    const iterable = parserModule.Parser.expression(iterableSource, this.filename, iterablePosition.line, iterablePosition.column);
    this.offset = closeParen + 1;
    this.skipWhitespace();
    let key = null;
    if (/^key\b/.test(this.text.slice(this.offset))) {
      this.offset += 3;
      this.skipWhitespace();
      if (this.current !== "=") throw this.error("Expected '=' after 'key'");
      this.offset += 1;
      this.skipWhitespace();
      if (this.current !== "{") throw this.error("Expected '{expression}' after 'key='");
      this.offset += 1;
      const keyStart = this.offset;
      const keyEnd = this.findClosingBrace(keyStart, start);
      const keyPosition = this.position(keyStart);
      key = parserModule.Parser.expression(this.text.slice(keyStart, keyEnd), this.filename, keyPosition.line, keyPosition.column);
      this.offset = keyEnd + 1;
      this.skipWhitespace();
    }
    if (this.current !== "{") throw this.error("Expected '{' to open the loop body", start);
    this.offset += 1;
    const children = trimEdges(this.parseNodes(1));
    if (this.current !== "}") throw this.error("Expected '}' to close the loop body");
    this.offset += 1;
    this.skipWhitespace();
    if (this.current !== "}") throw this.error("Expected '}' to close the '{for …}' block", start);
    this.offset += 1;
    return { type: "For", name, index, iterable, key, children, line: position.line, column: position.column };
  }
}

/** Drop whitespace-only text at the edges of a block of markup. */
function trimEdges(children) {
  while (children.length && children[0].type === "Text" && /^\s*$/.test(children[0].value)) children.shift();
  while (children.length && children.at(-1).type === "Text" && /^\s*$/.test(children.at(-1).value)) children.pop();
  return children;
}

function buildIf(branches, alternate, position, start) {
  let node = null;
  for (let index = branches.length - 1; index >= 0; index -= 1) {
    node = {
      type: "If",
      test: branches[index].test,
      consequent: branches[index].consequent,
      alternate: node ? [node] : alternate,
      line: index === 0 ? position.line : branches[index].line,
      column: index === 0 ? position.column : branches[index].column,
    };
  }
  return node;
}
