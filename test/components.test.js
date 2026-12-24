import test from "node:test";
import assert from "node:assert/strict";
import { renderTab } from "./harness.js";

test("each component instance keeps its own state", async () => {
  const app = await renderTab(`do Counter(step) {
  state count = 0
  view { <div class="counter"><button on:click={do() { count = count + step }}>{count}</button></div> }
}
view { <main><Counter step={1} /><Counter step={10} /></main> }`);
  try {
    const [first, second] = app.findAll("button");
    first.dispatchEvent({ type: "click", target: first });
    first.dispatchEvent({ type: "click", target: first });
    second.dispatchEvent({ type: "click", target: second });
    assert.deepEqual(app.findAll("button").map((node) => node.textContent), ["2", "10"]);
  } finally {
    app.cleanup();
  }
});

test("props update when the parent rerenders", async () => {
  const app = await renderTab(`do Label(text) { view { <span>{text}</span> } }
state name = "first"
view { <div><button on:click={do() { name = name === "first" ? "second" : "first" }}>change</button><Label text={name} /></div> }`);
  try {
    assert.equal(app.find("span").textContent, "first");
    app.click("button");
    assert.equal(app.find("span").textContent, "second");
  } finally {
    app.cleanup();
  }
});

test("props can have defaults", async () => {
  const app = await renderTab(`do Button(label = "Click me", kind = "primary") {
  view { <button class={kind}>{label}</button> }
}
view { <div><Button /><Button label="Save" kind="danger" /></div> }`);
  try {
    const buttons = app.findAll("button");
    assert.equal(buttons[0].textContent, "Click me");
    assert.equal(buttons[0].getAttribute("class"), "primary");
    assert.equal(buttons[1].textContent, "Save");
    assert.equal(buttons[1].getAttribute("class"), "danger");
  } finally {
    app.cleanup();
  }
});

test("a component can call back into its parent with a prop function", async () => {
  const app = await renderTab(`do Pick(onPick) {
  view { <button on:click={do() { onPick("picked") }}>pick</button> }
}
state chosen = "none"
view { <div><Pick onPick={do(value) { chosen = value }} /><p>{chosen}</p></div> }`);
  try {
    assert.equal(app.text("p"), "none");
    app.click("button");
    assert.equal(app.text("p"), "picked");
  } finally {
    app.cleanup();
  }
});

test("children render inside a component through {children}", async () => {
  const app = await renderTab(`do Card(title) {
  view { <section><h2>{title}</h2><div class="body">{children}</div></section> }
}
state clicks = 0
view { <Card title="Hi"><button on:click={do() { clicks = clicks + 1 }}>{clicks}</button></Card> }`);
  try {
    assert.equal(app.find("h2").textContent, "Hi");
    app.click("button");
    assert.equal(app.find(".body button").textContent, "1");
  } finally {
    app.cleanup();
  }
});

test("component state follows its key inside a keyed loop", async () => {
  const app = await renderTab(`do Row(item) {
  state note = "new"
  view { <li>{item.title}: {note}</li> }
}
state items = [{ id: 1, title: "a" }, { id: 2, title: "b" }]
do rotate() { items = [items[1], items[0]] }
view { <div><button on:click={rotate}>rotate</button><ul>{for (item of items) key={item.id} { <Row item={item} /> }}</ul></div> }`);
  try {
    assert.deepEqual(app.findAll("li").map((node) => node.textContent), ["a: new", "b: new"]);
    const [first, second] = app.findAll("li");
    app.click("button");
    const after = app.findAll("li");
    assert.deepEqual(after.map((node) => node.textContent), ["b: new", "a: new"]);
    assert.deepEqual(after, [second, first], "component DOM moves with its key");
  } finally {
    app.cleanup();
  }
});

test("onMount runs once and onCleanup runs when the component goes away", async () => {
  const app = await renderTab(`do Timer() {
  state ticks = 0
  onMount(do() { ticks = 1 })
  onCleanup(do() { cleanupCount = cleanupCount + 1 })
  view { <p>{ticks}</p> }
}
state show = true
state cleanupCount = 0
view { <div><button on:click={do() { show = !show }}>toggle</button>{if (show) { <Timer /> }}{cleanupCount}</div> }`);
  try {
    assert.equal(app.find("p").textContent, "1", "onMount ran after the first render");
    app.click("button");
    assert.equal(app.root.querySelector("p"), null, "the component is gone");
    assert.equal(app.find("div").textContent.endsWith("1"), true, "onCleanup ran");
  } finally {
    app.cleanup();
  }
});

test("deep component trees with sibling components", async () => {
  const app = await renderTab(`do Leaf(value) { view { <i>{value}</i> } }
do Branch(label) { view { <div class="branch"><b>{label}</b><Leaf value={label + "!"} /></div> } }
view { <main><Branch label="one" /><Branch label="two" /></main> }`);
  try {
    assert.equal(app.html(), '<main><div class="branch"><b>one</b><i>one!</i></div><div class="branch"><b>two</b><i>two!</i></div></main>');
  } finally {
    app.cleanup();
  }
});

test("a component without a view still compiles as a plain function", async () => {
  const app = await renderTab(`do double(n) { return n * 2 }
state value = 4
view { <p>{double(value)}</p> }`);
  try {
    assert.equal(app.text("p"), "8");
  } finally {
    app.cleanup();
  }
});

test("components can be declared with no props", async () => {
  const app = await renderTab(`do Footer() { view { <footer>bye</footer> } }
view { <div><Footer /></div> }`);
  try {
    assert.equal(app.html(), "<div><footer>bye</footer></div>");
  } finally {
    app.cleanup();
  }
});
