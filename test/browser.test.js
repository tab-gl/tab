// Real-DOM tests: the built browser bundle is evaluated inside jsdom, which
// parses the page with a real HTML parser, runs a real CSS selector engine and
// dispatches real DOM events. That is much closer to a browser than the fake
// DOM in harness.js — but it is still not a browser engine: no layout, no CSP,
// no network loading of `<script src>`. Those are covered by
// test/browser/chromium.test.js, which needs Playwright and a Chromium binary.
//
// jsdom is a development-only dependency. When it is not installed these tests
// skip with a message instead of failing, so `node --test` works on a clean
// checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDist } from "../src/dist.js";

let JSDOM = null;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  JSDOM = null;
}

const skip = JSDOM ? false : "jsdom is not installed — run `npm install` to check the bundle in a real DOM";
const TAGS = [
  "box", "row", "col", "stack", "card", "wrap", "grid",
  "text", "head", "sub", "label", "code", "note",
  "btn", "field", "picker", "check", "toggle", "range", "form",
  "list", "item", "table", "cell",
  "pic", "icon", "video", "avatar",
  "link", "nav", "tab", "popup",
];

let workDir = null;
let bundle = null;

test.before(async () => {
  if (!JSDOM) return;
  workDir = await mkdtemp(path.join(os.tmpdir(), "tab-jsdom-"));
  const built = await buildDist({ outFile: path.join(workDir, "tab.js") });
  bundle = await readFile(built.outFile, "utf8");
});

test.after(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

/** A page that loads the bundle from an inline script while parsing, like a
 *  `<script src>` in `<head>`: readyState is "loading" at that moment. */
function loadWhileParsing(body, { capture = false } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><head><script>window.__readyWhenBundleRan = document.readyState;</script><script>${bundle}</script></head><body>${body}</body></html>`,
    {
      runScripts: "dangerously",
      url: "http://localhost/",
    },
  );
  const errors = [];
  if (capture) {
    dom.window.console.error = (...args) => errors.push(args.map(String).join(" "));
  }
  return { dom, errors };
}

/** A page whose DOM is complete before the bundle arrives (the `defer` case). */
function loadAfterParse(body, { capture = false } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    runScripts: "dangerously",
    url: "http://localhost/",
  });
  const errors = [];
  if (capture) dom.window.console.error = (...args) => errors.push(args.map(String).join(" "));
  dom.window.eval(bundle);
  return { dom, errors };
}

function whenLoaded(dom) {
  return new Promise((resolve) => {
    if (dom.window.document.readyState === "complete") resolve();
    else dom.window.addEventListener("load", () => resolve(), { once: true });
  });
}

function close(dom) {
  dom.window.close();
}

test("the bundle mounts inside a page that is still parsing", { skip }, async () => {
  const { dom } = loadWhileParsing(`<div id="app"></div>
<script type="text/tab">view { <box><text>Hello</text></box> }</script>`);
  try {
    // The bundle ran while the document was still parsing, so the programs in
    // the body did not exist yet: mounting can only have happened later, on
    // DOMContentLoaded. Content appearing at all proves the deferred path ran.
    assert.equal(dom.window.__readyWhenBundleRan, "loading");
    assert.equal(dom.window.document.querySelector("#app").innerHTML, "", "nothing is mounted during parsing");
    await whenLoaded(dom);
    const app = dom.window.document.querySelector("#app");
    assert.match(app.innerHTML, /class="tab-box"/);
    assert.match(app.textContent, /Hello/);
  } finally {
    close(dom);
  }
});

test("the bundle mounts when it arrives after parsing", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>
<script type="text/tab">view { <text>Late but fine</text> }</script>`);
  try {
    assert.equal(dom.window.document.readyState, "interactive");
    assert.match(dom.window.document.querySelector("#app").textContent, /Late but fine/);
  } finally {
    close(dom);
  }
});

