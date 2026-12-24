// The official UI tag vocabulary: what the compiler emits, what the runtime
// renders, and the checks that keep the vocabulary exact.
import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/codegen.js";
import { format } from "../src/formatter.js";
import { runTypeCheck } from "../src/check.js";
import { TabError } from "../src/diagnose.js";
import { renderTab } from "./harness.js";
import { UI_TAGS, UI_TAG_NAMES, uiCSS } from "../runtime/ui.js";
import * as runtime from "../runtime/runtime.js";

const TAGS = [
  "box", "row", "col", "stack", "card", "wrap", "grid",
  "text", "head", "sub", "label", "code", "note",
  "btn", "field", "picker", "check", "toggle", "range", "form",
  "list", "item", "table", "cell",
  "pic", "icon", "video", "avatar",
  "link", "nav", "tab", "popup",
];

/** Children that make each tag meaningful in a render test. */
const KIDS = {
  check: "Tick",
  toggle: "On",
  picker: '<option value="a">A</option>',
  code: "let x = 1",
  grid: "<text>a</text>",
};

function source(tag, attributes = "") {
  return `view {\n  <${tag}${attributes ? ` ${attributes}` : ""}>${KIDS[tag] ?? ""}</${tag}>\n}\n`;
}

test("the vocabulary is the documented 32 tags, in documentation order", () => {
  assert.deepEqual(UI_TAG_NAMES, TAGS);
  assert.equal(UI_TAG_NAMES.length, 32);
  assert.equal(Object.keys(UI_TAGS).length, 32);
});

test("no aliases exist: img, pick, select and dialog are not Tab tags", () => {
  for (const alias of ["img", "pick", "select", "dialog"]) {
    assert.equal(UI_TAGS[alias], undefined, `<${alias}> must not be a UI tag`);
  }
  const code = compile('view {\n  <img src="/a.png" />\n}\n', { format: "module" }).code;
  assert.ok(code.includes('$tab.el("img"'), "HTML elements stay plain elements, not aliases");
});

test("the compiler emits $tab.ui for every official tag and never a second render path", () => {
  for (const tag of TAGS) {
    const { code } = compile(source(tag), { format: "module", filename: `${tag}.tab` });
    assert.ok(code.includes(`$tab.ui("${tag}"`), `<${tag}> should compile to $tab.ui, got: ${code}`);
    assert.ok(!code.includes(`$tab.el("${tag}"`), `<${tag}> must not also compile to $tab.el`);
  }
  const plain = compile("view {\n  <div>hi</div>\n}\n", { format: "module" }).code;
  assert.ok(plain.includes('$tab.el("div"'), "plain HTML elements still go through $tab.el");
});

test("every tag renders its element and its class", async () => {
  const body = TAGS.map((tag) => `  <${tag}>${KIDS[tag] ?? ""}</${tag}>`).join("\n");
  const app = await renderTab(`view {\n${body}\n}\n`);
  try {
    for (const [tag, spec] of Object.entries(UI_TAGS)) {
      const found = app.findAll(`.${spec.className}`);
      assert.ok(found.length >= 1, `<${tag}> should render .${spec.className}; html: ${app.html().slice(0, 500)}`);
      assert.equal(found[0].tagName.toLowerCase(), spec.tag, `<${tag}> should render a <${spec.tag}>`);
    }
  } finally {
    app.cleanup();
  }
});

test("children, nesting and attributes survive", async () => {
  const app = await renderTab(`view {
  <box id="outer" class="shadow">
    <row class="tight">
      <card>
        <head level={3}>Title</head>
        <text>Body</text>
      </card>
    </row>
  </box>
}
`);
  try {
    const box = app.find("#outer");
    assert.equal(box.className, "tab-box shadow");
    assert.equal(box.children[0].className, "tab-row tight");
    assert.equal(box.querySelector("section").className, "tab-card");
    assert.equal(box.querySelector("h3").className, "tab-head");
    assert.equal(box.querySelector("h3").textContent, "Title");
    assert.equal(app.text("p"), "Body");
  } finally {
    app.cleanup();
  }
});

test("<col> and <link> take children even though HTML calls them void", async () => {
  const app = await renderTab(`view {
  <col class="menu">
    <link href="/one">One</link>
    <link href="/two">Two</link>
  </col>
}
`);
  try {
    const column = app.find(".tab-col");
    assert.equal(column.tagName.toLowerCase(), "div");
    const links = app.findAll("a.tab-link");
    assert.equal(links.length, 2);
    assert.equal(links[0].getAttribute("href"), "/one");
    assert.equal(links[1].textContent, "Two");
  } finally {
    app.cleanup();
  }
});

