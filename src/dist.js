// `tab dist` — build the browser distribution: one file, no dependencies.
//
// The bundle is assembled from the same modules the CLI runs: the compiler
// (lexer, parser, view, codegen, diagnostics), the runtime, its stdlib and the
// UI tag table. Each module becomes a function in a registry, imports become
// `$require` calls, and the result installs `window.Tab`.
//
// Only relative imports are allowed; anything that needs Node (`node:fs`,
// `path`, …) fails the build instead of shipping a broken file.
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { toPosix } from "./compiler.js";
import { transformModule } from "./bundler.js";
import { TabError } from "./diagnose.js";

export const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const ENTRY_FILE = "src/browser.js";
export const DEFAULT_OUT = path.join("dist", "tab.js");

/** Read the version from package.json so the bundle and the package agree. */
export async function packageVersion(root = REPO_ROOT) {
  const text = await readFile(path.join(root, "package.json"), "utf8");
  return JSON.parse(text).version;
}

const IMPORT_PATTERN = /^[ \t]*(?:import|export)\b[^;\n]*?from\s+"([^"]+)"/gm;

/** Every module reachable from the entry, dependencies first, in file order. */
export async function collectModules(root = REPO_ROOT, entry = ENTRY_FILE) {
  const seen = new Set();
  const order = [];

  const visit = async (relativePath, importer) => {
    const file = path.resolve(root, relativePath);
    if (seen.has(file)) return;
    seen.add(file);
    let source;
    try {
      source = await readFile(file, "utf8");
    } catch (error) {
      throw new TabError(`Cannot read ${toPosix(path.relative(root, file))} for the browser build`, {
        filename: importer ?? "tab dist",
        line: 1,
        column: 1,
        help: error.code === "ENOENT" ? "the file moved or was renamed" : error.message,
      });
    }
    const specifiers = [...source.matchAll(IMPORT_PATTERN)].map((match) => match[1]);
    for (const specifier of specifiers) {
      if (!specifier.startsWith(".")) {
        throw new TabError(`The browser build cannot import '${specifier}'`, {
          filename: toPosix(path.relative(root, file)),
          line: lineOfMatch(source, specifier),
          column: 1,
          help: "only relative imports are bundled: Node modules are not available in a browser",
        });
      }
      const target = toPosix(path.relative(root, path.resolve(path.dirname(file), specifier)));
      await visit(target, toPosix(path.relative(root, file)));
    }
    order.push({ path: file, id: moduleId(root, file), source });
  };

  await visit(entry, null);
  return order;
}

function lineOfMatch(source, specifier) {
  const index = source.indexOf(`"${specifier}"`);
  if (index < 0) return 1;
  return source.slice(0, index).split("\n").length;
}

/** The version the browser entry claims, so the banner and `Tab.version` agree. */
export function declaredBrowserVersion(source) {
  return /export const VERSION = "([^"]+)"/.exec(String(source))?.[1] ?? null;
}

function moduleId(root, file) {
  const relative = toPosix(path.relative(root, file)).replace(/\.js$/, "");
  return `tab:${relative.replace(/^src\//, "").replace(/^runtime\//, "")}`;
}

function indent(text) {
  return text
    .replace(/\n+$/, "")
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n");
}

/**
 * Assemble the bundle text. Deterministic: same sources and version produce
 * byte-identical output, with no timestamps or absolute paths.
 */
export async function buildBundle(root = REPO_ROOT) {
  const version = await packageVersion(root);
  const modules = await collectModules(root);
  const byPath = new Map(modules.map((module) => [module.path, module]));

  const resolveFor = (file) => (specifier) => {
    const target = path.resolve(path.dirname(file), specifier);
    const found = byPath.get(target);
    if (!found) {
      throw new TabError(`Cannot bundle '${specifier}'`, {
        filename: toPosix(path.relative(root, file)),
        line: 1,
        column: 1,
        help: "the import is outside the modules collected from src/browser.js",
      });
    }
    return found.id;
  };

  const browserModule = modules.find((module) => module.id === "tab:browser");
  const declared = browserModule ? declaredBrowserVersion(browserModule.source) : null;
  if (declared && declared !== version) {
    throw new TabError(`The browser build would be version ${version} but src/browser.js says ${declared}`, {
      filename: "src/browser.js",
      line: 1,
      column: 1,
      help: "keep VERSION in src/browser.js and version in package.json in step",
    });
  }

  const converted = modules.map((module) => ({
    id: module.id,
    code: transformModule(module.source, { resolve: resolveFor(module.path), filename: toPosix(path.relative(root, module.path)) }),
  }));

  const lines = [];
  const push = (text) => {
    for (const line of text.split("\n")) lines.push(line);
  };
  push(`// Tab ${version} — the browser build, from the real compiler, runtime, stdlib`);
  push("// and UI tags. Generated by `tab dist`; do not edit by hand.");
  push("(function (root) {");
  push('  "use strict";');
  push("  var $modules = {};");
  push("  var $cache = {};");
  push("  var $runtime = {};");
  push("  function $require(id) {");
  push("    if ($cache[id]) return $cache[id].exports;");
  push("    var factory = $modules[id];");
  push("    if (!factory) throw new Error('Tab build is missing module: ' + id);");
  push("    var module = { exports: {} };");
  push("    $cache[id] = module;");
  push("    factory(module.exports, $require, $runtime);");
  push("    return module.exports;");
  push("  }");
  for (const module of converted) {
    push(`  $modules[${JSON.stringify(module.id)}] = function ($exports, $require, $tab) {`);
    push(indent(module.code));
    push("  };");
  }
  push('  Object.assign($runtime, $require("tab:runtime"));');
  push('  root.Tab = $require("tab:browser").api;');
  push('})(typeof globalThis !== "undefined" ? globalThis : this);');

  const code = `${lines.join("\n")}\n`;
  return { code, version, modules: converted.map((module) => module.id) };
}

