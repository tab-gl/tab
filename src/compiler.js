// Module graph + file compilation.
//
// A Tab project is just a folder of `.tab` files. This module resolves import
// specifiers, loads the graph once (following each file's imports), and turns
// each file into JavaScript. Cycles are reported with the path that caused
// them instead of failing later at runtime.
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { compile } from "./codegen.js";
import { TabError } from "./diagnose.js";
import { SourceMapBuilder } from "./sourcemap.js";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUNTIME_FILE = path.join(REPO_ROOT, "runtime", "runtime.js");

export function toPosix(value) {
  return String(value).split(path.sep).join("/");
}

export function relativeId(root, filename) {
  const relative = toPosix(path.relative(root, filename));
  return relative.startsWith(".") ? toPosix(filename) : relative;
}

async function exists(filename) {
  return stat(filename).then(() => true, () => false);
}

/** Resolve an import specifier, accepting `./x`, `./x.tab` and `./x.js`. */
export async function resolveSpecifier(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [];
  if (base.endsWith(".tab")) candidates.push(base);
  else if (base.endsWith(".js")) candidates.push(base.replace(/\.js$/, ".tab"), base);
  else candidates.push(`${base}.tab`, path.join(base, "main.tab"), `${base}.js`);
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  throw new TabError(`Cannot find file '${specifier}'`, {
    filename: fromFile,
    line: 1,
    column: 1,
    help: `looked for ${candidates.map((candidate) => `'${toPosix(path.relative(process.cwd(), candidate))}'`).join(" and ")}`,
  });
}

/**
 * Load the module graph for an entry file.
 * Returns modules in dependency order (dependencies first) plus a map by path.
 */
export async function loadGraph(entry, options = {}) {
  const root = path.resolve(options.root ?? path.dirname(path.resolve(entry)));
  const modules = new Map();
  const order = [];
  const visiting = [];

  async function visit(filename) {
    const absolute = path.resolve(filename);
    if (modules.has(absolute)) return modules.get(absolute);
    const cycleAt = visiting.indexOf(absolute);
    if (cycleAt >= 0) {
      const cycle = [...visiting.slice(cycleAt), absolute].map((item) => relativeId(root, item));
      throw new TabError(`Circular import: ${cycle.join(" → ")}`, {
        filename: relativeId(root, absolute),
        line: 1,
        column: 1,
        help: "move the shared code into its own file so the cycle can be broken",
      });
    }
    visiting.push(absolute);
    const source = await readFile(absolute, "utf8");
    const module = { path: absolute, id: relativeId(root, absolute), source, deps: [] };
    const parsed = parseImports(source, module.id);
    for (const specifier of parsed) {
      const dependencyPath = await resolveSpecifier(absolute, specifier);
      module.deps.push(dependencyPath);
      await visit(dependencyPath);
    }
    visiting.pop();
    modules.set(absolute, module);
    order.push(module);
    return module;
  }

  await visit(entry);
  return { root, entry: path.resolve(entry), modules, order };
}

/** Cheap import scan used for graph loading before full compilation. */
export function parseImports(source, filename) {
  const specifiers = [];
  const pattern = /(?:^|\n)\s*(?:export\s+)?(?:import|export)\s+(?:[^'"]*?\bfrom\s*)?["']([^"']+)["']/g;
  let match;
  while ((match = pattern.exec(source))) {
    if (!specifiers.includes(match[1])) specifiers.push(match[1]);
  }
  return specifiers;
}

/**
 * Compile one source string for a file inside `root`.
 * Keeps `filename` relative so diagnostics read `src/main.tab:4:7`.
 */
export function compileSource(source, { filename, root = path.dirname(filename), runtimePath, format = "esm", mount = "#app", moduleId: givenId = null, ssr = false }) {
  const moduleId = givenId ?? relativeId(root, path.resolve(filename));
  return compile(source, {
    filename: moduleId,
    moduleId,
    runtimePath,
    format,
    mount,
    ssr,
  });
}

/**
 * Compile a whole project graph into `outDir`, mirroring the source layout.
 * Used by tests and by the bundler; the runtime is imported by absolute URL so
 * the output can be imported straight from Node or served from anywhere.
 */
export async function compileProject(entry, options = {}) {
  const root = path.resolve(options.root ?? path.dirname(path.resolve(entry)));
  const outDir = path.resolve(options.outDir);
  const graph = await loadGraph(entry, { root });
  const runtimePath = options.runtimePath ?? pathToFileURL(RUNTIME_FILE).href;
  const outputs = [];
  for (const module of graph.order) {
    const result = compileSource(module.source, { filename: module.path, root, runtimePath, format: options.format ?? "esm", mount: options.mount });
    const relative = toPosix(path.relative(root, module.path)).replace(/\.tab$/, ".js");
    const output = path.resolve(outDir, relative);
    await mkdir(path.dirname(output), { recursive: true });
    let code = result.code;
    if (options.sourceMaps !== false) {
      const builder = new SourceMapBuilder();
      builder.addAll(result.mappings.map((mapping) => ({ ...mapping, sourceContent: module.source })));
      code += `\n//# sourceMappingURL=${builder.toDataURL({ file: path.basename(output) })}\n`;
    }
    await writeFile(output, code, "utf8");
    outputs.push({ module, output, relative, code: result.code });
  }
  const entryRelative = toPosix(path.relative(root, path.resolve(entry))).replace(/\.tab$/, ".js");
  return { root, outDir, graph, outputs, entryOutput: path.resolve(outDir, entryRelative) };
}