test("head level, cell head, item active, tab selected, note tone and avatar size map to markup", async () => {
  const app = await renderTab(`state on = true

view {
  <stack>
    <head level={1}>One</head>
    <head level={6}>Six</head>
    <head>Default</head>
    <table>
      <tr><cell head>Name</cell><cell>Ada</cell></tr>
    </table>
    <list><item active>First</item><item>Second</item></list>
    <nav><tab active={on}>Files</tab><tab>Notes</tab></nav>
    <note tone="warn">Careful</note>
    <avatar src="/ada.png" name="Ada Lovelace" size={40} />
    <icon label="star">*</icon>
  </stack>
}
`);
  try {
    assert.deepEqual(app.findAll("h1").concat(app.findAll("h6")).concat(app.findAll("h2")).map((node) => node.tagName), ["H1", "H6", "H2"]);
    assert.equal(app.find("th").className, "tab-cell");
    assert.equal(app.find("th").getAttribute("head"), null, "the head flag is not an HTML attribute");
    const items = app.findAll("li");
    assert.equal(items[0].getAttribute("data-active"), "true");
    assert.equal(items[1].getAttribute("data-active"), null);
    const tabs = app.findAll(".tab-tab");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(tabs[1].getAttribute("aria-selected"), "false");
    assert.equal(app.find(".tab-note").getAttribute("data-tone"), "warn");
    const avatar = app.find("img.tab-avatar");
    assert.equal(avatar.getAttribute("alt"), "Ada Lovelace");
    assert.match(avatar.style.cssText, /--tab-avatar-size: 40px/);
    assert.equal(app.find(".tab-icon").getAttribute("aria-label"), "star");
  } finally {
    app.cleanup();
  }
});

test("form tags: field types, picker children, checkbox labels, popup open", async () => {
  const app = await renderTab(`state open = false

view {
  <form>
    <field type="email" placeholder="you@example.com" />
    <field />
    <range min={0} max={10} step={2} value={4} />
    <picker value="b">
      <option value="a">A</option>
      <option value="b">B</option>
    </picker>
    <check checked={true}>Remember me</check>
    <toggle>Enabled</toggle>
    <btn type="submit">Send</btn>
    <popup open={open}><text>Panel</text></popup>
    <popup><text>Always</text></popup>
  </form>
}
`);
  try {
    const inputs = app.findAll("input");
    assert.equal(inputs[0].getAttribute("type"), "email");
    assert.equal(inputs[0].getAttribute("placeholder"), "you@example.com");
    assert.equal(inputs[1].getAttribute("type"), null, "a field without a type is a plain input");
    const range = app.find("input.tab-range");
    assert.equal(range.getAttribute("type"), "range");
    assert.equal(range.getAttribute("max"), "10");
    assert.equal(app.find("select").children.length, 2);
    assert.equal(app.find("button[type=submit]").className, "tab-btn");
    const check = app.find("label.tab-check");
    assert.equal(check.children[0].getAttribute("type"), "checkbox");
    assert.equal(check.children[1].textContent, "Remember me");
    assert.ok(app.find("label.tab-toggle"), "toggle is its own label");
    const popups = app.findAll(".tab-popup");
    assert.equal(popups[0].hidden, true);
    assert.equal(popups[0].getAttribute("aria-hidden"), "true");
    assert.equal(popups[1].hidden, false, "a popup is open unless told otherwise");
  } finally {
    app.cleanup();
  }
});

test("media tags: pic, video controls and code blocks", async () => {
  const app = await renderTab(`view {
  <stack>
    <pic src="/a.png" alt="A picture" width={120} />
    <video src="/clip.mp4" />
    <video src="/muted.mp4" controls={false} />
    <code>const x = 1</code>
  </stack>
}
`);
  try {
    const pic = app.find("img.tab-pic");
    assert.equal(pic.getAttribute("src"), "/a.png");
    assert.equal(pic.getAttribute("alt"), "A picture");
    const videos = app.findAll("video");
    assert.equal(videos[0].hasAttribute("controls"), true, "controls default to on");
    assert.equal(videos[1].hasAttribute("controls"), false);
    assert.equal(app.find("pre.tab-code").textContent, "const x = 1");
  } finally {
    app.cleanup();
  }
});

test("grid columns and gaps become CSS variables", async () => {
  const app = await renderTab(`view {
  <grid cols={3} gap="2rem"><text>a</text><text>b</text></grid>
}
`);
  try {
    const grid = app.find(".tab-grid");
    assert.match(grid.style.cssText, /--tab-cols: 3/);
    assert.match(grid.style.cssText, /--tab-gap: 2rem/);
  } finally {
    app.cleanup();
  }
});

