import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";
import { compileSource, RUNTIME_FILE } from "../src/compiler.js";
import { installDom } from "./harness.js";

const runtimeURL = pathToFileURL(RUNTIME_FILE).href;

/** Compile a source string to a throwaway module and import it. */
async function load(dir, name, source, moduleId) {
  const file = path.join(dir, `${name}.js`);
  const result = compileSource(source, {
    filename: file,
    moduleId,
    runtimePath: runtimeURL,
    format: "esm",
  });
  await writeFile(file, result.code, "utf8");
  await import(`${pathToFileURL(file).href}?t=${Date.now()}${Math.random()}`);
}

const V1 = `state count = 0
view {
  <main>
    <h1>v1</h1>
    <p>{count}</p>
    <button on:click={add}>add</button>
  </main>
}
do add() { count = count + 1 }`;

const V2 = `state count = 0
view {
  <main>
    <h1>v2</h1>
    <p>{count}</p>
    <button on:click={add}>add</button>
  </main>
}
do add() { count = count + 1 }`;

test("a hot reload swaps the view and keeps state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-hmr-"));
  const dom = installDom();
  globalThis.__tabDev = true;
  try {
    await load(dir, "main-v1", V1, "main.tab");
    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector("h1").textContent, "v1");
    assert.equal(dom.root.querySelector("p").textContent, "2");

    await load(dir, "main-v2", V2, "main.tab");
    assert.equal(dom.root.querySelector("h1").textContent, "v2", "the new view is mounted");
    assert.equal(dom.root.querySelector("p").textContent, "2", "the counter survived the reload");
    assert.equal(dom.root.querySelectorAll("main").length, 1, "the old app was disposed");
  } finally {
    delete globalThis.__tabDev;
    delete globalThis.__tabDevState;
    dom.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test("component state survives a reload too", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-hmr-"));
  const dom = installDom();
  globalThis.__tabDev = true;
  const app = (label, counterFile) => `import { Counter } from "./${counterFile}.js"
view { <section><h2>${label}</h2><Counter /></section> }`;
  const counter = (label) => `export do Counter() {
  state hits = 0
  view { <div><span>${label}</span><button on:click={hit}>{hits}</button></div> }
  do hit() { hits = hits + 1 }
}`;
  try {
    await load(dir, "counter-a", counter("one"), "counter.tab");
    await load(dir, "main-a", app("first", "counter-a"), "main.tab");
    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector("button").textContent, "1");

    await load(dir, "counter-b", counter("two"), "counter.tab");
    await load(dir, "main-b", app("second", "counter-b"), "main.tab");
    assert.equal(dom.root.querySelector("h2").textContent, "second");
    assert.equal(dom.root.querySelector("span").textContent, "two");
    assert.equal(dom.root.querySelector("button").textContent, "1", "component state is kept");
  } finally {
    delete globalThis.__tabDev;
    delete globalThis.__tabDevState;
    dom.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});

test("without dev mode a fresh module starts from its initial state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-hmr-"));
  const dom = installDom();
  try {
    await load(dir, "prod-v1", V1, "main.tab");
    const button = dom.root.querySelector("button");
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(dom.root.querySelector("p").textContent, "1");

    await load(dir, "prod-v2", V2, "main.tab");
    assert.equal(dom.root.querySelector("h1").textContent, "v2");
    assert.equal(dom.root.querySelector("p").textContent, "0", "state is per mount outside dev mode");
  } finally {
    dom.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
});
