import { Parser } from "./parser.js";

function templateText(text) {
  return text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
}

function collectState(program) {
  return new Set(program.body.filter((node) => node.type === "State").map((node) => node.name));
}

function collectLocals(body, names = new Set()) {
  for (const node of body) {
    if (node.type === "Let" || node.type === "State" || node.type === "Function") names.add(node.name);
    if (node.type === "If") {
      collectLocals(node.consequent, names);
      if (Array.isArray(node.alternate)) collectLocals(node.alternate, names);
    }
    if (node.type === "While") collectLocals(node.body, names);
  }
  return names;
}

function matchingBrace(text, start, fail) {
  let depth = 1;
  let quote = null;
  let escaped = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  fail("Unclosed interpolation");
}

function expressionParser(raw, token, offset, end, filename) {
  const before = raw.slice(0, offset);
  const lines = before.split("\n");
  const line = token.bodyLine + lines.length - 1;
  const column = lines.length === 1 ? token.bodyColumn + before.length : lines.at(-1).length + 1;
  return Parser.expression(raw.slice(offset, end), filename, line, column);
}

function compileView(token, stateNames, filename, emitExpr) {
  const raw = token.value;
  const events = [];
  const attributeSlots = [];
  const chunks = [];
  let text = "";
  const flush = () => {
    if (text) chunks.push(templateText(text));
    text = "";
  };
  const fail = (message) => {
    throw new Error(`${filename}:${token.bodyLine}:${token.bodyColumn}: ${message}`);
  };
  const expressionAt = (open) => {
    const close = matchingBrace(raw, open, fail);
    const expression = expressionParser(raw, token, open + 1, close, filename);
    return { code: emitExpr(expression, stateNames, new Set()), close };
  };

  for (let index = 0; index < raw.length;) {
    if (raw[index] === "<" && /[A-Za-z/!]/.test(raw[index + 1] ?? "")) {
      flush();
      let end = index + 1;
      let quote = null;
      let escaped = false;
      let depth = 0;
      while (end < raw.length) {
        const char = raw[end];
        if (quote) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === quote) quote = null;
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === "{") {
          depth += 1;
        } else if (char === "}") {
          depth -= 1;
        } else if (char === ">" && depth === 0) {
          break;
        }
        end += 1;
      }
      if (end >= raw.length) fail("Unclosed HTML tag");
      const sourceTag = raw.slice(index, end + 1);
      if (/^<\/|^<!/.test(sourceTag)) {
        text += sourceTag;
      } else {
        const parsed = compileOpeningTag(sourceTag, index, (event, handler) => {
          const id = events.length;
          events.push({ id, event, handler });
          return id;
        }, expressionAt, (code) => {
          const id = attributeSlots.length;
          attributeSlots.push(code);
          return `TABDYNAMIC${id}SLOT`;
        });
        text += parsed;
      }
      index = end + 1;
      continue;
    }
    if (raw[index] === "{") {
      flush();
      const { code, close } = expressionAt(index);
      chunks.push(`\${${code}}`);
      index = close + 1;
      continue;
    }
    text += raw[index];
    index += 1;
  }
  flush();
  let markup = chunks.join("");
  attributeSlots.forEach((code, id) => {
    markup = markup.replaceAll(`TABDYNAMIC${id}SLOT`, `\${${code}}`);
  });
  return {
    html: `$tab_html\`${markup}\``,
    events: `[${events.map(({ id, event, handler }) => `{ id: ${id}, event: ${JSON.stringify(event)}, handler: ${handler} }`).join(", ")}]`,
  };
}

