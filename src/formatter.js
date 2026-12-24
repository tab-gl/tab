// `tab fmt` — a formatting pass over the AST.
//
// The style is deliberately boring and always the same: two-space indents, one
// statement per line, a blank line between top-level declarations, attributes
// on one line when they fit and one per line when they do not. Every function
// here returns *relative* lines (no leading indentation); nesting adds one
// indent, which keeps the output stable and idempotent.
import { parse } from "./parser.js";
import { UI_VOID_TAGS } from "../runtime/ui.js";

const INDENT = "  ";
const WIDTH = 92;
// `col` and `link` are UI tags in Tab (a layout column, an anchor), so they are
// not in this list even though HTML treats them as void.
const VOID_TAGS = new Set([
  "area", "base", "br", "embed", "hr", "img", "input", "meta",
  "param", "source", "track", "wbr",
  ...UI_VOID_TAGS,
]);

// Comment cursor shared by the statement printers during one `format()` call.
let pendingComments = [];
let commentCursor = 0;

function takeCommentsBefore(line) {
  const taken = [];
  while (commentCursor < pendingComments.length && pendingComments[commentCursor].line < line) {
    taken.push(renderComment(pendingComments[commentCursor]));
    commentCursor += 1;
  }
  return taken;
}

const PRECEDENCE = {
  "??": 2,
  "||": 3,
  "&&": 4,
  "|": 5,
  "^": 6,
  "&": 7,
  "==": 8, "!=": 8, "===": 8, "!==": 8,
  "<": 9, ">": 9, "<=": 9, ">=": 9,
  "+": 11, "-": 11,
  "*": 12, "/": 12, "%": 12,
  "**": 13,
};

const indent = (lines) => lines.filter((line) => line !== "").map((line) => `${INDENT}${line}`);

function escapeString(text) {
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")
    .replaceAll("{", "\\{");
}

// --------------------------------------------------------------------- types

export function formatType(node) {
  if (!node) return "";
  if (node.kind === "union") return node.parts.map((part) => formatType(part)).join(" | ");
  if (node.kind === "object") {
    if (!node.fields.length) return "{}";
    return `{ ${node.fields.map((field) => `${field.name}: ${formatType(field.type)}`).join(", ")} }`;
  }
  if (node.name === "array" && node.args.length === 1) return `array<${formatType(node.args[0])}>`;
  return node.name;
}

function formatParameters(params) {
  return params
    .map((param) => {
      let text = param.name;
      if (param.annotation) text += `: ${formatType(param.annotation)}`;
      if (param.default) text += ` = ${formatExpression(param.default)}`;
      return text;
    })
    .join(", ");
}

// --------------------------------------------------------------- expressions

export function formatExpression(node, parentPrecedence = 0) {
  const wrap = (text, precedence) => (precedence < parentPrecedence ? `(${text})` : text);
  switch (node.type) {
    case "Number":
      return node.raw ?? String(node.value);
    case "Literal":
      return node.value === null ? "null" : String(node.value);
    case "String":
      if (!node.parts.length) return '""';
      return `"${node.parts
        .map((part) => (part.type === "text" ? escapeString(part.value) : `{${formatExpression(part.value)}}`))
        .join("")}"`;
    case "Identifier":
      return node.name;
    case "Array":
      if (!node.items.length) return "[]";
      return `[${node.items.map((item) => (item.type === "Spread" ? `...${formatExpression(item.value)}` : formatExpression(item))).join(", ")}]`;
    case "Object": {
      if (!node.properties.length) return "{}";
      const inner = node.properties
        .map((property) => {
          if (property.type === "spread") return `...${formatExpression(property.value)}`;
          if (property.shorthand) return property.key;
          const key = /^[A-Za-z_$][\w$]*$/.test(property.key) ? property.key : JSON.stringify(property.key);
          return `${key}: ${formatExpression(property.value)}`;
        })
        .join(", ");
      return `{ ${inner} }`;
    }
    case "Unary":
      return wrap(`${node.operator}${formatExpression(node.value, 14)}`, 14);
    case "Update":
      return node.prefix ? `${node.operator}${formatExpression(node.target, 14)}` : `${formatExpression(node.target, 14)}${node.operator}`;
    case "Binary": {
      const precedence = PRECEDENCE[node.operator] ?? 8;
      const left = formatExpression(node.left, precedence);
      const right = formatExpression(node.right, precedence + 1);
      return wrap(`${left} ${node.operator} ${right}`, precedence);
    }
    case "Conditional": {
      const text = `${formatExpression(node.test, 2)} ? ${formatExpression(node.consequent)} : ${formatExpression(node.alternate)}`;
      return wrap(text, 1);
    }
    case "Assign":
      return wrap(`${formatExpression(node.target, 2)} ${node.operator} ${formatExpression(node.value, 1)}`, 1);
    case "Member": {
      const object = formatExpression(node.object, 15);
      if (node.computed) return `${object}${node.optional ? "?." : ""}[${formatExpression(node.property)}]`;
      return `${object}${node.optional ? "?." : "."}${node.property}`;
    }
    case "Call":
      return `${formatExpression(node.callee, 15)}(${node.args.map((arg) => formatExpression(arg)).join(", ")})`;
    case "FunctionExpression":
      return formatFunctionLiteral(node);
    default:
      return "";
  }
}

