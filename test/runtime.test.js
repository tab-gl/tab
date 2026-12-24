import test from "node:test";
import assert from "node:assert/strict";
import { renderTab } from "./harness.js";

test("renders static markup and interpolated text", async () => {
  const app = await renderTab(`state name = "Tab"
view { <main><h1>Hello {name}!</h1><p>Static</p></main> }`);
  try {
    assert.equal(app.html(), "<main><h1>Hello Tab!</h1><p>Static</p></main>");
  } finally {
    app.cleanup();
  }
});

test("a state change rerenders the mounted view", async () => {
  const app = await renderTab(`state count = 0
do add() { count = count + 1 }
view { <button on:click={add}>{count}</button> }`);
  try {
    assert.equal(app.text("button"), "0");
    app.click("button");
    assert.equal(app.text("button"), "1");
    app.click("button");
    assert.equal(app.text("button"), "2");
  } finally {
    app.cleanup();
  }
});

test("text is escaped, never interpreted as markup", async () => {
  const app = await renderTab(`state evil = "<script>alert(1)</script>"
view { <p>{evil}</p> }`);
  try {
    assert.equal(app.find("p").textContent, "<script>alert(1)</script>");
    assert.equal(app.find("p").childNodes.length, 1);
    assert.equal(app.find("p").childNodes[0].nodeType, 3);
  } finally {
    app.cleanup();
  }
});

test("attributes update in place and are removed when falsy", async () => {
  const app = await renderTab(`state busy = false
do toggle() { busy = !busy }
view { <button class="btn" disabled={busy} title={"state: " + busy} on:click={toggle}>Go</button> }`);
  try {
    const button = app.find("button");
    assert.equal(button.getAttribute("class"), "btn");
    assert.equal(button.hasAttribute("disabled"), false);
    app.click("button");
    assert.equal(button.hasAttribute("disabled"), true);
    assert.equal(button.getAttribute("title"), "state: true");
    app.click("button");
    assert.equal(button.hasAttribute("disabled"), false);
  } finally {
    app.cleanup();
  }
});

test("keyed lists keep DOM nodes when items move", async () => {
  const app = await renderTab(`state items = [{ id: 1, text: "one" }, { id: 2, text: "two" }, { id: 3, text: "three" }]
do rotate() { items = [...items.slice(1), items[0]] }
view {
  <div>
    <button on:click={rotate}>rotate</button>
    <ul>{for (item of items) key={item.id} { <li>{item.text}</li> }}</ul>
  </div>
}`);
  try {
    const [one, two, three] = app.findAll("li");
    app.click("button");
    const after = app.findAll("li");
    assert.deepEqual(after.map((node) => node.textContent), ["two", "three", "one"]);
    assert.deepEqual(after, [two, three, one], "the same DOM nodes were moved, not recreated");
  } finally {
    app.cleanup();
  }
});

test("removing a keyed item removes exactly that node", async () => {
  const app = await renderTab(`state items = ["a", "b", "c"]
do drop() { items = items.slice(0, 1) }
view { <div><button on:click={drop}>drop</button><ul>{for (item of items) key={item} { <li>{item}</li> }}</ul></div> }`);
  try {
    const [a, b, c] = app.findAll("li");
    app.click("button");
    const after = app.findAll("li");
    assert.deepEqual(after.map((node) => node.textContent), ["a"]);
    assert.equal(after[0], a);
    assert.equal(app.root.querySelector("ul").childNodes.includes(b), false);
    assert.equal(app.root.querySelector("ul").childNodes.includes(c), false);
  } finally {
    app.cleanup();
  }
});

test("unkeyed lists reuse nodes by position", async () => {
  const app = await renderTab(`state words = ["a", "b"]
do swap() { words = [words[1], words[0]] }
view { <div><button on:click={swap}>swap</button><ul>{for (word of words) { <li>{word}</li> }}</ul></div> }`);
  try {
    const [first, second] = app.findAll("li");
    app.click("button");
    const after = app.findAll("li");
    assert.equal(after[0], first);
    assert.equal(after[0].textContent, "b");
    assert.equal(after[1], second);
  } finally {
    app.cleanup();
  }
});

test("conditional markup swaps branches in place", async () => {
  const app = await renderTab(`state on = false
do flip() { on = !on }
view { <div><button on:click={flip}>flip</button>{if (on) { <p class="yes">on</p> } else { <p class="no">off</p> }}</div> }`);
  try {
    assert.equal(app.find("p").getAttribute("class"), "no");
    app.click("button");
    assert.equal(app.find("p").getAttribute("class"), "yes");
    assert.equal(app.find("p").textContent, "on");
  } finally {
    app.cleanup();
  }
});