test("events on UI tags work with both event spellings and inline statements", async () => {
  const app = await renderTab(`state count = 0

view {
  <box>
    <btn on:click={count = count + 1}>Add</btn>
    <btn class="ten" onclick={count = count + 10}>Add ten</btn>
    <text>Count: {count}</text>
  </box>
}
`);
  try {
    app.click("button");
    assert.equal(app.text("p"), "Count: 1");
    app.click(".ten");
    assert.equal(app.text("p"), "Count: 11");
  } finally {
    app.cleanup();
  }
});

test("reactive expressions inside tags update in place", async () => {
  const app = await renderTab(`state query = ""

view {
  <stack>
    <field value={query} on:input={query = "typed"} />
    <text>Searching for "{query}"</text>
    <btn on:click={query = "go"}>Go</btn>
  </stack>
}
`);
  try {
    const field = app.find("input");
    field.value = "typed";
    field.dispatchEvent({ type: "input", target: field });
    assert.equal(app.text("p"), 'Searching for "typed"');
    app.click("button");
    assert.equal(app.text("p"), 'Searching for "go"');
  } finally {
    app.cleanup();
  }
});

test("two mounted programs keep their own state", async () => {
  const program = `state n = 0

view {
  <box><btn on:click={n = n + 1}>+</btn><text>{n}</text></box>
}
`;
  const first = await renderTab(program, { html: '<div id="first"></div>', mount: "#first" });
  const second = await renderTab(program, { html: '<div id="second"></div>', mount: "#second" });
  try {
    first.click("button");
    first.click("button");
    assert.equal(first.text("p"), "2");
    assert.equal(second.text("p"), "0");
  } finally {
    first.cleanup();
    second.cleanup();
  }
});

test("a disposed app stops rendering on its own state", async () => {
  const app = await renderTab(`state n = 0

view {
  <box><btn on:click={n = n + 1}>{n}</btn></box>
}
`);
  try {
    assert.equal(app.text("button"), "0");
    runtime.dispose("#app");
    app.click("button");
    assert.equal(app.text("button"), "0", "no render happens after disposal");
  } finally {
    app.cleanup();
  }
});

test("invalid markup is reported with a location", () => {
  const cases = [
    ["view {\n  <box><text>hi</box>\n}\n", /Expected '<\/text>'/],
    ["view {\n  <box>\n}\n", /Unclosed tag <box>/],
    ['view {\n  <btn on:click="save">x</btn>\n}\n', /needs a handler/],
  ];
  for (const [code, pattern] of cases) {
    assert.throws(
      () => compile(code, { filename: "bad.tab" }),
      (error) => {
        assert.ok(error instanceof TabError, `expected a TabError for: ${code}`);
        assert.match(error.message, pattern);
        assert.equal(error.filename, "bad.tab");
        assert.ok(error.line >= 1 && error.column >= 1, "the error points at a position");
        return true;
      },
    );
  }
});

test("the runtime rejects an unknown tag loudly instead of rendering nothing", () => {
  assert.throws(() => runtime.ui("nope", {}, []), /Unknown Tab UI tag <nope>/);
});

test("ui() can be called directly, and its stylesheet is one shared string", () => {
  const vnode = runtime.ui("text", { class: "lead" }, ["Hello"]);
  assert.equal(vnode.tag, "p");
  assert.equal(vnode.props.class, "tab-text lead");
  assert.match(uiCSS(), /\.tab-box \{/);
  assert.match(uiCSS(), /\.tab-btn \{/);
});

test("server rendering escapes text and attribute values from UI tags", () => {
  const html = runtime.vnodeToHTML(runtime.ui("box", {}, [
    runtime.ui("text", {}, ["<script>alert(1)</script>"]),
    runtime.ui("field", { value: '" onfocus="alert(1)' }),
    runtime.ui("btn", { title: "<b>" }, ["Safe"]),
  ]));
  assert.ok(!html.includes("<script>alert(1)</script>"), "text is escaped");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!/" onfocus="/.test(html), "attribute values are escaped");
  assert.ok(html.includes("&quot; onfocus=&quot;alert(1)"));
  assert.ok(html.includes('<div class="tab-box">'));
});

test("a UI tag program type checks without complaints", () => {
  const problems = runTypeCheck(`do card(title) {
  view {
    <box><head>{title}</head></box>
  }
}

view {
  <card title="Hi" />
}
`, { filename: "typed.tab" });
  assert.deepEqual(problems, []);
});

test("the formatter writes the canonical on: form and keeps void tags void", () => {
  const out = format(`do app() {
  view { <form><field value={name} onclick={save}></field><pic src="/a.png"></pic></form> }
}
`);
  assert.match(out, /on:click=\{save\}/);
  assert.match(out, /<field value=\{name\} on:click=\{save\}>/);
  assert.ok(!out.includes("</field>"), `a field has no closing tag:\n${out}`);
  assert.match(out, /<pic src="\/a\.png">/);
});
