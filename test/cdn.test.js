// The browser build: `tab dist` output, the public `window.Tab` API and the
// zero-build page bootstrap. These tests run the real bundle in the fake DOM
// from test/harness.js — there is no browser in CI, so the coverage is the
// documented page lifecycle (discovery, mounting, errors, disposal), not CSS
// layout or real network loading.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { gzipSync } from "node:zlib";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { buildDist, validateBundle } from "../src/dist.js";
import { installDom } from "./harness.js";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");
const workDir = await mkdtemp(path.join(os.tmpdir(), "tab-cdn-"));
const outFile = path.join(workDir, "tab.js");
const built = await buildDist({ outFile });
const bundle = await readFile(outFile, "utf8");
const cli = path.join(root, "src", "cli.js");

test.after(async () => {
  await rm(workDir, { recursive: true, force: true });
});

// ------------------------------------------------------------------ helpers

/** A page whose body is `html`; scripts are parsed as raw text like a browser. */
function page(html, { readyState = null } = {}) {
  const dom = installDom({});
  dom.document.body.innerHTML = html;
  if (readyState) dom.document.readyState = readyState;
  return dom;
}

/** Evaluate the bundle the way a <script src> tag would. */
function load() {
  new Function(bundle)();
  return globalThis.Tab;
}

/** Run `fn` with console.error captured. */
function quietErrors(fn) {
  const original = console.error;
  const seen = [];
  console.error = (...args) => seen.push(args.map(String).join(" "));
  try {
    return { result: fn(), errors: seen };
  } finally {
    console.error = original;
  }
}

function finish(dom) {
  delete globalThis.Tab;
  dom.cleanup();
}

// -------------------------------------------------------------- the artifact

