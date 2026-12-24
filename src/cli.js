#!/usr/bin/env node
// The Tab command line: run, build, fmt, test, init.
import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadGraph, relativeId } from "./compiler.js";
import { buildToDisk, bundle } from "./bundler.js";
import { startDevServer } from "./dev.js";
import { format } from "./formatter.js";
import { findTestFiles, runTestFiles, formatResults } from "./testrunner.js";
import { scaffold } from "./init.js";
import { buildDist, formatBytes as formatSize, DEFAULT_OUT } from "./dist.js";
import { runTypeCheck, formatProblems } from "./check.js";
import { TabError, formatError } from "./diagnose.js";

const VERSION = "0.3.0";

const USAGE = `Tab ${VERSION} — a small language for building apps, compiled to plain JavaScript.

Usage:
  tab run <entry.tab> [--port 3000] [--host 0.0.0.0] [--types] [--ssr]
  tab serve [entry.tab] [--port 3000]      server rendering, no build step
  tab build <entry.tab> [--out <dir>] [--types] [--title "My app"]
  tab dist [--out <file>] [--quiet]        the browser build: dist/tab.js
  tab fmt [files or dirs...] [--check]
  tab test [files or dirs...] [--types] [--verbose]
  tab init [directory] [--force]
  tab help

Examples:
  tab init my-app && cd my-app && tab run src/main.tab
  tab serve src/main.tab          # HTML on every request, hydrated in the browser
  tab build src/main.tab          # writes dist/app.js and dist/index.html
  tab dist                        # writes dist/tab.js for use from a CDN
  tab fmt src                     # format every .tab file under src
  tab test                        # run all *.test.tab files

Docs: README.md in the Tab repository.
`;

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value.startsWith("--")) {
      const [name, inline] = value.slice(2).split("=");
      if (inline !== undefined) {
        args.flags[name] = inline;
        continue;
      }
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--") && ["port", "host", "out", "title", "file-name"].includes(name)) {
        args.flags[name] = next;
        index += 1;
      } else {
        args.flags[name] = true;
      }
      continue;
    }
    args._.push(value);
  }
  return args;
}

const color = process.env.NO_COLOR ? false : Boolean(process.stdout.isTTY);
/** Paths inside the working directory stay relative; anything else is absolute. */
const display = (file) => {
  const relative = path.relative(process.cwd(), file);
  return relative && !relative.startsWith("..") ? relative : file;
};
const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
const fail = (message) => {
  console.error(paint("31;1", "error"), message);
  process.exitCode = 1;
};

async function requireEntry(entry) {
  if (!entry) throw new TabError("No entry file given", { help: "try `tab run src/main.tab`" });
  const absolute = path.resolve(entry);
  const info = await stat(absolute).catch(() => null);
  if (!info?.isFile()) {
    throw new TabError(`Entry file '${entry}' does not exist`, { filename: entry, help: "pass the path to a .tab file" });
  }
  return absolute;
}

async function typeCheckProject(entry, options = {}) {
  const graph = await loadGraph(entry, { root: options.root });
  const problems = [];
  for (const module of graph.order) {
    try {
      const found = runTypeCheck(module.source, { filename: module.id });
      for (const error of found) problems.push({ error, source: module.source });
    } catch (error) {
      problems.push({ error, source: module.source });
    }
  }
  return problems;
}

function printProblems(problems) {
  for (const { error, source } of problems) {
    if (error instanceof TabError) console.error(formatError(error, source, { color }));
    else console.error(String(error?.stack ?? error));
    console.error("");
  }
}

async function commandServe(args) {
  args.flags.ssr = true;
  if (!args._[0]) {
    // `tab serve` with no argument looks for the usual entry files.
    for (const candidate of ["src/main.tab", "main.tab", "app.tab"]) {
      if (await stat(path.resolve(candidate)).then((info) => info.isFile(), () => false)) {
        args._[0] = candidate;
        break;
      }
    }
  }
  return commandRun(args);
}