function formatFunctionLiteral(node) {
  const head = `do(${formatParameters(node.params)})`;
  // A one-statement body stays on the attribute line when it is short enough.
  if (node.body.length === 1) {
    const [only] = node.body;
    const simple = !["If", "While", "For", "View", "Function"].includes(only.type);
    if (simple) {
      const lines = statementLines(only);
      if (lines.length === 1) {
        const inline = `${head} { ${lines[0]} }`;
        if (inline.length <= 72) return inline;
      }
    }
  }
  const lines = statementBody(node.body);
  if (!lines.length) return `${head} {}`;
  return `${head} {\n${indent(lines).join("\n")}\n}`;
}

// ------------------------------------------------------------------- markup

function formatAttribute(attribute) {
  if (attribute.value.kind === "none") return attribute.name;
  if (attribute.value.kind === "static") return `${attribute.name}="${attribute.value.value.replaceAll('"', "&quot;")}"`;
  return `${attribute.name}={${formatExpression(attribute.value.node)}}`;
}

function attributeLines(node) {
  return [
    ...node.attributes.map((attribute) => formatAttribute(attribute)),
    ...node.events.map((event) => `on:${event.name}={${formatExpression(event.handler)}}`),
  ];
}

/** Attributes as arrays of lines: a lambda value needs more than one line. */
function attributeLineGroups(node) {
  return attributeLines(node).map((attribute) => attribute.split("\n"));
}

const isMultiline = (groups) => groups.some((group) => group.length > 1);

/** Lay attributes out under the tag name, keeping multi-line ones aligned. */
function spreadAttributeLines(groups) {
  return groups.flatMap((group) => group.map((line, index) => (index === 0 ? `${INDENT}${line}` : `${INDENT}${line}`)));
}

/** Render a subtree on one line, or null when it contains a block construct. */
function inlineMarkup(nodes) {
  let text = "";
  for (const node of nodes) {
    if (node.type === "Text") {
      text += node.value.replaceAll("<", "&lt;");
      continue;
    }
    if (node.type === "Expr") {
      text += `{${formatExpression(node.node)}}`;
      continue;
    }
    if (node.type === "Element") {
      const attributes = attributeLines(node).map((attribute) => ` ${attribute}`).join("");
      if (!node.isComponent && VOID_TAGS.has(node.tag.toLowerCase())) {
        text += `<${node.tag}${attributes}>`;
        continue;
      }
      if (node.selfClosing) {
        text += `<${node.tag}${attributes} />`;
        continue;
      }
      const inner = inlineMarkup(node.children);
      if (inner == null) return null;
      text += `<${node.tag}${attributes}>${inner}</${node.tag}>`;
      continue;
    }
    return null;
  }
  return text;
}

/** Relative lines for a list of markup nodes (no leading indentation). */
function markupLines(nodes) {
  const lines = [];
  for (const node of nodes) lines.push(...markupNodeLines(node));
  return lines;
}