test("all 32 tags render real elements with real classes", { skip }, async () => {
  const source = TAGS.map((tag) => {
    const kids = { check: "Tick", toggle: "On", picker: '<option value="a">A</option>', code: "x = 1", grid: "<text>a</text>" }[tag] ?? "";
    return `  <${tag}>${kids}</${tag}>`;
  }).join("\n");
  const { dom } = loadAfterParse(`<div id="app"></div>\n<script type="text/tab">view {\n${source}\n}\n</script>`);
  try {
    const document = dom.window.document;
    const expected = {
      box: ["div", "tab-box"], row: ["div", "tab-row"], col: ["div", "tab-col"], stack: ["div", "tab-stack"],
      card: ["section", "tab-card"], wrap: ["div", "tab-wrap"], grid: ["div", "tab-grid"],
      text: ["p", "tab-text"], head: ["h2", "tab-head"], sub: ["p", "tab-sub"], label: ["label", "tab-label"],
      code: ["pre", "tab-code"], note: ["p", "tab-note"],
      btn: ["button", "tab-btn"], field: ["input", "tab-field"], picker: ["select", "tab-picker"],
      check: ["label", "tab-check"], toggle: ["label", "tab-toggle"], range: ["input", "tab-range"], form: ["form", "tab-form"],
      list: ["ul", "tab-list"], item: ["li", "tab-item"], table: ["table", "tab-table"], cell: ["td", "tab-cell"],
      pic: ["img", "tab-pic"], icon: ["span", "tab-icon"], video: ["video", "tab-video"], avatar: ["img", "tab-avatar"],
      link: ["a", "tab-link"], nav: ["nav", "tab-nav"], tab: ["button", "tab-tab"], popup: ["div", "tab-popup"],
    };
    for (const [tag, [element, className]] of Object.entries(expected)) {
      const nodes = document.querySelectorAll(`.${className}`);
      assert.ok(nodes.length >= 1, `<${tag}> should render .${className}`);
      assert.equal(nodes[0].tagName.toLowerCase(), element, `<${tag}> should render a <${element}>`);
    }
  } finally {
    close(dom);
  }
});

test("state changes re-render through real events", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>
<script type="text/tab">state n = 0
view { <box><btn on:click={n = n + 1}>{n}</btn><text>Count: {n}</text></box> }
</script>`);
  try {
    const document = dom.window.document;
    const button = document.querySelector("button");
    const click = () => button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(button.textContent, "0");
    click();
    click();
    assert.equal(button.textContent, "2");
    assert.equal(document.querySelector("p").textContent, "Count: 2");
  } finally {
    close(dom);
  }
});

test("two programs in one page keep their own state", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="left"></div><div id="right"></div>
<script type="text/tab" data-mount="#left">state n = 0
view { <btn on:click={n = n + 1}>left {n}</btn> }
</script>
<script type="text/tab" data-mount="#right">state n = 0
view { <btn on:click={n = n + 1}>right {n}</btn> }
</script>`);
  try {
    const document = dom.window.document;
    const left = document.querySelector("#left button");
    const right = document.querySelector("#right button");
    left.click();
    left.click();
    assert.equal(left.textContent, "left 2");
    assert.equal(right.textContent, "right 0");
  } finally {
    close(dom);
  }
});

test("one failing program does not stop the others", { skip }, async () => {
  const { dom, errors } = loadAfterParse(`<div id="app"></div><div id="ok"></div>
<script type="text/tab">view { <box> }</script>
<script type="text/tab" data-mount="#ok">view { <text>still here</text> }</script>`, { capture: true });
  try {
    const document = dom.window.document;
    assert.equal(document.querySelectorAll(".tab-error").length, 1);
    assert.match(document.querySelector(".tab-error").textContent, /Unclosed tag <box>/);
    assert.match(document.querySelector("#ok").textContent, /still here/);
    assert.ok(errors.length >= 1, "the failure is also reported in the console");
  } finally {
    close(dom);
  }
});

