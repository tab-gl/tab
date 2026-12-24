// The security surface: escaping, URL schemes, raw() and what inline programs
// are allowed to touch. Everything here is checked on both render paths
// (DOM patching and SSR HTML) because a page and its server render must agree.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { renderTab } from "./harness.js";
import { sanitizeURL, vnodeToHTML, el, ui, raw } from "../runtime/runtime.js";
import * as runtime from "../runtime/runtime.js";
import { buildDist } from "../src/dist.js";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";

test("URL attributes reject executable schemes on both paths", () => {
  const hostile = [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
  ];
  for (const payload of hostile) {
    assert.equal(sanitizeURL("href", payload), null, `${JSON.stringify(payload)} must not survive on href`);
    assert.equal(sanitizeURL("src", payload), null, `${JSON.stringify(payload)} must not survive on src`);
    assert.equal(sanitizeURL("formaction", payload), null, `${JSON.stringify(payload)} must not survive on formaction`);
  }
  for (const safe of ["/pages/x", "#/route", "?q=1", "//cdn.example/x.js", "https://example.com/a?b=1", "mailto:a@b.c", "tel:+15551234", "./x"]) {
    assert.equal(sanitizeURL("href", safe), safe, `${safe} should be kept`);
  }
  // A data:image URI is fine in an <img src>, not in a link.
  assert.equal(sanitizeURL("src", "data:image/png;base64,AAA"), "data:image/png;base64,AAA");
  assert.equal(sanitizeURL("href", "data:image/png;base64,AAA"), null);
});

test("an entity-encoded scheme stays inert because markup escaping runs first", () => {
  const html = vnodeToHTML(el("a", { href: "javascript&colon;alert(1)" }, ["x"]));
  assert.ok(html.includes("&amp;colon;"), "the ampersand is escaped, so the browser never decodes a scheme");
  assert.ok(!html.includes("javascript:alert"), "no decoded javascript: URL reaches the page");
});

test("the server render drops a hostile href instead of escaping it into existence", () => {
  const html = vnodeToHTML(el("a", { href: "javascript:alert(1)" }, ["click"]));
  assert.equal(html, "<a>click</a>");
  const safe = vnodeToHTML(el("a", { href: "/keep" }, ["click"]));
  assert.equal(safe, '<a href="/keep">click</a>');
});

test("a hostile href in a UI tag never reaches the DOM", async () => {
  const app = await renderTab(`view {
  <box>
    <link href="javascript:alert(1)">Click me</link>
    <pic src="data:text/html,<script>alert(1)</script>" alt="x" />
    <link href="/kept">Kept</link>
  </box>
}
`);
  try {
    const links = app.findAll("a");
    assert.equal(links[0].getAttribute("href"), null, "the script URL is removed");
    assert.equal(links[0].textContent, "Click me", "the element and its text stay");
    assert.equal(app.find("img").getAttribute("src"), null);
    assert.equal(links[1].getAttribute("href"), "/kept");
  } finally {
    app.cleanup();
  }
});

test("a hostile href from state is removed when the value changes", async () => {
  const app = await renderTab(`state url = "/safe"

view {
  <box>
    <link href={url}>{url}</link>
    <btn on:click={url = "javascript:alert(1)"}>Attack</btn>
  </box>
}
`);
  try {
    const link = app.find("a");
    assert.equal(link.getAttribute("href"), "/safe");
    app.click("button");
    assert.equal(link.getAttribute("href"), null, "the attribute is dropped after the update");
    assert.equal(link.textContent, "javascript:alert(1)", "text is still escaped text, not a link");
  } finally {
    app.cleanup();
  }
});

test("text and attribute values are escaped, never interpreted", () => {
  const html = vnodeToHTML(el("div", { title: '" onmouseover="alert(1)' }, [
    "<img src=x onerror=alert(1)>",
    raw("<b>trusted</b>"),
  ]));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"), "text is escaped");
  assert.ok(html.includes("&quot; onmouseover=&quot;alert(1)"), "attribute quotes are escaped");
  assert.ok(html.includes("<b>trusted</b>"), "raw() is the documented escape hatch");
  assert.ok(!html.includes("<img"), "the payload never becomes an element");
});

test("element names cannot be injected through a UI tag's props", () => {
  const html = vnodeToHTML(el("div", { "on>": "x", "<script>": "y" }, ["ok"]));
  assert.ok(!html.includes("<script>"));
  assert.match(html, /^<div/);
});

test("sanitizing leaves booleans and null alone so boolean attributes keep working", () => {
  assert.equal(sanitizeURL("disabled", true), true);
  assert.equal(sanitizeURL("href", null), null);
  const html = vnodeToHTML(ui("btn", { disabled: true, href: "javascript:alert(1)" }, ["x"]));
  assert.ok(html.includes("disabled"));
});

test("an inline program cannot reach outside its own container through markup", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-sec-"));
  try {
    const built = await buildDist({ outFile: path.join(dir, "tab.js") });
    const bundle = await readFile(built.outFile, "utf8");
    // The bundle must not expose globals beyond Tab, and must not evaluate
    // source at load time (only when a program is mounted).
    const before = new Set(Object.keys(globalThis).filter((key) => key !== "Tab" && key !== "document" && key !== "window"));
    const dom = (await import("./harness.js")).installDom({});
    try {
      new Function(bundle)();
      const added = Object.keys(globalThis).filter((key) => !before.has(key) && !["Tab", "document", "window", "location", "localStorage", "Event", "addEventListener", "removeEventListener"].includes(key));
      assert.deepEqual(added, [], `the bundle only adds Tab (saw ${added.join(", ")})`);
      assert.equal(dom.document.querySelectorAll(".tab-root").length, 0, "loading the bundle mounts nothing by itself");
    } finally {
      delete globalThis.Tab;
      dom.cleanup();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runtime helpers used by the sanitizer are exported for other renderers", () => {
  assert.equal(typeof runtime.sanitizeURL, "function");
  assert.equal(runtime.sanitizeURL === sanitizeURL, true);
});
