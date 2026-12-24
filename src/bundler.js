// `tab build` — turn a project into one JavaScript file and one HTML page.
//
// Every module (the .tab files plus the runtime and its stdlib) becomes a small
// function in a registry, so names from different files can never collide. The
// bundle is a plain script: no imports, no build step, no dependencies.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { compileSource, loadGraph, relativeId, toPosix, RUNTIME_FILE, REPO_ROOT } from "./compiler.js";
import { SourceMapBuilder } from "./sourcemap.js";
import { TabError } from "./diagnose.js";

const STDLIB_FILE = path.join(REPO_ROOT, "runtime", "stdlib.js");
const UI_FILE = path.join(REPO_ROOT, "runtime", "ui.js");
const RUNTIME_ID = "tab:runtime";
const STDLIB_ID = "tab:stdlib";
const UI_ID = "tab:ui";

/**
 * Convert a small, predictable subset of ESM (the subset our runtime uses)
 * into a module-function body: `import` becomes `$require`, `export` becomes a
 * getter on `$exports`, so bindings stay live.
 */
export function transformModule(source, { resolve, filename = "<js>" }) {
  const exportNames = [];
  let body = source;

  body = body.replace(/^[ \t]*import\s+(\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}]*\})?\s*(?:from\s+)?"([^"]+)"\s*;?[ \t]*$/gm, (match, clause, specifier) => {
    const target = JSON.stringify(resolve(specifier));
    if (!clause) return `$require(${target});`;
    if (clause.startsWith("*")) {
      return `const ${clause.replace(/^\*\s+as\s+/, "")} = $require(${target});`;
    }
    const bindings = clause
      .slice(1, -1)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [imported, local] = part.split(/\s+as\s+/);
        return local ? `${imported}: ${local}` : imported;
      });
    return `const { ${bindings.join(", ")} } = $require(${target});`;
  });

  body = body.replace(/^[ \t]*export\s+\*\s+from\s+"([^"]+)"\s*;?[ \t]*$/gm, (match, specifier) => {
    return `Object.assign($exports, $require(${JSON.stringify(resolve(specifier))}));`;
  });

  body = body.replace(/^([ \t]*)export\s+(async\s+)?(function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm, (match, indent, asyncKeyword, kind, name) => {
    exportNames.push(name);
    return `${indent}${asyncKeyword ?? ""}${kind} ${name}`;
  });

  body = body.replace(/^[ \t]*export\s*\{([^}]*)\}\s*(?:from\s+"([^"]+)")?\s*;?[ \t]*$/gm, (match, names, specifier) => {
    const entries = names
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [local, exported] = part.split(/\s+as\s+/);
        return { local, exported: exported ?? local };
      });
    if (specifier) {
      return `const $re = $require(${JSON.stringify(resolve(specifier))});\n${entries
        .map(({ local, exported }) => `Object.defineProperty($exports, ${JSON.stringify(exported)}, { get: function () { return $re.${local}; }, enumerable: true });`)
        .join("\n")}`;
    }
    // The getters below are the whole export: do not also queue these names
    // for the `exportNames` pass, or the property would be defined twice.
    return entries
      .map(({ local, exported }) => `Object.defineProperty($exports, ${JSON.stringify(exported)}, { get: function () { return ${local}; }, enumerable: true });`)
      .join("\n");
  });

  if (/^\s*(import|export)\s/m.test(body)) {
    throw new TabError(`Could not bundle ${filename}: unsupported module syntax`, {
      filename,
      line: 1,
      column: 1,
      help: "bundling understands import/export declarations only; check for export default or dynamic import()",
    });
  }

  const getters = exportNames
    .map((name) => `Object.defineProperty($exports, ${JSON.stringify(name)}, { get: function () { return ${name}; }, enumerable: true });`)
    .join("\n");

  const lines = body.replace(/\n+$/, "").split("\n");
  return `${lines.map((line) => (line ? `  ${line}` : line)).join("\n")}\n${getters ? `${getters.replace(/^/gm, "  ")}\n` : ""}`;
}

function indentBlock(text) {
  return text
    .replace(/\n+$/, "")
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n");
}

/**
 * Bundle an entry file.
 * Returns the JavaScript, the HTML page and the combined source map.
 */