function markupNodeLines(node) {
  switch (node.type) {
    case "Text":
      return node.value.split("\n").map((line) => line.replaceAll("<", "&lt;"));
    case "Expr":
      return [`{${formatExpression(node.node)}}`];
    case "Comment":
      return [node.mustache ? `{${node.text}}` : node.text];
    case "If":
      return ifMarkupLines(node);
    case "For": {
      const header = `{for (${node.name}${node.index ? `, ${node.index}` : ""} of ${formatExpression(node.iterable)})${node.key ? ` key={${formatExpression(node.key)}}` : ""} {`;
      const inner = markupLines(node.children);
      return inner.length ? [header, ...indent(inner), "}}"] : [header, "}}"];
    }
    case "Element": {
      const groups = attributeLineGroups(node);
      const isVoid = !node.isComponent && VOID_TAGS.has(node.tag.toLowerCase());
      const head = `<${node.tag}${groups.map((group) => ` ${group[0]}`).join("")}>`;
      // Spell the attributes out one per line when the head is long or when one
      // of the values itself needs several lines.
      const useSpread = isMultiline(groups) || head.length > WIDTH;
      const spread = [`<${node.tag}`, ...spreadAttributeLines(groups)];

      if (isVoid) return useSpread ? [...spread, ">"] : [head];
      if (node.selfClosing) return useSpread ? [...spread, "/>"] : [`${head.slice(0, -1)} />`];

      const close = `</${node.tag}>`;
      const hasBlockChild = node.children.some((child) => child.type === "If" || child.type === "For" || child.type === "Comment");
      const hasInlineChild = node.children.some((child) => child.type === "Text" || child.type === "Expr");

      // Text and interpolations stay on one line with their element: moving
      // them onto separate lines would change the rendered text.
      if (!hasBlockChild && (hasInlineChild || node.children.length === 0)) {
        const inner = inlineMarkup(node.children) ?? "";
        if (!useSpread) return [`${head}${inner}${close}`];
        return [...spread.slice(0, -1), `${spread.at(-1)}>${inner}${close}`];
      }
      if (!useSpread) return [head, ...indent(markupLines(node.children)), close];
      return [...spread, ">", ...indent(markupLines(node.children)), close];
    }
    default:
      return [];
  }
}

function ifMarkupLines(node) {
  const lines = [];
  let current = node;
  let head = `{if (${formatExpression(current.test)}) {`;
  for (;;) {
    lines.push(head);
    const body = markupLines(current.consequent);
    if (body.length) lines.push(...indent(body));
    const alternate = current.alternate;
    const elseIf = Array.isArray(alternate) && alternate.length === 1 && alternate[0].type === "If" ? alternate[0] : null;
    if (elseIf) {
      current = elseIf;
      head = `} else if (${formatExpression(current.test)}) {`;
      continue;
    }
    if (alternate && Array.isArray(alternate) && alternate.length) {
      lines.push("} else {");
      lines.push(...indent(markupLines(alternate)));
      break;
    }
    if (alternate && !Array.isArray(alternate)) {
      current = alternate;
      head = `} else if (${formatExpression(current.test)}) {`;
      continue;
    }
    break;
  }
  lines.push("}}");
  return lines;
}

// ---------------------------------------------------------------- statements

function statementBody(body) {
  const lines = [];
  for (const node of body) {
    lines.push(...takeCommentsBefore(node.line));
    lines.push(...statementLines(node));
  }
  return lines;
}