function compileOpeningTag(tag, baseOffset, addEvent, expressionAt, addSlot) {
  const nameEnd = tag.search(/\s|\/?>/);
  const name = tag.slice(1, nameEnd < 0 ? -1 : nameEnd);
  let result = `<${name}`;
  let index = nameEnd < 0 ? tag.length - 1 : nameEnd + 1;
  const end = tag.length - 1;
  const eventIds = [];
  while (index < end) {
    while (/\s/.test(tag[index] ?? "")) index += 1;
    if (index >= end || tag[index] === "/") break;
    const attrStart = index;
    while (index < end && !/[\s=/>]/.test(tag[index])) index += 1;
    const attrName = tag.slice(attrStart, index);
    if (!attrName) break;
    while (/\s/.test(tag[index] ?? "")) index += 1;
    if (tag[index] !== "=") {
      result += ` ${attrName}`;
      continue;
    }
    index += 1;
    while (/\s/.test(tag[index] ?? "")) index += 1;
    if (tag[index] === "{" && attrName.startsWith("on:")) {
      const close = matchingBrace(tag, index, () => { throw new Error("Unclosed event handler"); });
      const handler = expressionAt(baseOffset + index).code;
      eventIds.push(addEvent(attrName.slice(3), handler));
      index = close + 1;
      continue;
    }
    result += ` ${attrName}=`;
    if (tag[index] === "{") {
      const close = matchingBrace(tag, index, () => { throw new Error("Unclosed attribute expression"); });
      result += `"${addSlot(expressionAt(baseOffset + index).code)}"`;
      index = close + 1;
    } else if (tag[index] === '"' || tag[index] === "'") {
      const quote = tag[index++];
      const start = index;
      while (index < end && tag[index] !== quote) index += 1;
      result += `"${tag.slice(start, index).replaceAll('"', "&quot;")}"`;
      index += 1;
    } else {
      const start = index;
      while (index < end && !/[\s>]/.test(tag[index])) index += 1;
      result += `"${tag.slice(start, index)}"`;
    }
  }
  for (const id of eventIds) result += ` data-tab-event-${id}=""`;
  if (tag.slice(0, -1).trimEnd().endsWith("/")) result += " /";
  return `${result}>`;
}

function stringExpression(value, node, stateNames, locals, filename) {
  const parts = [];
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf("{", cursor);
    if (open < 0) break;
    let close;
    try {
      close = matchingBrace(value, open, () => { throw new Error("Unclosed string interpolation"); });
    } catch {
      cursor = open + 1;
      continue;
    }
    if (open > cursor) parts.push(templateText(value.slice(cursor, open)));
    const parsed = Parser.expression(value.slice(open + 1, close), filename, node.token.line, node.token.column + open);
    parts.push(`\${${emitExpression(parsed, stateNames, locals, filename)}}`);
    cursor = close + 1;
  }
  if (cursor < value.length) parts.push(templateText(value.slice(cursor)));
  return parts.length === 0 ? JSON.stringify(value) : `\`${parts.join("")}\``;
}

function emitExpression(node, stateNames, locals, filename) {
  switch (node.type) {
    case "Number": return node.value;
    case "Literal": return node.value;
    case "String": return stringExpression(node.value, node, stateNames, locals, filename);
    case "Identifier":
      if (node.name === "each") return "$tab_each";
      return stateNames.has(node.name) && !locals.has(node.name) ? `$tab_${node.name}.get()` : node.name;
    case "Array": return `[${node.items.map((item) => emitExpression(item, stateNames, locals, filename)).join(", ")}]`;
    case "Object": return `{ ${node.properties.map(({ key, quoted, value }) => `${quoted || !/^[A-Za-z_$][\w$]*$/.test(key) ? JSON.stringify(key) : key}: ${emitExpression(value, stateNames, locals, filename)}`).join(", ")} }`;
    case "Unary": return `(${node.operator}${emitExpression(node.value, stateNames, locals, filename)})`;
    case "Binary": return `(${emitExpression(node.left, stateNames, locals, filename)} ${node.operator} ${emitExpression(node.right, stateNames, locals, filename)})`;
    case "Assign": {
      if (node.left.type === "Identifier" && stateNames.has(node.left.name) && !locals.has(node.left.name)) {
        const state = `$tab_${node.left.name}`;
        const rhs = emitExpression(node.right, stateNames, locals, filename);
        if (node.operator === "=") return `${state}.set(${rhs})`;
        return `${state}.set(${state}.get() ${node.operator[0]} ${rhs})`;
      }
      return `(${emitExpression(node.left, stateNames, locals, filename)} ${node.operator} ${emitExpression(node.right, stateNames, locals, filename)})`;
    }
    case "Member": return `${emitExpression(node.object, stateNames, locals, filename)}${node.computed ? `[${emitExpression(node.property, stateNames, locals, filename)}]` : `.${node.property}`}`;
    case "Call": return `${emitExpression(node.callee, stateNames, locals, filename)}(${node.args.map((arg) => emitExpression(arg, stateNames, locals, filename)).join(", ")})`;
    case "FunctionExpression": {
      const nestedLocals = new Set([...locals, ...node.params, ...collectLocals(node.body)]);
      return `function${node.name ? ` ${node.name}` : ""}(${node.params.join(", ")}) ${emitBlock(node.body, stateNames, nestedLocals, filename)}`;
    }
    default: throw new Error(`Unsupported expression node: ${node.type}`);
  }
}