export async function bundle(entry, options = {}) {
  const root = path.resolve(options.root ?? path.dirname(path.resolve(entry)));
  const graph = await loadGraph(entry, { root });
  const byId = new Map();
  const modules = [];

  for (const module of graph.order) {
    const id = module.id;
    byId.set(module.path, id);
    const result = compileSource(module.source, {
      filename: module.path,
      root,
      format: "module",
      mount: options.mount ?? "#app",
    });
    modules.push({
      id,
      code: result.code,
      mappings: result.mappings.map((mapping) => ({ ...mapping, source: id })),
      source: module.source,
      path: module.path,
      specifiers: result.imports,
    });
  }

  const resolveFor = (fromFile) => (specifier) => {
    const absolute = path.resolve(path.dirname(fromFile), specifier);
    if (absolute === RUNTIME_FILE) return RUNTIME_ID;
    if (absolute === STDLIB_FILE) return STDLIB_ID;
    if (absolute === UI_FILE) return UI_ID;
    const tab = absolute.replace(/\.js$/, ".tab");
    if (byId.has(tab)) return byId.get(tab);
    if (byId.has(absolute)) return byId.get(absolute);
    throw new TabError(`Cannot bundle '${specifier}'`, {
      filename: relativeId(root, fromFile),
      line: 1,
      column: 1,
      help: "only imports of .tab files in this project and the Tab runtime are bundled",
    });
  };

  // Rewrite `$require("./counter.js")` to the bundle's module ids.
  for (const module of modules) {
    const resolve = resolveFor(module.path);
    module.code = module.code.replace(/\$require\("([^"]+)"\)/g, (match, specifier) => `$require(${JSON.stringify(resolve(specifier))})`);
  }

  // Runtime + stdlib, wrapped the same way as Tab modules.
  const stdlibSource = await readFile(STDLIB_FILE, "utf8");
  const runtimeSource = await readFile(RUNTIME_FILE, "utf8");
  const runtimeModule = {
    id: RUNTIME_ID,
    code: transformModule(runtimeSource, { resolve: resolveFor(RUNTIME_FILE), filename: "runtime/runtime.js" }),
    mappings: [],
    source: runtimeSource,
  };
  const uiSource = await readFile(UI_FILE, "utf8");
  const uiModule = {
    id: UI_ID,
    code: transformModule(uiSource, { resolve: resolveFor(UI_FILE), filename: "runtime/ui.js" }),
    mappings: [],
    source: uiSource,
  };
  const stdlibModule = {
    id: STDLIB_ID,
    code: transformModule(stdlibSource, { resolve: resolveFor(STDLIB_FILE), filename: "runtime/stdlib.js" }),
    mappings: [],
    source: stdlibSource,
  };

  const order = [...modules, stdlibModule, uiModule, runtimeModule];
  const lines = [];
  const push = (text) => {
    for (const line of text.split("\n")) lines.push(line);
  };
  push("// Generated by Tab. Do not edit: build again with `tab build`.");
  push("(function () {");
  push('  "use strict";');
  push("  const $modules = {};");
  push("  const $cache = {};");
  push("  function $require(id) {");
  push("    if ($cache[id]) return $cache[id].exports;");
  push("    const factory = $modules[id];");
  push("    if (!factory) throw new Error('Tab bundle is missing module: ' + id);");
  push("    const module = { exports: {} };");
  push("    $cache[id] = module;");
  push("    factory(module.exports, $require, $runtime);");
  push("    return module.exports;");
  push("  }");
  push("  const $runtime = {};");

  const builder = new SourceMapBuilder();
  const fileSources = new SourceMapBuilder();
  for (const module of order) {
    const wrapperLine = lines.length + 1;
    push(`  $modules[${JSON.stringify(module.id)}] = function ($exports, $require, $tab) {`);
    push(indentBlock(module.code));
    push("  };");
    for (const mapping of module.mappings) {
      builder.add({
        generatedLine: mapping.generatedLine + wrapperLine,
        generatedColumn: mapping.generatedColumn + 2,
        source: module.id,
        line: mapping.line,
        column: mapping.column,
        sourceContent: module.source,
      });
    }
    fileSources.sourceIndex(module.id, module.source);
  }

  // The runtime namespace has to exist before any Tab module runs.
  push(`  Object.assign($runtime, $require(${JSON.stringify(RUNTIME_ID)}));`);
  push(`  $require(${JSON.stringify(modules.at(-1).id)});`);
  push("})();");

  let js = `${lines.join("\n")}\n`;
  let map = null;
  if (options.sourceMap !== false) {
    map = builder.build({ file: options.fileName ?? "app.js" });
    js += `//# sourceMappingURL=${options.mapName ?? "app.js.map"}\n`;
  }

  const html = renderHTML({
    title: options.title ?? (path.basename(path.dirname(path.resolve(entry))) || "Tab app"),
    script: options.fileName ?? "app.js",
    css: options.css ?? null,
  });

  return { js, html, map, modules: order.map((module) => module.id), root };
}

export function renderHTML({ title = "Tab app", script = "app.js", css = null }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHTML(title)}</title>${css ? `\n    <link rel="stylesheet" href="${escapeHTML(css)}" />` : ""}
  </head>
  <body>
    <div id="app"></div>
    <script src="${escapeHTML(script)}"></script>
  </body>
</html>
`;
}

function escapeHTML(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Bundle to disk: `<outDir>/app.js`, `<outDir>/app.js.map` and `<outDir>/index.html`. */
export async function buildToDisk(entry, options = {}) {
  const outDir = path.resolve(options.outDir ?? path.join(path.dirname(path.resolve(entry)), "dist"));
  const fileName = options.fileName ?? "app.js";
  const result = await bundle(entry, { ...options, fileName, mapName: `${fileName}.map` });
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, fileName), result.js, "utf8");
  if (result.map) await writeFile(path.join(outDir, `${fileName}.map`), JSON.stringify(result.map), "utf8");
  await writeFile(path.join(outDir, "index.html"), result.html, "utf8");
  return { ...result, outDir, files: [path.join(outDir, fileName), path.join(outDir, "index.html")] };
}

export { toPosix };
