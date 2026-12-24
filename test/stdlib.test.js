import test from "node:test";
import assert from "node:assert/strict";
import { push, pop, filter, map, join, store, fetchJSON, navigate, toArray } from "../runtime/stdlib.js";
import { renderTab, installDom } from "./harness.js";

test("list helpers return new arrays and never mutate", () => {
  const list = ["a", "b"];
  assert.deepEqual(push(list, "c"), ["a", "b", "c"]);
  assert.deepEqual(pop(list), ["a"]);
  assert.deepEqual(list, ["a", "b"], "the input list is untouched");
  assert.deepEqual(filter([1, 2, 3, 4], (n) => n % 2 === 0), [2, 4]);
  assert.deepEqual(map([1, 2], (n) => n * 2), [2, 4]);
  assert.equal(join(["a", "b"], " + "), "a + b");
  assert.equal(join(["a", "b"]), "a, b");
});

test("helpers tolerate null and non-arrays", () => {
  assert.deepEqual(push(null, 1), [1]);
  assert.deepEqual(filter(null, () => true), []);
  assert.equal(join(null), "");
  assert.deepEqual(toArray("solo"), ["solo"]);
});

test("stdlib functions are callable from Tab without imports", async () => {
  const app = await renderTab(`state items = ["clean", "code"]
do add() { items = push(items, "ship") }
do drop() { items = pop(items) }
view {
  <div>
    <button class="add" on:click={add}>add</button>
    <button class="drop" on:click={drop}>drop</button>
    <p>{join(filter(items, do(item) { return item !== "code" }), "|")}</p>
    <span>{join(map(items, do(item) { return item.length }), ",")}</span>
  </div>
}`);
  try {
    assert.equal(app.find("p").textContent, "clean|ship".replace("|ship", ""));
    assert.equal(app.find("p").textContent, "clean");
    app.click("button.add");
    assert.equal(app.find("p").textContent, "clean|ship");
    assert.equal(app.find("span").textContent, "5,4,4");
    app.click("button.drop");
    assert.equal(app.find("p").textContent, "clean");
  } finally {
    app.cleanup();
  }
});

test("fetchJSON resolves with parsed JSON and rejects on http errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: url !== "https://example.test/fail",
    status: url === "https://example.test/fail" ? 500 : 200,
    statusText: "Internal Server Error",
    text: async () => JSON.stringify({ name: "tab" }),
  });
  try {
    assert.deepEqual(await fetchJSON("https://example.test/ok"), { name: "tab" });
    await assert.rejects(() => fetchJSON("https://example.test/fail"), /Request failed \(500/);
  } finally {
    if (original) globalThis.fetch = original;
    else delete globalThis.fetch;
  }
});

test("store persists through localStorage and is reactive", async () => {
  const app = await renderTab(`state todos = store("todos", [])
do add() { todos = push(todos, "task " + (todos.length + 1)) }
view { <div><button on:click={add}>add</button>{join(todos, ",")}</div> }`);
  try {
    app.click("button");
    app.click("button");
    assert.equal(app.find("div").textContent, "addtask 1,task 2");
    assert.equal(app.localStorage.getItem("todos"), JSON.stringify(["task 1", "task 2"]));
  } finally {
    app.cleanup();
  }
});

test("store reads persisted values on mount", async () => {
  const app = await renderTab(`state prefs = store("prefs", { theme: "light" })
view { <p>{prefs.theme}</p> }`, {
    setup: (env) => env.localStorage.setItem("prefs", JSON.stringify({ theme: "dark" })),
  });
  try {
    assert.equal(app.find("p").textContent, "dark");
  } finally {
    app.cleanup();
  }
});

test("navigate writes the hash", () => {
  const dom = installDom();
  try {
    navigate("/about");
    assert.equal(globalThis.location.hash, "#/about");
    navigate("#/home");
    assert.equal(globalThis.location.hash, "#/home");
  } finally {
    dom.cleanup();
  }
});