test("tab dist writes one file with the compiler, runtime, stdlib and UI tags", async () => {
  const info = await stat(outFile);
  assert.ok(info.isFile(), "dist/tab.js exists");
  assert.ok(info.size > 50_000, `the bundle is a real file (${info.size} bytes)`);
  assert.equal(info.size, built.raw, "the reported raw size is the file on disk");

  assert.match(bundle, /^\/\/ Tab \d+\.\d+\.\d+ — the browser build/);
  for (const id of ["tab:browser", "tab:codegen", "tab:parser", "tab:lexer", "tab:view", "tab:runtime", "tab:stdlib", "tab:ui", "tab:diagnose"]) {
    assert.ok(bundle.includes(`$modules["${id}"]`), `${id} is in the bundle`);
  }
  assert.ok(!/^[ \t]*(?:import|export)\s/m.test(bundle), "no import/export statements remain");
  assert.ok(!/\brequire\(\s*["'](?:node:|fs|path|url)/.test(bundle), "no Node modules are required");
  assert.equal(built.modules.length, 9);
});

test("the reported sizes are measured, and gzip is smaller than raw", () => {
  const raw = Buffer.byteLength(bundle);
  assert.equal(built.raw, raw);
  assert.equal(built.gzip, gzipSync(bundle, { level: 9 }).length);
  assert.ok(built.gzip < raw / 2, `gzip (${built.gzip}) should beat raw (${raw}) by 2x`);
  assert.ok(built.durationMs >= 0);
});

test("building twice produces byte-identical output", async () => {
  const second = await buildDist({ outFile: path.join(workDir, "again.js") });
  assert.equal(second.code, bundle);
  assert.equal(second.gzip, built.gzip);
  assert.equal(second.raw, built.raw);
});

test("the browser entry and package.json must declare the same version", async () => {
  const { declaredBrowserVersion } = await import("../src/dist.js");
  assert.equal(declaredBrowserVersion('export const VERSION = "1.2.3";'), "1.2.3");
  assert.equal(declaredBrowserVersion("export const VERSION = '1.2.3';"), null, "the build looks for the double-quoted form");
  assert.equal(declaredBrowserVersion(await readFile(path.join(root, "src", "browser.js"), "utf8")), built.version);
});

test("validation rejects a bundle without its entry point or with imports", () => {
  assert.throws(() => validateBundle(bundle.replace('root.Tab = $require("tab:browser")', "root.Tab = undefined"), { version: built.version }), /entry point/);
  assert.throws(() => validateBundle(`${bundle}\nimport x from "./x.js";\n`, { version: built.version }), /import\/export/);
  assert.throws(() => validateBundle("", { version: built.version }), /empty/);
  assert.throws(() => validateBundle(bundle, { version: "0.0.1-not-the-version" }), /version/);
  assert.equal(validateBundle(bundle, { version: built.version, modules: built.modules }), true);
});

test("tab dist prints four steps and the measured sizes, and exits 0", async () => {
  const target = path.join(workDir, "cli.js");
  const { stdout } = await run(process.execPath, [cli, "dist", "--out", target], { cwd: root });
  assert.match(stdout, /\[1\/4\] compiling the browser entry/);
  assert.match(stdout, /\[2\/4\] bundling 9 modules/);
  assert.match(stdout, /\[3\/4\] writing/);
  assert.match(stdout, /\[4\/4\] verifying the written file/);
  const written = await readFile(target, "utf8");
  assert.equal(written, bundle, "the CLI writes the same bytes as the API");
  const sizeLine = stdout.split("\n").find((line) => line.includes("raw") && line.includes("gzip"));
  assert.ok(sizeLine, `the sizes are printed:\n${stdout}`);
  assert.match(sizeLine, /\d+(\.\d)? kB raw · \d+(\.\d)? kB gzip/);
});

test("--quiet writes the same bytes without printing anything", async () => {
  const target = path.join(workDir, "quiet.js");
  const { stdout, stderr } = await run(process.execPath, [cli, "dist", "--out", target, "--quiet"], { cwd: root });
  assert.equal(stdout.trim(), "");
  assert.equal(stderr.trim(), "");
  assert.equal(await readFile(target, "utf8"), bundle);
});

test("a failed write exits nonzero with a readable error", async () => {
  const blocker = path.join(workDir, "blocker");
  await writeFile(blocker, "not a directory", "utf8");
  const result = await run(process.execPath, [cli, "dist", "--out", path.join(blocker, "tab.js")], { cwd: root }).catch((error) => error);
  assert.equal(result.code, 1, "the process exits with a failure code");
  assert.match(result.stderr, /Cannot write the browser build/);
  assert.match(result.stderr, /help/);
});

// -------------------------------------------------------------- public API

test("loading the bundle installs Tab and nothing else on the global object", () => {
  const dom = page("<div id=\"app\"></div>");
  try {
    const before = new Set(Object.keys(globalThis).filter((key) => key !== "Tab"));
    const Tab = load();
    const added = Object.keys(globalThis).filter((key) => !before.has(key) && key !== "Tab");
    assert.equal(globalThis.Tab, Tab, "window.Tab is the documented global");
    assert.deepEqual(added, [], `only Tab leaks (saw: ${added.join(", ")})`);
    for (const internal of ["$modules", "$require", "$cache", "$runtime"]) {
      assert.ok(!(internal in globalThis), `${internal} must stay inside the bundle`);
    }
    assert.equal(Tab.version, built.version);
    assert.equal(typeof Tab.compile, "function");
    assert.equal(typeof Tab.mount, "function");
    assert.equal(typeof Tab.init, "function");
    assert.equal(Tab.ui.tags.length, 32);
    assert.match(Tab.ui.css, /\.tab-btn \{/);
  } finally {
    finish(dom);
  }
});

test("Tab.compile returns the compiler's output and has no side effects", () => {
  const dom = page('<div id="app">untouched</div>');
  try {
    const Tab = load();
    const before = dom.document.body.innerHTML;
    const result = Tab.compile("state count = 0\n\nview {\n  <box><text>{count}</text></box>\n}\n", { filename: "hello.tab" });
    assert.equal(result.filename, "hello.tab");
    assert.match(result.code, /\$tab\.ui\("box"/);
    assert.equal(typeof result.components, "object");
    assert.ok(result.ast, "the compiled AST comes back too");
    assert.equal(dom.document.body.innerHTML, before, "compile does not mount");
    assert.equal(dom.document.getElementById("tab-ui-styles"), null, "compile does not add styles");
  } finally {
    finish(dom);
  }
});

test("a compile error carries a file, a line, a column and a readable block", () => {
  const dom = page("<div id=\"app\"></div>");
  try {
    const Tab = load();
    assert.throws(
      () => Tab.compile("view {\n  <box>\n}\n", { filename: "broken.tab" }),
      (error) => {
        assert.equal(error.name, "TabError");
        assert.equal(error.filename, "broken.tab");
        assert.equal(error.line, 2);
        assert.ok(error.column >= 1);
        const text = Tab.formatError(error);
        assert.match(text, /broken\.tab:2:\d+/);
        assert.match(text, /Unclosed tag <box>/);
        assert.match(text, /\^/, "the excerpt has a caret");
        return true;
      },
    );
    assert.throws(() => Tab.compile(42), /expects the program source as a string/);
  } finally {
    finish(dom);
  }
});

test("Tab.mount renders, reacts and returns a handle with dispose()", () => {
  const dom = page('<div id="app"><p id="before">keep me</p></div>');
  try {
    const Tab = load();
    const program = "state n = 0\n\nview {\n  <box><btn on:click={n = n + 1}>+</btn><text>{n}</text></box>\n}\n";
    const handle = Tab.mount(dom.document.getElementById("app"), program);
    assert.deepEqual(Object.keys(handle).sort(), ["compiled", "disposed", "dispose", "el", "id", "root"].sort());
    assert.equal(handle.el.id, "app");
    assert.ok(handle.root.parentNode === handle.el, "the app gets its own container inside the target");
    assert.equal(handle.root.querySelector("p").textContent, "0");
    handle.root.querySelector("button").click();
    assert.equal(handle.root.querySelector("p").textContent, "1");

    assert.equal(dom.document.getElementById("before").textContent, "keep me", "existing content is untouched");

    assert.equal(handle.dispose(), true);
    assert.equal(handle.root.parentNode, null, "the container is removed");
    assert.equal(handle.disposed, true);
    assert.equal(handle.dispose(), false, "dispose is idempotent");
    assert.equal(dom.document.getElementById("before").textContent, "keep me");
  } finally {
    finish(dom);
  }
});

test("two mounts of one program are independent, and disposal leaves the other alone", () => {
  const dom = page('<div id="one"></div><div id="two"></div>');
  try {
    const Tab = load();
    const program = "state n = 0\n\nview {\n  <btn on:click={n = n + 1}>{n}</btn>\n}\n";
    const first = Tab.mount("#one", program);
    const second = Tab.mount(dom.document.getElementById("two"), program);
    first.root.querySelector("button").click();
    first.root.querySelector("button").click();
    assert.equal(first.root.querySelector("button").textContent, "2");
    assert.equal(second.root.querySelector("button").textContent, "0");
    assert.notEqual(first.id, second.id);

    first.dispose();
    second.root.querySelector("button").click();
    assert.equal(second.root.querySelector("button").textContent, "1", "the surviving app still renders");
  } finally {
    finish(dom);
  }
});

test("Tab.mount validates its arguments", () => {
  const dom = page("<div id=\"app\"></div>");
  try {
    const Tab = load();
    assert.throws(() => Tab.mount(null, "view { }"), /expects a DOM element or a CSS selector/);
    assert.throws(() => Tab.mount("#missing", "view { }"), /could not find '#missing'/);
    assert.throws(() => Tab.mount("#app", "view {\n  <box>\n}\n"), /Unclosed tag <box>/);
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 0, "a failed mount leaves nothing behind");
  } finally {
    finish(dom);
  }
});

test("a program without a view block is reported, not mounted silently", () => {
  const dom = page("<div id=\"app\"></div>");
  try {
    const Tab = load();
    assert.throws(() => Tab.mount("#app", "do helper() {\n  return 1\n}\n"), /no top-level view block/);
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 0);
  } finally {
    finish(dom);
  }
});

// ------------------------------------------------------------- auto start

const HELLO = "view {\n  <box><text>Hello from Tab</text></box>\n}\n";

test("a script tag mounts itself into #app on load", () => {
  const dom = page(`<div id="app"></div>\n<script type="text/tab">${HELLO}</script>`);
  try {
    const Tab = load();
    const app = dom.document.getElementById("app");
    assert.match(app.innerHTML, /class="tab-box"/);
    assert.match(app.textContent, /Hello from Tab/);
    const script = dom.document.querySelector('script[type="text/tab"]');
    assert.match(script.getAttribute("data-tab-mounted"), /^tab-app-\d+$/);
    assert.ok(dom.document.getElementById("tab-ui-styles"), "the UI stylesheet is in the document");
    assert.equal(Tab.ui.tags.length, 32);
  } finally {
    finish(dom);
  }
});

test("data-mount picks the container and multiple scripts stay independent", () => {
  const dom = page(`<div id="app"></div>
<div id="left"></div>
<div id="right"></div>
<script type="text/tab" data-mount="#left">state n = 0
view { <box><btn on:click={n = n + 1}>{n}</btn></box> }
</script>
<script type="text/tab" data-mount="#right">state n = 100
view { <box><text>{n}</text></box> }
</script>`);
  try {
    load();
    const left = dom.document.getElementById("left");
    const right = dom.document.getElementById("right");
    assert.equal(dom.document.getElementById("app").innerHTML, "", "#app was not used");
    left.querySelector("button").click();
    assert.equal(left.querySelector("button").textContent, "1");
    assert.equal(right.querySelector("p").textContent, "100", "the second program has its own state");
  } finally {
    finish(dom);
  }
});

test("without #app a script gets its own container right after it", () => {
  const dom = page(`<p id="lead">Above</p>
<script type="text/tab">${HELLO}</script>
<p id="tail">Below</p>`);
  try {
    load();
    const script = dom.document.querySelector('script[type="text/tab"]');
    const fallback = dom.document.querySelector("[data-tab-fallback]");
    assert.ok(fallback, "a container was created for the program");
    assert.equal(script.nextSibling, fallback, "it sits right after the script");
    assert.match(fallback.innerHTML, /Hello from Tab/);
    assert.equal(dom.document.getElementById("lead").textContent, "Above");
    assert.equal(dom.document.getElementById("tail").textContent, "Below");
  } finally {
    finish(dom);
  }
});

test("a broken program reports its error and the others still mount", () => {
  const dom = page(`<div id="app"></div>
<div id="good"></div>
<script type="text/tab" data-mount="#good">${HELLO}</script>
<script type="text/tab" data-mount="#nowhere">${HELLO}</script>
<script type="text/tab">view {
  <box>
}
</script>`);
  try {
    const { errors } = quietErrors(() => load());
    assert.equal(errors.length, 2, `two scripts failed: ${errors.join(" | ")}`);
    assert.match(errors.join("\n"), /matched no element/);
    assert.match(errors.join("\n"), /Unclosed tag <box>/);

    const boxes = dom.document.querySelectorAll(".tab-error");
    assert.equal(boxes.length, 2, "each failure prints one error block");
    const texts = boxes.map((box) => box.textContent).join("\n---\n");
    assert.match(texts, /matched no element/, "the missing data-mount target is explained");
    assert.match(texts, /Unclosed tag <box>/, "the syntax error carries its message");

    assert.match(dom.document.getElementById("good").innerHTML, /Hello from Tab/, "the valid script still mounted");
  } finally {
    finish(dom);
  }
});

test("an invalid data-mount selector is rejected with a clear message", () => {
  const dom = page(`<div id="app"></div>
<script type="text/tab" data-mount="#a[">${HELLO}</script>`);
  try {
    const { errors } = quietErrors(() => load());
    assert.match(errors.join("\n"), /is not a valid selector/);
    assert.equal(dom.document.getElementById("app").innerHTML, "", "nothing was mounted");
    assert.match(dom.document.querySelector(".tab-error").textContent, /data-mount="#a\["/);
  } finally {
    finish(dom);
  }
});

test("a program that throws while starting gets its own error block", () => {
  const dom = page(`<div id="app"></div>
<div id="ok"></div>
<script type="text/tab">view { <text>{missingThing()}</text> }
</script>
<script type="text/tab" data-mount="#ok">${HELLO}</script>`);
  try {
    const { errors } = quietErrors(() => load());
    assert.match(errors.join("\n"), /failed to start|Unknown name/i);
    assert.match(dom.document.getElementById("ok").innerHTML, /Hello from Tab/);
  } finally {
    finish(dom);
  }
});

test("script tags mount after DOMContentLoaded when the document is still loading", () => {
  const dom = page(`<div id="app"></div>\n<script type="text/tab">${HELLO}</script>`, { readyState: "loading" });
  try {
    load();
    assert.equal(dom.document.getElementById("app").innerHTML, "", "nothing mounts before the DOM is ready");
    dom.document.dispatchEvent({ type: "DOMContentLoaded", target: dom.document });
    assert.match(dom.document.getElementById("app").innerHTML, /tab-box/);
  } finally {
    finish(dom);
  }
});

test("Tab.init never mounts the same script twice", () => {
  const dom = page(`<div id="app"></div>\n<script type="text/tab">${HELLO}</script>`);
  try {
    const Tab = load();
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 1);
    assert.deepEqual(Tab.init(), [], "a second scan finds nothing new");
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 1);

    // Loading the bundle again (a second <script src> tag) must not duplicate.
    load();
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 1);
  } finally {
    finish(dom);
  }
});