/**
 * Check the written file is the bundle we meant to write: non-empty, has the
 * entry point, contains the compiler/runtime/stdlib/UI tags, and has no
 * leftover `import`/`export` or Node dependencies.
 */
export function validateBundle(code, { version, modules = null } = {}) {
  const problems = [];
  const bytes = Buffer.byteLength(code);
  if (bytes === 0) problems.push("the file is empty");
  if (!code.startsWith("// Tab ")) problems.push("it does not start with the Tab banner");
  if (version && !code.startsWith(`// Tab ${version} `)) problems.push(`it is not marked as version ${version}`);
  if (!code.includes('root.Tab = $require("tab:browser")')) problems.push("the Tab entry point is not exported");
  for (const id of ["tab:browser", "tab:codegen", "tab:runtime", "tab:stdlib", "tab:ui"]) {
    if (!code.includes(`$modules["${id}"]`)) problems.push(`the ${id} module is missing`);
  }
  if (modules) {
    for (const id of modules) if (!code.includes(`$modules["${id}"]`)) problems.push(`the ${id} module is missing`);
  }
  if (/^[ \t]*(?:import|export)\s/m.test(code)) problems.push("it still contains import/export statements");
  if (/\brequire\(\s*["'](?:node:|fs|path|url|os|zlib)/.test(code)) problems.push("it requires a Node module");
  // `process` may only appear behind a `typeof process` guard (diagnostics use
  // it to decide whether to colour output).
  for (const line of code.split("\n")) {
    if (/\bprocess\.(env|argv|cwd|exit|platform|stdout|stderr|versions|nextTick|version)\b/.test(line) && !/typeof process/.test(line)) {
      problems.push("it reads process without a `typeof process` guard");
      break;
    }
  }
  if (problems.length) {
    throw new TabError(`The browser build failed validation: ${problems.join("; ")}`, {
      filename: "dist/tab.js",
      line: 1,
      column: 1,
      help: "run `tab dist` again and check that src/browser.js, runtime/ and src/ are unchanged",
    });
  }
  return true;
}

/**
 * Build `dist/tab.js` and measure the result. `onStep` receives progress
 * messages, which the CLI prints.
 */
export async function buildDist(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const startedAt = Date.now();
  const step = options.onStep ?? (() => {});
  const outFile = path.resolve(options.outFile ?? path.join(process.cwd(), DEFAULT_OUT));

  step("compiling the browser entry", 1);
  const bundle = await buildBundle(root);

  step(`bundling ${bundle.modules.length} modules (compiler, runtime, stdlib, UI tags)`, 2);

  step(`writing ${toPosix(path.relative(process.cwd(), outFile))}`, 3);
  const target = toPosix(path.relative(process.cwd(), outFile));
  try {
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, bundle.code, "utf8");
  } catch (error) {
    throw new TabError(`Cannot write the browser build to ${target}`, {
      filename: target,
      line: 1,
      column: 1,
      help: error.code === "ENOTDIR" || error.code === "EACCES" ? "choose a writable file path with --out" : error.message,
    });
  }

  step("verifying the written file", 4);
  const stats = await stat(outFile);
  if (!stats.isFile() || stats.size === 0) {
    throw new TabError("The browser build wrote an empty file", {
      filename: toPosix(path.relative(process.cwd(), outFile)),
      line: 1,
      column: 1,
      help: "check that the dist directory is writable",
    });
  }
  const written = await readFile(outFile, "utf8");
  validateBundle(written, { version: bundle.version, modules: bundle.modules });
  const raw = Buffer.byteLength(written);
  const gzip = gzipSync(written, { level: 9 }).length;

  return {
    outFile,
    version: bundle.version,
    modules: bundle.modules,
    raw,
    gzip,
    durationMs: Date.now() - startedAt,
    code: written,
  };
}

/** `1.4 kB`, `101 kB` — the sizes `tab dist` prints. */
export function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1000 * 1000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / (1000 * 1000)).toFixed(2)} MB`;
}
