import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";
import { createProject, installDom } from "./harness.js";
import { renderPage, pageHTML, errorPageHTML } from "../src/ssr.js";
import { startDevServer } from "../src/dev.js";
import { compileSource, loadGraph, RUNTIME_FILE, toPosix } from "../src/compiler.js";
import { TabError } from "../src/diagnose.js";
import { hydrated as runtimeHydrated } from "../runtime/runtime.js";

const APP = `import { Counter } from "./counter.tab"
state title = "Hello <world>"
view {
  <main>
    <h1>{title}</h1>
    <Counter step={2} />
  </main>
}`;

const COUNTER = `export do Counter(step) {
  state count = 0
  do add() { count = count + step }
  view { <p class="count">{count}</p><button on:click={add}>+{step}</button> }
}`;

/** Compile the whole graph the way the browser receives it (hydrate mode). */
async function compileClient(project, entryName, outDir) {
  const entry = path.join(project.dir, entryName);
  const graph = await loadGraph(entry, { root: project.dir });
  let entryOutput = null;
  for (const module of graph.order) {
    const result = compileSource(module.source, {
      filename: module.path,
      root: project.dir,
      runtimePath: pathToFileURL(RUNTIME_FILE).href,
      ssr: true,
    });
    const relative = toPosix(path.relative(project.dir, module.path)).replace(/\.tab$/, ".js");
    const output = path.join(outDir, relative);
    await import("node:fs/promises").then(({ mkdir }) => mkdir(path.dirname(output), { recursive: true }));
    await writeFile(output, result.code, "utf8");
    if (module.path === entry) entryOutput = output;
  }
  return pathToFileURL(entryOutput).href;
}

async function withSsrProject(files, callback) {
  const project = await createProject(files);
  const outDir = await mkdtemp(path.join(os.tmpdir(), "tab-ssr-client-"));
  try {
    await callback(project, outDir);
  } finally {
    delete globalThis.__tabState;
    delete globalThis.__tabDev;
    delete globalThis.__tabDevState;
    await rm(outDir, { recursive: true, force: true });
    await project.cleanup();
  }
}

test("renders the page's HTML on the server, escaped like the client", async () => {
  await withSsrProject({ "main.tab": APP, "counter.tab": COUNTER }, async (project) => {
    const page = await renderPage(path.join(project.dir, "main.tab"));
    assert.match(page.html, /<h1>Hello &lt;world&gt;<\/h1>/);
    assert.match(page.html, /<p class="count">0<\/p>/);
    assert.match(page.html, /<button>\+2<\/button>/);
    assert.deepEqual(page.state, { "module:main.tab#title": "Hello <world>", "/root/0:Counter.count": 0 });
  });
});

test("the served page carries the state and the client module", async () => {
  const html = pageHTML({
    title: "Demo",
    html: "<main>hi</main>",
    state: { count: 3, danger: "</script><script>alert(1)</script>" },
    client: '<script type="module" src="/main.js"></script>',
  });
  assert.match(html, /<div id="app"><main>hi<\/main><\/div>/);
  assert.match(html, /globalThis.__tabState = \{/);
  assert.doesNotMatch(html, /<\/script><script>alert/, "the state JSON cannot break out of its tag");
  assert.match(html, /\\u003c\/script\\u003e/, "angle brackets are escaped in the JSON");
  assert.match(html, /<script type="module" src="\/main\.js"><\/script>/);
});

test("hydration adopts the server nodes instead of replacing them", async () => {
  await withSsrProject({ "main.tab": APP, "counter.tab": COUNTER }, async (project, outDir) => {
    const page = await renderPage(path.join(project.dir, "main.tab"));
    const dom = installDom();
    globalThis.__tabDev = true;
    dom.root.innerHTML = page.html;
    globalThis.__tabState = page.state;

    const heading = dom.root.querySelector("h1");
    const count = dom.root.querySelector(".count");
    const button = dom.root.querySelector("button");

    await import(`${await compileClient(project, "main.tab", outDir)}?t=${Math.random()}`);

    assert.equal(dom.root.querySelector("h1"), heading, "the heading node is reused");
    assert.equal(dom.root.querySelector(".count"), count, "the component's node is reused");
    assert.equal(dom.root.querySelector("button"), button, "the button node is reused");
    assert.equal(count.textContent, "0");
    dom.cleanup();
  });
});

test("state survives hydration and the page becomes interactive", async () => {
  await withSsrProject({ "main.tab": APP, "counter.tab": COUNTER }, async (project, outDir) => {
    const page = await renderPage(path.join(project.dir, "main.tab"));
    const dom = installDom();
    globalThis.__tabDev = true;
    dom.root.innerHTML = page.html;
    globalThis.__tabState = page.state;
    await import(`${await compileClient(project, "main.tab", outDir)}?t=${Math.random()}`);

    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector(".count").textContent, "4", "count starts at the server's 0 and counts by 2");
    assert.equal(dom.root.querySelectorAll(".count").length, 1);
    dom.cleanup();
  });
});

