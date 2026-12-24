import test from "node:test";
import assert from "node:assert/strict";
import { createProject, renderProject } from "./harness.js";
import { loadGraph } from "../src/compiler.js";
import { TabError } from "../src/diagnose.js";

test("a project is a folder of .tab files: imports work across files", async () => {
  const project = await createProject({
    "main.tab": `import { shout } from "./lib/text.tab"
state name = "tab"
view { <h1>{shout(name)}</h1> }`,
    "lib/text.tab": `export do shout(value) {
  return value.toUpperCase()
}`,
  });
  const app = await renderProject(project.entry);
  try {
    assert.equal(app.find("h1").textContent, "TAB");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("components can be imported and used as tags", async () => {
  const project = await createProject({
    "main.tab": `import { Counter } from "./components/counter.tab"
view { <main><Counter step={3} /></main> }`,
    "components/counter.tab": `export do Counter(step) {
  state count = 0
  view { <button on:click={do() { count = count + step }}>{count}</button> }
}`,
  });
  const app = await renderProject(project.entry);
  try {
    const button = app.find("button");
    button.dispatchEvent({ type: "click", target: button });
    button.dispatchEvent({ type: "click", target: button });
    assert.equal(app.find("button").textContent, "6");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("imports can be renamed and used as a namespace", async () => {
  const project = await createProject({
    "main.tab": `import { greeting as hello } from "./words.tab"
import * as words from "./words.tab"
view { <p>{hello} {words.greeting}</p> }`,
    "words.tab": `export let greeting = "hey"`,
  });
  const app = await renderProject(project.entry);
  try {
    assert.equal(app.find("p").textContent, "hey hey");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("re-exports pass a module through", async () => {
  const project = await createProject({
    "main.tab": `import { total } from "./lib/index.tab"
view { <p>{total([1, 2, 3])}</p> }`,
    "lib/index.tab": `export { sum as total } from "./math.tab"`,
    "lib/math.tab": `export do sum(numbers) {
  let result = 0
  for (number of numbers) {
    result = result + number
  }
  return result
}`,
  });
  const app = await renderProject(project.entry);
  try {
    assert.equal(app.find("p").textContent, "6");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("exported values are live bindings", async () => {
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
  const app = await renderProject(project.entry);
  try {
    assert.equal(app.find("p").textContent, "1");
    app.click("p");
    assert.equal(app.find("p").textContent, "2");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("module state is shared by every component in that file", async () => {
  const project = await createProject({
    "main.tab": `import { Bump, Show } from "./counter.tab"
view { <div><Bump /><Bump /><Show /></div> }`,
    "counter.tab": `state count = 0
export do Bump() {
  view { <button on:click={do() { count = count + 1 }}>+</button> }
}
export do Show() {
  view { <p>{count}</p> }
}`,
  });
  const app = await renderProject(project.entry);
  try {
    const buttons = app.findAll("button");
    buttons[0].dispatchEvent({ type: "click", target: buttons[0] });
    buttons[1].dispatchEvent({ type: "click", target: buttons[1] });
    assert.equal(app.find("p").textContent, "2");
  } finally {
    await app.dispose();
    await project.cleanup();
  }
});

test("the module graph is loaded in dependency order", async () => {
  const project = await createProject({
    "main.tab": `import { a } from "./a.tab"
export let root = a`,
    "a.tab": `import { b } from "./b.tab"
export let a = b + 1`,
    "b.tab": `export let b = 1`,
  });
  try {
    const graph = await loadGraph(project.entry);
    assert.deepEqual(graph.order.map((module) => module.id.split("/").at(-1)), ["b.tab", "a.tab", "main.tab"]);
  } finally {
    await project.cleanup();
  }
});

test("circular imports are reported with the cycle", async () => {
  const project = await createProject({
    "main.tab": `import { a } from "./a.tab"
view { <p>{a}</p> }`,
    "a.tab": `import { b } from "./b.tab"
export let a = b`,
    "b.tab": `import { a } from "./a.tab"
export let b = a`,
  });
  try {
    await assert.rejects(
      () => loadGraph(project.entry),
      (error) => error instanceof TabError && /Circular import/.test(error.message) && /a\.tab/.test(error.message),
    );
  } finally {
    await project.cleanup();
  }
});

test("missing imports name the file that asked for them", async () => {
  const project = await createProject({
    "main.tab": `import { missing } from "./nope.tab"
view { <p>{missing}</p> }`,
  });
  try {
    await assert.rejects(
      () => loadGraph(project.entry),
      (error) => error instanceof TabError && /Cannot find file '\.\/nope\.tab'/.test(error.message),
    );
  } finally {
    await project.cleanup();
  }
});

test("importing a name that is not exported fails at import time", async () => {
  const project = await createProject({
    "main.tab": `import { nope } from "./words.tab"
view { <p>{nope}</p> }`,
    "words.tab": `export let yes = 1`,
  });
  const app = await renderProject(project.entry).then(
    () => assert.fail("should have failed"),
    (error) => error,
  );
  try {
    assert.match(String(app.message ?? app), /does not provide an export named 'nope'|not defined/);
  } finally {
    await project.cleanup();
  }
});