async function commandRun(args) {
  const entry = await requireEntry(args._[0]);
  const port = Number(args.flags.port ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TabError("--port must be a number between 1 and 65535");

  if (args.flags.types) {
    const problems = await typeCheckProject(entry);
    if (problems.length) {
      printProblems(problems);
      throw new TabError(`Type check failed with ${problems.length} problem${problems.length === 1 ? "" : "s"}`, {
        filename: relativeId(path.dirname(entry), entry),
      });
    }
  }

  try {
    const ssr = Boolean(args.flags.ssr);
    const server = await startDevServer(entry, {
      port,
      host: (args.flags.host ?? "0.0.0.0"),
      types: Boolean(args.flags.types),
      title: args.flags.title,
      shell: Boolean(args.flags.shell),
      ssr,
    });
    console.log(`${paint("36;1", "Tab")} ${ssr ? "server-rendered dev server ready" : "dev server ready"}`);
    console.log(`  ${paint("2", "local:")}   ${server.url}`);
    console.log(`  ${paint("2", "entry:")}   ${path.relative(process.cwd(), entry)}`);
    console.log(`  ${paint("2", "watching:")} ${path.dirname(path.relative(process.cwd(), entry)) || "."}`);
    if (ssr) console.log(`  ${paint("2", "mode:")}    HTML is rendered on every request, then hydrates in the browser`);
    console.log(`  ${paint("2", "hot reload keeps state. Ctrl+C to stop.")}`);
    const shutdown = async () => {
      await server.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    if (error instanceof TabError) {
      console.error(formatError(error, null, { color }));
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

async function commandBuild(args) {
  const entry = await requireEntry(args._[0]);
  if (args.flags.types) {
    const problems = await typeCheckProject(entry);
    if (problems.length) {
      printProblems(problems);
      throw new TabError(`Type check failed with ${problems.length} problem${problems.length === 1 ? "" : "s"}`);
    }
  }
  const outDir = path.resolve(args.flags.out ?? defaultOutDir(entry));
  const result = await buildToDisk(entry, {
    outDir,
    root: args.flags.root ? path.resolve(args.flags.root) : undefined,
    title: args.flags.title ?? titleFor(entry),
    fileName: args.flags["file-name"] ?? "app.js",
  });
  const size = (result.js.length / 1024).toFixed(1);
  console.log(`${paint("32;1", "built")} ${display(outDir)}/`);
  for (const file of result.files) console.log(`  ${paint("2", display(file))}`);
  console.log(`  ${paint("2", `${result.modules.length} modules, ${size} kB, source map included`)}`);
}

async function commandDist(args) {
  const outFlag = args.flags.out ?? args.flags.output;
  const outFile = path.resolve(typeof outFlag === "string" ? outFlag : DEFAULT_OUT);
  // `--quiet` keeps stdout clean for scripts (and for `npm pack --json`).
  const quiet = Boolean(args.flags.quiet);
  const result = await buildDist({
    outFile,
    onStep: (message, index) => {
      if (!quiet) console.log(`${paint("36;1", `[${index}/4]`)} ${message}`);
    },
  });
  if (quiet) return;
  console.log(`${paint("32;1", "built")} ${display(result.outFile)}`);
  console.log(`  ${paint("2", `${result.modules.length} modules: compiler, runtime, stdlib, UI tags`)}`);
  console.log(`  ${paint("2", `${formatSize(result.raw)} raw · ${formatSize(result.gzip)} gzip · built in ${result.durationMs} ms`)}`);
  console.log(`  ${paint("2", "use it with <script src=\"/tab.js\"></script>")}`);
}

function defaultOutDir(entry) {
  const folder = path.dirname(entry);
  // `src/main.tab` builds into `<project>/dist`; anything else builds next to
  // the entry so examples stay self-contained.
  return path.basename(folder) === "src" ? path.join(folder, "..", "dist") : path.join(folder, "dist");
}

function titleFor(entry) {
  const folder = path.dirname(path.resolve(entry));
  const base = path.basename(folder);
  if (base === "src") return path.basename(path.dirname(folder)) || "Tab app";
  return base || "Tab app";
}

async function collectTabFiles(targets) {
  const files = [];
  const walk = async (target) => {
    const info = await stat(target).catch(() => null);
    if (!info) return;
    if (info.isFile()) {
      if (target.endsWith(".tab")) files.push(path.resolve(target));
      return;
    }
    const { readdir } = await import("node:fs/promises");
    for (const entry of await readdir(target, { withFileTypes: true })) {
      if (["node_modules", ".git", "dist"].includes(entry.name)) continue;
      const child = path.join(target, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.name.endsWith(".tab")) files.push(path.resolve(child));
    }
  };
  for (const target of targets.length ? targets : ["."]) await walk(path.resolve(target));
  return files.sort();
}

async function commandFmt(args) {
  const files = await collectTabFiles(args._);
  if (!files.length) {
    fail("No .tab files found");
    return;
  }
  let changed = 0;
  let broken = 0;
  for (const file of files) {
    const source = await readFile(file, "utf8");
    let formatted;
    try {
      formatted = format(source, { filename: relativeId(process.cwd(), file) });
    } catch (error) {
      broken += 1;
      console.error(formatError(error, source, { color }));
      continue;
    }
    if (formatted === source) continue;
    changed += 1;
    if (args.flags.check) {
      console.log(`${paint("33", "not formatted")} ${display(file)}`);
    } else {
      await writeFile(file, formatted, "utf8");
      console.log(`${paint("36", "formatted")} ${display(file)}`);
    }
  }
  if (args.flags.check && changed) {
    console.log(paint("33", `${changed} file${changed === 1 ? "" : "s"} need formatting. Run \`tab fmt\` to fix.`));
    process.exitCode = 1;
  } else if (changed) {
    console.log(paint("2", `${changed} file${changed === 1 ? "" : "s"} updated.`));
  } else {
    console.log(paint("2", `${files.length} file${files.length === 1 ? "" : "s"} already formatted.`));
  }
  if (broken) process.exitCode = 1;
}

async function commandTest(args) {
  const files = await findTestFiles(args._.length ? args._ : ["."]);
  if (!files.length) {
    console.log("No *.test.tab files found.");
    return;
  }
  if (args.flags.types) {
    const problems = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      try {
        const found = runTypeCheck(source, { filename: path.relative(process.cwd(), file) });
        for (const error of found) problems.push({ error, source });
      } catch (error) {
        problems.push({ error, source });
      }
    }
    if (problems.length) {
      printProblems(problems);
      throw new TabError(`Type check failed with ${problems.length} problem${problems.length === 1 ? "" : "s"}`);
    }
  }
  const run = await runTestFiles(files, { verbose: Boolean(args.flags.verbose) });
  console.log(formatResults(run, { color, verbose: Boolean(args.flags.verbose) }));
  if (run.failed) process.exitCode = 1;
}

async function commandInit(args) {
  const target = args._[0] ?? ".";
  try {
    const result = await scaffold(target, { force: Boolean(args.flags.force) });
    const relative = path.relative(process.cwd(), result.dir) || ".";
    console.log(`${paint("32;1", "Created")} ${relative}/`);
    for (const file of result.files) console.log(`  ${paint("2", file)}`);
    console.log("");
    console.log("Next:");
    if (relative !== ".") console.log(`  cd ${relative}`);
    console.log("  tab run src/main.tab");
  } catch (error) {
    if (error.code === "ENOTEMPTY") {
      fail(error.message);
      return;
    }
    throw error;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  const commands = {
    run: commandRun,
    dev: commandRun,
    serve: commandServe,
    build: commandBuild,
    dist: commandDist,
    fmt: commandFmt,
    format: commandFmt,
    test: commandTest,
    init: commandInit,
  };
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(`Tab ${VERSION}`);
    return;
  }
  const handler = commands[command];
  if (!handler) {
    console.error(`Unknown command '${command}'\n`);
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    await handler(args);
  } catch (error) {
    if (error instanceof TabError) {
      console.error(formatError(error, null, { color }));
      process.exitCode = 1;
      return;
    }
    if (error?.code === "ENOTEMPTY") {
      fail(error.message);
      return;
    }
    console.error(paint("31;1", "internal error"), error?.stack ?? error);
    process.exitCode = 1;
  }
}

// npm installs a package's `bin` as a symlink (`.bin/tab`), so argv[1] is the
// link, not this file. Compare real paths or the CLI exits silently when it is
// run through npx, a global install or a local `.bin` shim.
function selfPath() {
  try {
    return realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return fileURLToPath(import.meta.url);
  }
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === selfPath();
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (invokedDirectly()) await main();

export { main, parseArgs, VERSION };
