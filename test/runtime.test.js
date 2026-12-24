import test from "node:test";
import assert from "node:assert/strict";
import { each, html, mount, state } from "../runtime/runtime.js";

test("state changes rerender mounted views and HTML interpolations are escaped", () => {
  const root = {
    innerHTML: "",
    querySelectorAll: () => [],
  };
  globalThis.document = {
    activeElement: null,
    querySelector: () => root,
  };

  try {
    const message = state("<script>");
    const dispose = mount(() => html`<p>${message.get()}</p>`);
    assert.equal(root.innerHTML, "<p>&lt;script&gt;</p>");
    message.set("updated");
    assert.equal(root.innerHTML, "<p>updated</p>");
    dispose();
  } finally {
    delete globalThis.document;
  }
});

test("each creates escaped list items", () => {
  assert.equal(html`<ul>${each(["<one>", "two"])}</ul>`, "<ul><li>&lt;one&gt;</li><li>two</li></ul>");
});