test("Tab.init mounts scripts added after the page loaded", () => {
  const dom = page("<div id=\"app\"></div>");
  try {
    const Tab = load();
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 0);
    const script = dom.document.createElement("script");
    script.setAttribute("type", "text/tab");
    script.textContent = HELLO;
    dom.document.body.appendChild(script);
    const handles = Tab.init();
    assert.equal(handles.length, 1);
    assert.match(dom.document.getElementById("app").innerHTML, /Hello from Tab/);
    assert.equal(handles[0].dispose(), true);
    assert.equal(dom.document.querySelectorAll(".tab-root").length, 0);
  } finally {
    finish(dom);
  }
});

test("data-name names a program in its error block", () => {
  const dom = page(`<div id="app"></div>
<script type="text/tab" data-name="inbox.tab">view {
  <box>
}
</script>`);
  try {
    const { errors } = quietErrors(() => load());
    assert.match(errors.join("\n"), /inbox\.tab:2:3/);
    assert.match(dom.document.querySelector(".tab-error").textContent, /inbox\.tab/);
  } finally {
    finish(dom);
  }
});

test("an empty script tag is reported instead of mounting nothing", () => {
  const dom = page('<div id="app"></div>\n<script type="text/tab">   </script>');
  try {
    const { errors } = quietErrors(() => load());
    assert.match(errors.join("\n"), /is empty/);
    assert.match(dom.document.querySelector(".tab-error").textContent, /put a Tab program inside the script tag/);
  } finally {
    finish(dom);
  }
});

test("dynamic text is escaped, never executed as HTML", () => {
  const dom = page(`<div id="app"></div>
<script type="text/tab">state payload = "<img src=x onerror=alert(1)>"
view { <box><text>{payload}</text><field value={payload} /></box> }
</script>`);
  try {
    load();
    const app = dom.document.getElementById("app");
    assert.equal(app.querySelector("img"), null, "the payload did not become an element");
    assert.match(app.querySelector("p").textContent, /<img src=x onerror=alert\(1\)>/);
    assert.equal(app.querySelector("input").value, "<img src=x onerror=alert(1)>");
  } finally {
    finish(dom);
  }
});
