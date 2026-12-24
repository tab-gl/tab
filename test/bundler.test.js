import test from "node:test";
import assert from "node:assert/strict";
import { bundle, renderHTML, transformModule } from "../src/bundler.js";
import { createProject } from "./harness.js";
import { installDom } from "./harness.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Run a bundle in a fresh fake DOM and return the document root. */
async function run(bundleResult) {
  const dom = installDom();
  new Function(bundleResult.js)();
  return dom;
}

test("a bundle renders and reacts without any module loader", async () => {
  const project = await createProject({
    "main.tab": `import { Counter } from "./counter.tab"
state total = 0
view { <main><h1>Total: {total}</h1><Counter step={2} onBump={do() { total = total + 1 }} /></main> }`,
    "counter.tab": `export do Counter(step, onBump) {
  state count = 0
  view { <button on:click={add}>{count}</button> }
  do add() {
    count = count + step
    onBump()
  }
}`,
  });
  try {
    const result = await bundle(project.entry);
    const dom = await run(result);
    try {
      assert.equal(dom.root.querySelector("h1").textContent, "Total: 0");
      const button = dom.root.querySelector("button");
      button.dispatchEvent({ type: "click", target: button });
      button.dispatchEvent({ type: "click", target: button });
      assert.equal(dom.root.querySelector("button").textContent, "4");
      assert.equal(dom.root.querySelector("h1").textContent, "Total: 2");
      assert.doesNotMatch(result.js, /^\s*(import|export)\s/m, "no ESM syntax is left in the bundle");
    } finally {
      dom.cleanup();
    }
  } finally {
    await project.cleanup();
  }
});

test("module names cannot collide inside a bundle", async () => {
  const project = await createProject({
    "main.tab": `import { first } from "./a.tab"
import { second } from "./b.tab"
view { <p>{first()} {second()}</p> }`,
    "a.tab": `do helper() { return "A" }
export do first() { return helper() }`,
    "b.tab": `do helper() { return "B" }
export do second() { return helper() }`,
  });
  try {
    const dom = await run(await bundle(project.entry));
    try {
      assert.equal(dom.root.textContent, "A B");
    } finally {
      dom.cleanup();
    }
  } finally {
    await project.cleanup();
  }
});

test("exported values stay live across modules in a bundle", async () => {
  const project = await createProject({
    "main.tab": `import { version, bump } from "./version.tab"
state current = version
do refresh() {
  bump()
  current = version
}
view { <p on:click={refresh}>{current}</p> }`,
    "version.tab": `export let version = 1
export do bump() { version = version + 1 }`,
  });
  try {
    const dom = await run(await bundle(project.entry));
    try {
      assert.equal(dom.root.textContent, "1");
      const p = dom.root.querySelector("p");
      p.dispatchEvent({ type: "click", target: p });
      assert.equal(dom.root.querySelector("p").textContent, "2");
    } finally {
      dom.cleanup();
    }
  } finally {
    await project.cleanup();
  }
});

test("the HTML shell loads the bundle and mounts into #app", async () => {
  const html = renderHTML({ title: "Todos & more", script: "app.js" });
  assert.match(html, /<title>Todos &amp; more<\/title>/);
  assert.match(html, /<div id="app"><\/div>/);
  assert.match(html, /<script src="app.js"><\/script>/);
});

test("the bundle ships a source map with every .tab file", async () => {
  const project = await createProject({
    "main.tab": `import { label } from "./label.tab"
view { <p>{label}</p> }`,
    "label.tab": `export let label = "hello"`,
  });
  try {
    const result = await bundle(project.entry);
    assert.ok(result.map);
    assert.deepEqual(result.map.sources.sort(), ["label.tab", "main.tab"]);
    assert.equal(result.map.sourcesContent.length, result.map.sources.length);
    assert.match(result.js, /sourceMappingURL=app\.js\.map/);
  } finally {
    await project.cleanup();
  }
});

test("buildToDisk writes app.js, its map and index.html", async () => {
  const project = await createProject({ "main.tab": `view { <h1>hi</h1> }` });
  const outDir = await mkdtemp(path.join(os.tmpdir(), "tab-build-"));
  try {
    const { buildToDisk } = await import("../src/bundler.js");
    const result = await buildToDisk(project.entry, { outDir, title: "Built" });
    const js = await readFile(path.join(outDir, "app.js"), "utf8");
    const html = await readFile(path.join(outDir, "index.html"), "utf8");
    const map = JSON.parse(await readFile(path.join(outDir, "app.js.map"), "utf8"));
    assert.match(js, /\$require\("main\.tab"\)/);
    assert.match(html, /<title>Built<\/title>/);
    assert.equal(map.version, 3);
    assert.equal(result.files.length, 2);
  } finally {
    await rm(outDir, { recursive: true, force: true });
    await project.cleanup();
  }
});

test("transformModule rewrites the runtime's ESM subset", () => {
  const output = transformModule(
    `import { toArray } from "./stdlib.js";
export const answer = 42;
export async function later() { return answer; }
export * from "./stdlib.js";`,
    { resolve: (specifier) => specifier.replace(".js", ".bundle") },
  );
  assert.match(output, /const \{ toArray \} = \$require\("\.\/stdlib\.bundle"\);/);
  assert.match(output, /const answer = 42;/);
  assert.match(output, /async function later\(\)/);
  assert.match(output, /Object\.assign\(\$exports, \$require\("\.\/stdlib\.bundle"\)\);/);
  assert.match(output, /Object\.defineProperty\(\$exports, "later"/);
});

test("bundling fails clearly for imports outside the project", async () => {
  const project = await createProject({ "main.tab": `import { x } from "./nope.tab"\nview { <p>{x}</p> }` });
  try {
    await assert.rejects(() => bundle(project.entry), /Cannot find file '\.\/nope\.tab'/);
  } finally {
    await project.cleanup();
  }
});
