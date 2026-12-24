// `tab test` — run `.tab` test files.
//
// A test file uses the language itself:
//
//   test("push returns a new list", do() {
//     assert(push([1], 2) == [1, 2] == false)   // …
//   })
//
// Files are compiled to a temp folder (so relative imports keep working) and
// imported with the test runtime, which adds `test`, `assert` and
// `assertEqual` to the normal runtime.
import { readdir, stat, mkdir, writeFile, rm, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { RUNTIME_FILE, REPO_ROOT, compileSource, loadGraph, toPosix } from "./compiler.js";
import { TabError, formatError } from "./diagnose.js";
import { SourceMapBuilder } from "./sourcemap.js";

const TEST_RUNTIME = path.join(REPO_ROOT, "runtime", "test-runtime.js");

/** Find `.tab` test files: `*.test.tab` anywhere under the given paths. */
export async function findTestFiles(targets = ["."]) {
  const found = [];
  const walk = async (target) => {
    const info = await stat(target).catch(() => null);
    if (!info) return;
    if (info.isFile()) {
      if (target.endsWith(".test.tab")) found.push(path.resolve(target));
      return;
    }
    for (const entry of await readdir(target, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist", ".tab"].includes(entry.name)) continue;
      const child = path.join(target, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.name.endsWith(".test.tab")) found.push(path.resolve(child));
    }
  };
  for (const target of targets) await walk(path.resolve(target));
  return found.sort();
}

/**
 * Compile and run test files.
 * Returns { files, results, passed, failed } where each result is
 * { file, name, passed, error, assertions }.
 */
export async function runTestFiles(files, options = {}) {
  const outRoot = await mkdtemp(path.join(os.tmpdir(), "tab-tests-"));
  const results = [];
  let counters = { passed: 0, failed: 0, assertions: 0 };
  const runtimePath = pathToFileURL(TEST_RUNTIME).href;

  try {
    for (const file of files) {
      const root = path.resolve(options.root ?? path.dirname(file));
      const graph = await loadGraph(file, { root });
      const outDir = path.join(outRoot, path.basename(path.dirname(file)) || "root", path.basename(file, ".tab"));
      let entryOutput = null;
      const compiled = [];
      try {
        for (const module of graph.order) {
          const result = compileSource(module.source, { filename: module.path, root, runtimePath, format: "esm" });
          const relative = toPosix(path.relative(root, module.path)).replace(/\.tab$/, ".js");
          const output = path.resolve(outDir, relative);
          await mkdir(path.dirname(output), { recursive: true });
          const builder = new SourceMapBuilder();
          builder.addAll(result.mappings.map((mapping) => ({ ...mapping, sourceContent: module.source })));
          await writeFile(output, `${result.code}\n//# sourceMappingURL=${builder.toDataURL({ file: path.basename(output) })}\n`, "utf8");
          compiled.push({ module, result });
          if (module.path === path.resolve(file)) entryOutput = output;
        }
      } catch (error) {
        results.push({ file, name: "(compile)", passed: false, error, assertions: 0 });
        counters.failed += 1;
        continue;
      }

      const testRuntime = await import(`${pathToFileURL(TEST_RUNTIME).href}?v=${Math.random()}`);
      testRuntime.reset?.();
      globalThis.__tabTestFile = path.relative(process.cwd(), file) || file;
      const before = testRuntime.results_ ? testRuntime.results_().length : 0;
      let importError = null;
      try {
        await import(`${pathToFileURL(entryOutput).href}?v=${Math.random()}`);
      } catch (error) {
        importError = error;
      }
      const fileResults = await testRuntime.collected();
      for (const entry of fileResults.slice(before)) {
        results.push({ ...entry, file });
        if (entry.passed) counters.passed += 1;
        else counters.failed += 1;
        counters.assertions += entry.assertions;
      }
      if (importError) {
        results.push({ file, name: "(file)", passed: false, error: importError, assertions: 0 });
        counters.failed += 1;
      } else if (fileResults.length === before) {
        // A file with only bare asserts passed by importing cleanly.
        results.push({ file, name: "(file)", passed: true, error: null, assertions: counters.assertions });
      }
    }
  } finally {
    delete globalThis.__tabTestFile;
    if (options.keepOutput) console.log(`Compiled tests kept in ${outRoot}`);
    else await rm(outRoot, { recursive: true, force: true });
  }

  return { results, ...counters };
}

/** Human-readable summary lines for the CLI. */
export function formatResults(run, { color = false, verbose = false } = {}) {
  const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const lines = [];
  for (const [index, result] of run.results.entries()) {
    const label = `${path.relative(process.cwd(), result.file) || result.file} › ${result.name}`;
    if (result.passed) {
      lines.push(`${paint("32", "ok")} ${index + 1} - ${label}${verbose ? paint("2", ` (${result.assertions} assertions)`) : ""}`);
      continue;
    }
    lines.push(`${paint("31", "not ok")} ${index + 1} - ${label}`);
    const error = result.error;
    if (error instanceof TabError) lines.push(formatError(error, null, { color }));
    else lines.push(`  ${paint("31", error?.name ?? "Error")}: ${error?.message ?? error}`);
  }
  const summary = `${run.passed} passed, ${run.failed} failed`;
  lines.push("");
  lines.push(run.failed ? paint("31", summary) : paint("32", summary));
  return lines.join("\n");
}