test("state that the server calculated survives hydration", async () => {
  const source = `state total = 0
do start() { total = 7 }
start()
view { <p>{total}</p> }`;
  await withSsrProject({ "main.tab": source }, async (project, outDir) => {
    const page = await renderPage(path.join(project.dir, "main.tab"));
    assert.match(page.html, /<p>7<\/p>/);
    assert.deepEqual(page.state, { "module:main.tab#total": 7 });

    const dom = installDom();
    globalThis.__tabDev = true;
    dom.root.innerHTML = page.html;
    globalThis.__tabState = page.state;
    await import(`${await compileClient(project, "main.tab", outDir)}?t=${Math.random()}`);
    assert.equal(dom.root.querySelector("p").textContent, "7", "hydration keeps the server's value");
    dom.cleanup();
  });
});

test("a mismatch falls back to a full render", async () => {
  await withSsrProject({ "main.tab": APP, "counter.tab": COUNTER }, async (project, outDir) => {
    const dom = installDom();
    globalThis.__tabDev = true;
    dom.root.innerHTML = `<section>stale</section>`;
    globalThis.__tabState = { "module:main.tab#title": "Hello <world>", "/root/0:Counter.count": 0 };
    await import(`${await compileClient(project, "main.tab", outDir)}?t=${Math.random()}`);

    assert.equal(dom.root.querySelector("section"), null, "the stale markup is gone");
    assert.equal(dom.root.querySelector("h1").textContent, "Hello <world>");
    assert.equal(dom.root.querySelector(".count").textContent, "0");
    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector(".count").textContent, "2");
    dom.cleanup();
  });
});

test("tab serve renders on every request, so an edit shows up on refresh", async () => {
  const project = await createProject({ "main.tab": `state n = 1\nview { <h1>one {n}</h1> }` });
  const server = await startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir, ssr: true });
  try {
    const first = await fetch(server.url).then((response) => response.text());
    assert.match(first, /<div id="app"><h1>one 1<\/h1><\/div>/);
    assert.match(first, /__tabState = \{"module:main\.tab#n":1\}/);

    const module = await fetch(`${server.url}main.js?v=0`).then((response) => response.text());
    assert.match(module, /\$tab\.hydrate/, "the client module hydrates");

    await writeFile(path.join(project.dir, "main.tab"), `state n = 2\nview { <h1>two {n}</h1> }`, "utf8");
    const second = await fetch(server.url).then((response) => response.text());
    assert.match(second, /<div id="app"><h1>two 2<\/h1><\/div>/);
  } finally {
    await server.close();
    await project.cleanup();
  }
});

test("a broken page gets a readable error page with file and line", async () => {
  const project = await createProject({ "main.tab": `view {\n  <p>{count(}</p>\n}` });
  const server = await startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir, ssr: true });
  try {
    const response = await fetch(server.url);
    assert.equal(response.status, 500);
    const html = await response.text();
    assert.match(html, /Tab could not compile this page/);
    assert.match(html, /main\.tab:2:/);
    assert.match(html, /\^/);
  } finally {
    await server.close();
    await project.cleanup();
  }
});

test("client-only mode still mounts instead of hydrating", async () => {
  const project = await createProject({ "main.tab": `view { <h1>plain</h1> }` });
  const server = await startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir });
  try {
    const module = await fetch(`${server.url}main.js?v=0`).then((response) => response.text());
    assert.match(module, /\$tab\.mount/, "without --ssr the page still mounts");
    assert.doesNotMatch(module, /\$tab\.hydrate/);
    const page = await fetch(server.url).then((response) => response.text());
    assert.doesNotMatch(page, /__tabState/, "no state is shipped without server rendering");
  } finally {
    await server.close();
    await project.cleanup();
  }
});

test("the error page escapes the message it shows", () => {
  const error = new TabError("bad <b>tag</b>", { filename: "main.tab", line: 3, column: 5 });
  const html = errorPageHTML(error, { filename: "main.tab", source: "view {\n  <p>ok</p>\n}\n" });
  assert.match(html, /bad &lt;b&gt;tag&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>tag<\/b>/);
});