test("a page without #app gets a container next to its script", { skip }, async () => {
  const { dom } = loadAfterParse(`<p id="before">Above</p>
<script type="text/tab">view { <text>Beside</text> }</script>
<p id="after">Below</p>`);
  try {
    const document = dom.window.document;
    const fallback = document.querySelector("[data-tab-fallback]");
    assert.ok(fallback, "a container was created");
    assert.equal(fallback.previousElementSibling, document.querySelector("script"));
    assert.match(fallback.textContent, /Beside/);
    assert.equal(document.querySelector("#before").textContent, "Above");
    assert.equal(document.querySelector("#after").textContent, "Below");
  } finally {
    close(dom);
  }
});

test("dispose removes the instance from a real DOM", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>`);
  try {
    const document = dom.window.document;
    const handle = dom.window.Tab.mount("#app", "state n = 0\n\nview { <btn on:click={n = n + 1}>{n}</btn> }");
    const button = document.querySelector("button");
    button.click();
    assert.equal(button.textContent, "1");

    assert.equal(handle.dispose(), true);
    assert.equal(document.querySelectorAll(".tab-root").length, 0);
    assert.equal(document.querySelector("button"), null);

    // Clicking the detached node must not throw or re-render.
    assert.doesNotThrow(() => button.click());
    assert.equal(button.textContent, "1");
    assert.equal(handle.dispose(), false);
  } finally {
    close(dom);
  }
});

test("Tab.compile and Tab.formatError work in a real window", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>`);
  try {
    const Tab = dom.window.Tab;
    const result = Tab.compile("state n = 0\n\nview { <box>{n}</box> }", { filename: "page.tab" });
    assert.match(result.code, /\$tab\.ui\("box"/);
    assert.equal(dom.window.document.querySelector("#app").innerHTML, "", "compile mounts nothing");

    let error = null;
    try {
      Tab.compile("view {\n  <box>\n}\n", { filename: "bad.tab" });
    } catch (thrown) {
      error = thrown;
    }
    assert.ok(error, "a broken program throws");
    assert.equal(error.line, 2);
    const text = Tab.formatError(error);
    assert.match(text, /bad\.tab:2:\d+/);
    assert.match(text, /\^/);
  } finally {
    close(dom);
  }
});

test("Tab.init finds scripts added after the page loaded", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>`);
  try {
    const document = dom.window.document;
    const Tab = dom.window.Tab;
    const script = document.createElement("script");
    script.type = "text/tab";
    script.textContent = "view { <text>added later</text> }";
    document.body.appendChild(script);
    assert.equal(document.querySelectorAll(".tab-root").length, 0);
    const handles = Tab.init();
    assert.equal(handles.length, 1);
    assert.match(document.querySelector("#app").textContent, /added later/);
    assert.equal(Tab.init().length, 0, "a second scan mounts nothing twice");
  } finally {
    close(dom);
  }
});

test("a script URL is dropped and text is escaped in a real DOM", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>
<script type="text/tab">state payload = "javascript:alert(1)"
state text = "<img src=x onerror=alert(1)>"
view { <box><link href={payload}>{payload}</link><text>{text}</text></box> }
</script>`);
  try {
    const document = dom.window.document;
    const link = document.querySelector("a");
    assert.equal(link.getAttribute("href"), null, "the javascript: URL never lands on the element");
    assert.equal(document.querySelector("img"), null, "the payload is text, not an element");
    assert.equal(document.querySelector("p").textContent, "<img src=x onerror=alert(1)>");
  } finally {
    close(dom);
  }
});

test("only Tab is added to the window", { skip }, async () => {
  const { dom } = loadAfterParse(`<div id="app"></div>`);
  try {
    const leaked = ["$modules", "$require", "$cache", "$runtime", "tab", "TabCompiler"].filter((name) => name in dom.window && name !== "tab");
    assert.deepEqual(leaked, []);
    assert.equal(dom.window.Tab.version, JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version);
  } finally {
    close(dom);
  }
});