function statementLines(node) {
  switch (node.type) {
    case "Import":
      return [formatImport(node)];
    case "ExportList":
      return [`export { ${exportNames(node)} }`];
    case "ReExport":
      return [`export { ${exportNames(node)} } from ${JSON.stringify(node.source)}`];
    case "Let":
    case "State": {
      const keyword = node.type === "State" ? "state" : "let";
      const annotation = node.annotation ? `: ${formatType(node.annotation)}` : "";
      const prefix = node.exported ? "export " : "";
      return [`${prefix}${keyword} ${node.name}${annotation} = ${formatExpression(node.init)}`];
    }
    case "Function":
      return functionLines(node);
    case "View": {
      const inner = markupLines(node.template.children);
      return inner.length ? ["view {", ...indent(inner), "}"] : ["view {}"];
    }
    case "If":
      return ifStatementLines(node);
    case "While":
      return withBlock(`while (${formatExpression(node.test)})`, node.body);
    case "For":
      return withBlock(`for (${node.index ? `${node.index}, ` : ""}${node.name} of ${formatExpression(node.iterable)})`, node.body);
    case "Return":
      return [node.value ? `return ${formatExpression(node.value)}` : "return"];
    case "Break":
      return ["break"];
    case "Continue":
      return ["continue"];
    case "ExpressionStatement":
      return [formatExpression(node.expression)];
    default:
      return [];
  }
}

function formatImport(node) {
  const target = JSON.stringify(node.source);
  if (node.namespace) return `import * as ${node.namespace} from ${target}`;
  if (!node.names.length) return `import ${target}`;
  const names = node.names.map(({ imported, local }) => (imported === local ? imported : `${imported} as ${local}`)).join(", ");
  return `import { ${names} } from ${target}`;
}

function exportNames(node) {
  return node.names.map(({ local, exported }) => (local === exported ? local : `${local} as ${exported}`)).join(", ");
}

function withBlock(head, body) {
  const inner = statementBody(body);
  if (!inner.length) return [`${head} {}`];
  return [`${head} {`, ...indent(inner), "}"];
}

function functionLines(node) {
  const prefix = node.exported ? "export " : "";
  const head = `${prefix}do ${node.name}(${formatParameters(node.params)})${node.returnType ? `: ${formatType(node.returnType)}` : ""}`;
  const inner = statementBody(node.body);
  if (!inner.length) return [`${head} {}`];
  return [`${head} {`, ...indent(inner), "}"];
}

function ifStatementLines(node) {
  const lines = [];
  let current = node;
  let head = `if (${formatExpression(current.test)})`;
  for (;;) {
    lines.push(`${head} {`);
    lines.push(...indent(statementBody(current.consequent)));
    const alternate = current.alternate;
    if (alternate && Array.isArray(alternate) && alternate.length) {
      lines.push("} else {");
      lines.push(...indent(statementBody(alternate)));
      break;
    }
    if (alternate && !Array.isArray(alternate)) {
      current = alternate;
      head = `} else if (${formatExpression(current.test)})`;
      continue;
    }
    break;
  }
  lines.push("}");
  return lines;
}

// -------------------------------------------------------------------- driver

/**
 * Format Tab source. Returns the formatted source with a trailing newline.
 */
export function format(source, options = {}) {
  const filename = options.filename ?? "<input>";
  const program = parse(source, filename);
  pendingComments = (program.comments ?? []).slice().sort((a, b) => a.line - b.line || a.column - b.column);
  commentCursor = 0;

  const chunks = [];
  program.body.forEach((node, index) => {
    const leading = takeCommentsBefore(node.line);
    if (leading.length) chunks.push(...leading);
    const previous = program.body[index - 1];
    // Imports and plain declarations read as groups, so they stay together;
    // everything else gets a blank line above it.
    const groupable = (type) => type === "Import" || type === "State" || type === "Let";
    const grouped =
      previous && groupable(previous.type) && groupable(node.type) && (previous.type === "Import") === (node.type === "Import");
    if (index > 0 && !grouped) chunks.push("");
    chunks.push(...statementLines(node));
  });
  chunks.push(...pendingComments.slice(commentCursor).map(renderComment));

  // Squash trailing blank lines, then join with exactly one blank line between
  // top-level statements (and none between adjacent imports).
  const output = [];
  for (const line of chunks) {
    if (line === "" && output.at(-1) === "") continue;
    output.push(line);
  }
  while (output.at(-1) === "") output.pop();
  return `${output.join("\n")}\n`;
}

function renderComment(comment) {
  if (comment.kind === "line") {
    const text = comment.text.trimEnd();
    return text.trimStart().startsWith("//") ? text : `// ${text}`.trimEnd();
  }
  return `/*${comment.text}*/`;
}