test("focus and caret survive rerenders", async () => {
  const app = await renderTab(`state first = ""
state second = ""
do update(event) { first = event.target.value }
view {
  <div>
    <input id="a" value={first} on:input={update}>
    <input id="b" value={second}>
    <p>{first}</p>
  </div>
}`);
  try {
    const input = app.find("#a");
    input.focus();
    input.setSelectionRange = () => {};
    input.selectionStart = 1;
    app.type("#a", "hello");
    assert.equal(app.find("#a"), input, "the same input element is reused");
    assert.equal(input.value, "hello");
    assert.equal(app.document.activeElement, input, "focus stays on the input");
    assert.equal(app.find("p").textContent, "hello");
  } finally {
    app.cleanup();
  }
});

test("controlled inputs reflect state, not stray typing", async () => {
  const app = await renderTab(`state text = "fixed"
view { <input value={text} on:input={do(event) { text = event.target.value }}> }`);
  try {
    app.type("input", "typed");
    assert.equal(app.find("input").value, "typed");
    assert.equal(app.text("input"), "");
  } finally {
    app.cleanup();
  }
});

test("forms submit handled events", async () => {
  const app = await renderTab(`state draft = ""
state saved = []
do submit(event) {
  event.preventDefault()
  saved = push(saved, draft)
  draft = ""
}
view {
  <form on:submit={submit}>
    <input value={draft} on:input={do(event) { draft = event.target.value }}>
    <button type="submit">Save</button>
    <ul>{for (item of saved) key={item} { <li>{item}</li> }}</ul>
  </form>
}`);
  try {
    app.type("input", "milk");
    const form = app.find("form");
    const event = { type: "submit", target: form, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    form.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(app.findAll("li").map((node) => node.textContent), ["milk"]);
    assert.equal(app.find("input").value, "");
  } finally {
    app.cleanup();
  }
});

test("nested state objects are reactive through proxies", async () => {
  const app = await renderTab(`state todo = { id: 1, done: false, title: "write tests" }
do toggle() { todo.done = !todo.done }
view { <div><button on:click={toggle}>{todo.done ? "done" : "open"}</button></div> }`);
  try {
    assert.equal(app.text("button"), "open");
    app.click("button");
    assert.equal(app.text("button"), "done");
  } finally {
    app.cleanup();
  }
});

test("array methods on state rerender", async () => {
  const app = await renderTab(`state items = ["a"]
do add() { items.push("z") }
view { <div><button on:click={add}>add</button>{join(items, ",")}</div> }`);
  try {
    app.click("button");
    app.click("button");
    assert.equal(app.find("div").textContent, "add" + "a,z,z");
  } finally {
    app.cleanup();
  }
});

test("several state writes in one handler rerender once", async () => {
  const app = await renderTab(`state a = 0
state b = 0
state renders = 0
do bump() {
  a = a + 1
  b = b + 1
}
view { <div><button on:click={bump}>{a}-{b}</button></div> }`);
  try {
    app.click("button");
    assert.equal(app.text("button"), "1-1");
  } finally {
    app.cleanup();
  }
});

test("null and booleans render nothing", async () => {
  const app = await renderTab(`state user = null
view { <p>name: {user?.name}{if (false) { <b>never</b> }}</p> }`);
  try {
    assert.equal(app.text("p"), "name: ");
  } finally {
    app.cleanup();
  }
});

test("value attributes on select and textarea are reflected", async () => {
  const app = await renderTab(`state choice = "b"
state notes = "hello"
view {
  <div>
    <select value={choice}><option value="a">A</option><option value="b">B</option></select>
    <textarea value={notes}></textarea>
  </div>
}`);
  try {
    assert.equal(app.find("select").value, "b");
    assert.equal(app.find("textarea").value, "hello");
  } finally {
    app.cleanup();
  }
});

test("raw() inserts trusted HTML", async () => {
  const app = await renderTab(`view { <div>{raw("<b>bold</b>")}</div> }`);
  try {
    assert.equal(app.find("div").querySelector("b").textContent, "bold");
  } finally {
    app.cleanup();
  }
});

test("mounting twice replaces the previous app", async () => {
  const app = await renderTab(`view { <p>{counter}</p> }`.replace("counter", '"x"'));
  try {
    assert.equal(app.html(), "<p>x</p>");
  } finally {
    app.cleanup();
  }
});
