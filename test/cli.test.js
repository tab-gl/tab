import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));

/** Run the CLI in `cwd`, capturing stdout/stderr and the exit code. */
async function tab(args, cwd) {
  try {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], { cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

async function tempDir() {
  return mkdtemp(path.join(os.tmpdir(), "tab-cli-"));
}

test("tab help and --version work without arguments", async () => {
  const dir = await tempDir();
  try {
    const help = await tab(["--help"], dir);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /tab run <entry\.tab>/);
    assert.match(help.stdout, /tab fmt/);
    const version = await tab(["--version"], dir);
    assert.match(version.stdout, /^Tab \d+\.\d+\.\d+/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab init scaffolds a project that builds, formats and passes its tests", async () => {
  const dir = await tempDir();
  try {
    const init = await tab(["init", "demo"], dir);
    assert.equal(init.code, 0);
    assert.match(init.stdout, /Created demo\//);
    const project = path.join(dir, "demo");

    for (const file of ["src/main.tab", "src/components/counter.tab", "index.html", "styles.css", "package.json"]) {
      const info = await stat(path.join(project, file)).catch(() => null);
      assert.ok(info?.isFile(), `${file} was written`);
    }
    const pkg = JSON.parse(await readFile(path.join(project, "package.json"), "utf8"));
    assert.equal(pkg.scripts.dev, "tab run src/main.tab");

    const build = await tab(["build", "src/main.tab"], project);
    assert.equal(build.code, 0, build.stderr);
    assert.match(build.stdout, /dist\//);
    const html = await readFile(path.join(project, "dist/index.html"), "utf8");
    assert.match(html, /<title>demo<\/title>/);
    const js = await readFile(path.join(project, "dist/app.js"), "utf8");
    assert.match(js, /\$require\("main\.tab"\)/);

    const typed = await tab(["build", "src/main.tab", "--types", "--out", "dist-typed"], project);
    assert.equal(typed.code, 0, typed.stderr);

    const fmt = await tab(["fmt", "--check", "src"], project);
    assert.equal(fmt.code, 0, fmt.stdout);
    assert.match(fmt.stdout, /already formatted/);

    const tests = await tab(["test"], project);
    assert.equal(tests.code, 0, tests.stdout);
    assert.match(tests.stdout, /1 passed, 0 failed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab fmt rewrites a file and --check reports it as dirty", async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, "app.tab");
    await writeFile(file, `state   count=0\nview {   <p>{count}</p> }`, "utf8");
    const check = await tab(["fmt", "--check", "app.tab"], dir);
    assert.equal(check.code, 1);
    assert.match(check.stdout, /not formatted/);

    const formatted = await tab(["fmt", "app.tab"], dir);
    assert.equal(formatted.code, 0);
    assert.equal(await readFile(file, "utf8"), `state count = 0\n\nview {\n  <p>{count}</p>\n}\n`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab test reports failures and exits non-zero", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "math.tab"), `export do double(n) { return n * 2 }`, "utf8");
    await writeFile(
      path.join(dir, "math.test.tab"),
      `import { double } from "./math.tab"\ntest("doubles", do() { assertEqual(double(2), 4) })\ntest("breaks", do() { assertEqual(double(2), 5) })`,
      "utf8",
    );
    const result = await tab(["test"], dir);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /not ok 2 - math\.test\.tab › breaks/);
    assert.match(result.stdout, /1 passed, 1 failed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab build rejects a broken entry with a readable error", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "main.tab"), `view { <p>{count(}</p> }`, "utf8");
    const result = await tab(["build", "main.tab"], dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /error:/);
    assert.match(result.stderr, /main\.tab:1:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab build --types stops on a type error", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir, "main.tab"), `state name: number = "not a number"\nview { <p>{name}</p> }`, "utf8");
    const result = await tab(["build", "main.tab", "--types"], dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /number/);
    assert.match(result.stderr, /Type check failed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab run refuses a missing entry", async () => {
  const dir = await tempDir();
  try {
    const result = await tab(["run", "nope.tab"], dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /does not exist/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tab serve renders the page before the client runs", async () => {
  const dir = await tempDir();
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [cli, "serve", "main.tab", "--port", "0"], { cwd: dir });
  try {
    await writeFile(path.join(dir, "main.tab"), `state count = 5\nview { <h1>Count: {count}</h1> }`, "utf8");
    const url = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`serve did not start: ${output}`)), 8000);
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        const match = /http:\/\/localhost:(\d+)\//.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(`http://localhost:${match[1]}/`);
        }
      });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
      });
    });
    const html = await fetch(url).then((response) => response.text());
    assert.match(html, /<div id="app"><h1>Count: 5<\/h1><\/div>/);
    assert.match(html, /__tabState/);
  } finally {
    child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

// The bin is installed as a symlink (`node_modules/.bin/tab`). A plain
// `import.meta.url === pathToFileURL(argv[1])` check fails there and the CLI
// exits silently, which is exactly how `npx tab` would break.
test("the CLI runs through a .bin symlink, like npx and a global install", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-bin-"));
  const link = path.join(dir, "tab");
  try {
    await symlink(path.join(root, "src", "cli.js"), link);
    const { stdout } = await run(link, ["--version"]);
    assert.match(stdout.trim(), /^Tab \d+\.\d+\.\d+$/);
  } catch (error) {
    if (error.code === "EPERM") return; // Windows without symlink rights
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