function emitBlock(body, stateNames, locals, filename) {
  return `{\n${body.map((node) => emitStatement(node, stateNames, locals, filename, false)).join("\n")}\n}`;
}

function emitStatement(node, stateNames, locals, filename, topLevel) {
  switch (node.type) {
    case "Let":
      return `${node.exported && topLevel ? "export " : ""}let ${node.name} = ${emitExpression(node.init, stateNames, locals, filename)};`;
    case "State":
      return `${node.exported && topLevel ? "export " : ""}const $tab_${node.name} = $tab_state(${emitExpression(node.init, stateNames, locals, filename)});`;
    case "Function": {
      const functionLocals = new Set([...node.params, ...collectLocals(node.body)]);
      return `${node.exported && topLevel ? "export " : ""}function ${node.name}(${node.params.join(", ")}) ${emitBlock(node.body, stateNames, functionLocals, filename)}`;
    }
    case "Import":
      return `import { ${node.names.map(({ imported, local }) => imported === local ? imported : `${imported} as ${local}`).join(", ")} } from ${JSON.stringify(node.source.replace(/\.tab$/, ".js"))};`;
    case "ReExport":
      return `export { ${node.names.map(({ local, exported }) => local === exported ? local : `${local} as ${exported}`).join(", ")} } from ${JSON.stringify(node.source.replace(/\.tab$/, ".js"))};`;
    case "ExportList":
      return `export { ${node.names.map(({ local, exported }) => local === exported ? local : `${local} as ${exported}`).join(", ")} };`;
    case "ExpressionStatement":
      return `${emitExpression(node.expression, stateNames, locals, filename)};`;
    case "Return":
      return `return${node.value ? ` ${emitExpression(node.value, stateNames, locals, filename)}` : ""};`;
    case "If":
      return `if (${emitExpression(node.test, stateNames, locals, filename)}) ${emitBlock(node.consequent, stateNames, locals, filename)}${node.alternate ? ` else ${Array.isArray(node.alternate) ? emitBlock(node.alternate, stateNames, locals, filename) : emitStatement(node.alternate, stateNames, locals, filename, false)}` : ""}`;
    case "While":
      return `while (${emitExpression(node.test, stateNames, locals, filename)}) ${emitBlock(node.body, stateNames, locals, filename)}`;
    case "View": {
      const compiled = compileView(node.token, stateNames, filename, (expr, states, scope) => emitExpression(expr, states, scope, filename));
      const handlers = compiled.events.replaceAll("\n", " ");
      return `$tab_mount(() => ${compiled.html}, ${handlers});`;
    }
    default: throw new Error(`Unsupported statement node: ${node.type}`);
  }
}

export function compile(source, options = {}) {
  const filename = options.filename ?? "<input>";
  const runtimePath = options.runtimePath ?? "./runtime.js";
  const program = new Parser(source, filename).program();
  const stateNames = collectState(program);
  const imports = `$tab_state, $tab_mount, $tab_html, $tab_each`;
  const body = program.body.map((node) => emitStatement(node, stateNames, new Set(), filename, true)).join("\n");
  const generated = `import { state as $tab_state, mount as $tab_mount, html as $tab_html, each as $tab_each } from ${JSON.stringify(runtimePath)};\n\n${body}\n`;
  return { code: generated, imports: program.body.filter((node) => node.type === "Import").map((node) => node.source), ast: program, helpers: imports };
}
