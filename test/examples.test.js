import test from "node:test";
import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "../src/bundler.js";
import { installDom } from "./harness.js";
import { loadGraph } from "../src/compiler.js";
import { runTypeCheck } from "../src/check.js";

const examplesDir = fileURLToPath(new URL("../examples", import.meta.url));

async function exampleNames() {
  const entries = await readdir(examplesDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/**
 * Bundle an example and run it in a fresh fake DOM. Timers are recorded
 * instead of scheduled so a test cannot leave an interval running forever.
 */
async function run(name) {
  const entry = path.join(examplesDir, name, "main.tab");
  const result = await bundle(entry, { root: path.join(examplesDir, name) });
  const dom = installDom({ location: { hash: "" } });
  const timers = [];
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (fn) => timers.push(fn);
  globalThis.clearInterval = () => {};
  try {
    new Function(result.js)();
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  }
  dom.timers = timers;
  return dom;
}

test("every example compiles, mounts and has a stylesheet", async () => {
  const names = await exampleNames();
  assert.ok(names.length >= 6, `expected several examples, found ${names.length}`);
  for (const name of names) {
    const css = await stat(path.join(examplesDir, name, "styles.css")).then((info) => info.isFile(), () => false);
    assert.ok(css, `${name} should ship a styles.css`);
    const dom = await run(name);
    try {
      assert.ok(dom.root.innerHTML.trim().length > 0, `${name} rendered nothing`);
      assert.ok(dom.root.querySelector("main"), `${name} rendered no main element`);
    } finally {
      dom.cleanup();
    }
  }
});

test("the counter example adds up", async () => {
  const dom = await run("counter");
  try {
    const buttons = dom.root.querySelectorAll("button");
    assert.equal(dom.root.querySelectorAll(".counter").length, 3);
    assert.equal(dom.root.querySelector(".value").textContent, "0");
    buttons[0].dispatchEvent({ type: "click", target: buttons[0] });
    buttons[0].dispatchEvent({ type: "click", target: buttons[0] });
    assert.equal(dom.root.querySelectorAll(".value")[0].textContent, "2");
    // The second counter starts at 10 and has no Reset button yet.
    assert.equal(dom.root.querySelectorAll(".value")[1].textContent, "10");
    assert.equal(dom.root.querySelectorAll(".value")[2].textContent, "0");
  } finally {
    dom.cleanup();
  }
});

test("the todo example adds, toggles and removes items", async () => {
  const dom = await run("todo");
  try {
    const input = dom.root.querySelector("input");
    input.value = "write docs";
    input.dispatchEvent({ type: "input", target: input });
    const form = dom.root.querySelector("form");
    form.dispatchEvent({ type: "submit", target: form, preventDefault() {} });
    const items = dom.root.querySelectorAll("li");
    assert.equal(items.length, 1);
    assert.match(items[0].textContent, /write docs/);

    const checkbox = items[0].querySelector("input");
    assert.equal(checkbox.checked, false);
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: "change", target: checkbox });
    assert.equal(dom.root.querySelector("li").className.includes("done"), true);

    const remove = dom.root.querySelectorAll("li button")[0];
    remove.dispatchEvent({ type: "click", target: remove });
    assert.equal(dom.root.querySelectorAll("li").length, 0);
    assert.match(dom.root.querySelector(".empty").textContent, /Nothing yet/);
  } finally {
    dom.cleanup();
  }
});

test("the form example validates before it sends", async () => {
  const dom = await run("form");
  try {
    const form = dom.root.querySelector("form");
    form.dispatchEvent({ type: "submit", target: form, preventDefault() {} });
    assert.match(dom.root.querySelector(".hint").textContent, /Tell us your name/);

    const [name, email] = dom.root.querySelectorAll("input");
    name.value = "Ada";
    name.dispatchEvent({ type: "input", target: name });
    assert.match(dom.root.querySelector(".hint").textContent, /email looks incomplete/i);

    email.value = "ada@example.com";
    email.dispatchEvent({ type: "input", target: email });
    assert.match(dom.root.querySelector(".hint").textContent, /looks good/i);

    const submit = dom.root.querySelector("form");
    submit.dispatchEvent({ type: "submit", target: submit, preventDefault() {} });
    assert.match(dom.root.querySelector(".ok").textContent, /Thanks, Ada/);
  } finally {
    dom.cleanup();
  }
});

test("the timer example ticks and pauses", async () => {
  const dom = await run("timer");
  try {
    assert.equal(dom.timers.length, 1, "onMount started one interval");
    dom.timers[0]();
    dom.timers[0]();
    assert.equal(dom.root.querySelector(".clock").textContent, "2s");

    const pause = dom.root.querySelector("button");
    pause.dispatchEvent({ type: "click", target: pause });
    dom.timers[0]();
    assert.equal(dom.root.querySelector(".clock").textContent, "2s", "a paused timer stops counting");
    assert.equal(dom.root.querySelector("button").textContent, "Resume");
  } finally {
    dom.cleanup();
  }
});

test("the layout example passes children into a component", async () => {
  const dom = await run("layout");
  try {
    const cards = dom.root.querySelectorAll(".card");
    assert.equal(cards.length, 2);
    assert.equal(cards[0].querySelectorAll("li").length, 2);
    assert.match(cards[1].textContent, /2 notes stored/);
  } finally {
    dom.cleanup();
  }
});

test("the router example reads the hash on start", async () => {
  const dom = await run("router");
  try {
    assert.match(dom.root.querySelector("h1").textContent, /Home/);
    const about = dom.root.querySelectorAll("nav button")[1];
    about.dispatchEvent({ type: "click", target: about });
    assert.match(dom.root.querySelector("h1").textContent, /About/);
  } finally {
    dom.cleanup();
  }
});

test("every example type checks cleanly", async () => {
  for (const name of await exampleNames()) {
    const entry = path.join(examplesDir, name, "main.tab");
    const graph = await loadGraph(entry, { root: path.join(examplesDir, name) });
    for (const module of graph.order) {
      const problems = runTypeCheck(module.source, { filename: module.id });
      assert.deepEqual(problems.map((problem) => problem.message), [], `${name}/${module.id} should type check`);
    }
  }
});