test("every example renders on the server and hydrates cleanly", async () => {
  const examplesDir = fileURLToPath(new URL("../examples", import.meta.url));
  const names = (await readdir(examplesDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.ok(names.length >= 6);
  for (const name of names) {
    const page = await renderPage(path.join(examplesDir, name, "main.tab"), { root: path.join(examplesDir, name) });
    assert.ok(page.html.length > 0, `${name} rendered nothing on the server`);
    assert.match(page.html, /^</, `${name} should start with an element`);
    assert.ok(Object.keys(page.state).length > 0, `${name} should hand over its state`);

    const dom = installDom();
    dom.root.innerHTML = page.html;
    globalThis.__tabState = page.state;
    // Hydrating runs `onMount`, which for the timer example starts an interval.
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    try {
      const outDir = await mkdtemp(path.join(os.tmpdir(), "tab-ssr-ex-"));
      try {
        const client = await compileClient({ dir: path.join(examplesDir, name) }, "main.tab", outDir);
        await import(`${client}?t=${Math.random()}`);
        assert.equal(runtimeHydrated(), true, `${name} should hydrate the server markup`);
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      delete globalThis.__tabState;
      delete globalThis.__tabDev;
      delete globalThis.__tabDevState;
      dom.cleanup();
    }
  }
});

test("a hand-written index.html keeps its markup and gets the rendered app", async () => {
  const project = await createProject({
    "main.tab": `state who = "server"\nview { <h1>Hello {who}</h1> }`,
    "index.html": `<!doctype html><html><head><title>Mine</title></head><body><header>site</header><div id="app"></div><script type="module" src="/main.tab"></script></body></html>`,
  });
  const server = await startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir, ssr: true });
  try {
    const html = await fetch(server.url).then((response) => response.text());
    assert.match(html, /<title>Mine<\/title>/, "the page keeps its own head");
    assert.match(html, /<header>site<\/header>/, "the page keeps its own markup");
    assert.match(html, /<div id="app"><h1>Hello server<\/h1><\/div>/, "the app is rendered inside #app");
    const stateAt = html.indexOf("__tabState");
    const moduleAt = html.indexOf('<script type="module"');
    assert.ok(stateAt > 0 && stateAt < moduleAt, "the state lands before the client module");
  } finally {
    await server.close();
    await project.cleanup();
  }
});

test("page-shaped URLs also get the rendered app", async () => {
  const project = await createProject({ "main.tab": `view { <h1>app</h1> }`, "styles.css": "h1 { color: red }" });
  const server = await startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir, ssr: true });
  try {
    const deep = await fetch(`${server.url}about/team`);
    assert.equal(deep.status, 200);
    assert.match(await deep.text(), /<div id="app"><h1>app<\/h1><\/div>/);
    const missingAsset = await fetch(`${server.url}nope.css`);
    assert.equal(missingAsset.status, 404, "missing files still 404");
  } finally {
    await server.close();
    await project.cleanup();
  }
});

test("a hot reload of a server-rendered page keeps its nodes and state", async () => {
  const page = `import { Counter } from "./counter.tab"
state title = "Hello"
view { <main><h1>{title}</h1><Counter step={2} /></main> }`;
  // The reloaded file renders the same markup but adds one more per click.
  const bumped = `export do Counter(step) {
  state count = 0
  do add() { count = count + step + 1 }
  view { <p class="count">{count}</p><button on:click={add}>+{step}</button> }
}`;
  await withSsrProject({ "main.tab": page, "counter.tab": COUNTER }, async (project, outDir) => {
    const page = await renderPage(path.join(project.dir, "main.tab"));
    const dom = installDom();
    globalThis.__tabDev = true;
    dom.root.innerHTML = page.html;
    globalThis.__tabState = page.state;
    await import(`${await compileClient(project, "main.tab", outDir)}?t=${Math.random()}`);

    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector(".count").textContent, "2");

    // Edit the file, reload: same markup, new behaviour. A real reload gets
    // fresh module URLs from the server, so the test compiles into a new folder.
    await writeFile(path.join(project.dir, "counter.tab"), bumped, "utf8");
    const reloadDir = await mkdtemp(path.join(os.tmpdir(), "tab-ssr-reload-"));
    try {
      await import(`${await compileClient(project, "main.tab", reloadDir)}?t=${Math.random()}`);
    } finally {
      await rm(reloadDir, { recursive: true, force: true });
    }
    assert.equal(dom.root.querySelector("button"), button, "the nodes survive the reload");
    assert.equal(dom.root.querySelector(".count").textContent, "2", "the count survives the reload");

    const reloaded = dom.root.querySelector("button");
    reloaded.dispatchEvent({ type: "click", target: reloaded });
    assert.equal(dom.root.querySelector(".count").textContent, "5", "the new step is in effect");
    dom.cleanup();
  });
});
