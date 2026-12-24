// A small DOM implementation for tests. It is deliberately faithful to the
// parts of the DOM the Tab runtime uses: nodes and child lists, attributes,
// events with bubbling, focus, form values and innerHTML.
//
// `renderTab(source)` compiles a snippet, imports it, mounts it and returns
// helpers for driving the UI.

import { compile } from "../src/codegen.js";
import { compileProject, RUNTIME_FILE } from "../src/compiler.js";
import { pathToFileURL } from "node:url";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

class FakeNode {
  constructor(document) {
    this.ownerDocument = document;
    this.parentNode = null;
    this.childNodes = [];
    this.listeners = new Map();
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get lastChild() {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  appendChild(node) {
    return this.insertBefore(node, null);
  }

  insertBefore(node, reference) {
    if (node.parentNode) node.parentNode.removeChild(node);
    if (reference == null) {
      this.childNodes.push(node);
    } else {
      const index = this.childNodes.indexOf(reference);
      if (index < 0) this.childNodes.push(node);
      else this.childNodes.splice(index, 0, node);
    }
    node.parentNode = this;
    return node;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index >= 0) this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  replaceChild(next, previous) {
    const index = this.childNodes.indexOf(previous);
    if (previous.parentNode) previous.parentNode.removeChild(previous);
    if (index < 0) this.childNodes.push(next);
    else this.childNodes.splice(index, 0, next);
    next.parentNode = this;
    return previous;
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    const text = String(value ?? "");
    if (text) this.appendChild(this.ownerDocument.createTextNode(text));
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event) {
    const start = event.target ?? this;
    if (!event.target) event.target = start;
    let node = start;
    while (node) {
      for (const listener of [...(node.listeners.get(event.type) ?? [])]) {
        listener.call(node, event);
      }
      if (event.__stop) break;
      node = node.parentNode;
    }
    return event;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    validateSelector(selector);
    const found = [];
    const selectors = String(selector).split(",").map((part) => part.trim()).filter(Boolean);
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (selectors.some((part) => matchesChain(child, part))) found.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return found;
  }
}

class FakeText extends FakeNode {
  constructor(document, value) {
    super(document);
    this.nodeType = 3;
    this.nodeName = "#text";
    this.nodeValue = String(value);
  }

  get textContent() {
    return this.nodeValue;
  }

  set textContent(value) {
    this.nodeValue = String(value);
  }

  get innerHTML() {
    return escapeHTML(this.nodeValue);
  }

  set innerHTML(value) {
    this.nodeValue = String(value);
  }
}

class FakeStyle {
  constructor() {
    this.values = new Map();
  }

  setProperty(name, value) {
    this.values.set(name, String(value));
  }

  getPropertyValue(name) {
    return this.values.get(name) ?? "";
  }

  get cssText() {
    return [...this.values.entries()].map(([name, value]) => `${name}: ${value}`).join("; ");
  }

  set cssText(value) {
    this.values.clear();
    for (const part of String(value).split(";")) {
      const [name, ...rest] = part.split(":");
      if (name && rest.length) this.values.set(name.trim(), rest.join(":").trim());
    }
  }
}

class FakeElement extends FakeNode {
  constructor(document, tagName) {
    super(document);
    this.nodeType = 1;
    this.tagName = String(tagName).toUpperCase();
    this.attributes = new Map();
    this.style = new FakeStyle();
    this.value = "";
    this.checked = false;
    this.selected = false;
    this.disabled = false;
    this.hidden = false;
    this.title = "";
    this.type = "";
  }

  get nodeName() {
    return this.tagName;
  }

  get className() {
    return this.attributes.get("class") ?? "";
  }

  set className(value) {
    if (value == null || value === "") this.attributes.delete("class");
    else this.attributes.set("class", String(value));
  }

  get id() {
    return this.attributes.get("id") ?? "";
  }

  set id(value) {
    if (value == null || value === "") this.attributes.delete("id");
    else this.attributes.set("id", String(value));
  }

  setAttribute(name, value) {
    const key = String(name);
    const text = String(value);
    this.attributes.set(key, text);
    if (key === "value") this.value = text;
    if (key === "type") this.type = text;
    if (key === "checked") this.checked = true;
    if (key === "disabled") this.disabled = true;
    if (key === "selected") this.selected = true;
    if (key === "hidden") this.hidden = true;
    if (key === "title") this.title = text;
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "checked") this.checked = false;
    if (name === "disabled") this.disabled = false;
    if (name === "selected") this.selected = false;
    if (name === "hidden") this.hidden = false;
  }

  get classList() {
    const element = this;
    return {
      add: (name) => element.setAttribute("class", [element.className, name].filter(Boolean).join(" ")),
      remove: (name) => element.setAttribute("class", element.className.split(" ").filter((item) => item && item !== name).join(" ")),
      contains: (name) => element.className.split(/\s+/).includes(name),
      toggle: (name) => (element.className.split(/\s+/).includes(name) ? element.classList.remove(name) : element.classList.add(name)),
    };
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }

  click() {
    this.dispatchEvent(new FakeEvent("click"));
  }

  get innerHTML() {
    return this.childNodes.map((child) => serialize(child)).join("");
  }

  set innerHTML(html) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    for (const node of parseHTML(String(html ?? ""), this.ownerDocument)) this.appendChild(node);
  }

  get outerHTML() {
    return serialize(this);
  }

  get children() {
    return this.childNodes.filter((child) => child.nodeType === 1);
  }
}

class FakeEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.target = options.target ?? null;
    this.defaultPrevented = false;
    this.__stop = false;
    this.bubbles = options.bubbles ?? true;
    this.detail = options.detail;
    Object.assign(this, options);
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopPropagation() {
    this.__stop = true;
  }
}

function escapeHTML(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function serialize(node) {
  if (node.nodeType === 3) return escapeHTML(node.nodeValue);
  const tag = node.tagName.toLowerCase();
  const attributes = [...node.attributes.entries()]
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${String(value).replaceAll('"', "&quot;")}"`))
    .join("");
  if (VOID_ELEMENTS.has(tag)) return `<${tag}${attributes}>`;
  return `<${tag}${attributes}>${node.childNodes.map((child) => serialize(child)).join("")}</${tag}>`;
}

/**
 * Browsers throw on a selector they cannot parse. The subset here only checks
 * the shapes that matter for tests ("#a[" and "div >" are invalid).
 */
function validateSelector(selector) {
  for (const part of String(selector).split(",")) {
    const text = part.trim();
    let square = 0;
    let paren = 0;
    for (const char of text) {
      if (char === "[") square += 1;
      else if (char === "]") square -= 1;
      else if (char === "(") paren += 1;
      else if (char === ")") paren -= 1;
    }
    if (square !== 0 || paren !== 0 || /[>+~]\s*$/.test(text)) {
      throw new Error(`'${String(selector)}' is not a valid selector`);
    }
  }
}

/** Descendant-aware selector match (`ul li`, `.body button`). */
function matchesChain(element, selector) {
  const parts = selector.trim().split(/\s+/);
  let index = parts.length - 1;
  if (!matches(element, parts[index])) return false;
  index -= 1;
  let node = element.parentNode;
  while (index >= 0) {
    let found = false;
    while (node && node.nodeType === 1) {
      if (matches(node, parts[index])) {
        found = true;
        node = node.parentNode;
        break;
      }
      node = node.parentNode;
    }
    if (!found) return false;
    index -= 1;
  }
  return true;
}

function matches(element, selector) {
  const text = String(selector).trim();
  if (!text) return false;
  const parts = text.match(/(^[a-zA-Z][\w-]*)|(#[^.#\[]+)|(\.[^.#\[]+)|(\[[^\]]+\])/g);
  if (!parts) return false;
  const tag = element.tagName.toLowerCase();
  for (const part of parts) {
    if (part.startsWith("#")) {
      if (element.id !== part.slice(1)) return false;
    } else if (part.startsWith(".")) {
      if (!element.className.split(/\s+/).includes(part.slice(1))) return false;
    } else if (part.startsWith("[")) {
      const match = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(part);
      if (!match) return false;
      const [, name, value] = match;
      if (!element.attributes.has(name)) return false;
      if (value !== undefined && element.attributes.get(name) !== value) return false;
    } else if (part !== "*" && tag !== part.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function parseHTML(html, document) {
  const nodes = [];
  const stack = [{ node: null }];
  const push = (node) => {
    const parent = stack.at(-1).node;
    if (parent) parent.appendChild(node);
    else nodes.push(node);
  };
  const pattern = /<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|[^<]+|</g;
  let match;
  while ((match = pattern.exec(html))) {
    const token = match[0];
    if (token.startsWith("<!--")) continue;
    if (token.startsWith("</")) {
      stack.pop();
      continue;
    }
    if (token.startsWith("<")) {
      const tag = /^<([A-Za-z][\w-]*)/.exec(token)?.[1] ?? "div";
      const element = document.createElement(tag);
      const selfClosing = /\/>$/.test(token) || VOID_ELEMENTS.has(tag.toLowerCase());
      const attributePattern = /([\w:-]+)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)'|\s*=\s*([^\s>]+))?/g;
      const inner = token.slice(1 + tag.length, selfClosing ? -2 : -1);
      let attributeMatch;
      while ((attributeMatch = attributePattern.exec(inner))) {
        const [, name, double, single, bare] = attributeMatch;
        element.setAttribute(name, double ?? single ?? bare ?? "");
      }
      // `<script>` content is raw text in a browser (that is how
      // `<script type="text/tab">` can hold markup), so take it verbatim.
      if (tag.toLowerCase() === "script") {
        const rest = html.slice(pattern.lastIndex);
        const end = rest.toLowerCase().indexOf("</script>");
        element.textContent = end < 0 ? rest : rest.slice(0, end);
        pattern.lastIndex += end < 0 ? rest.length : end + "</script>".length;
        push(element);
        continue;
      }
      push(element);
      if (!selfClosing) stack.push({ node: element });
      continue;
    }
    push(document.createTextNode(decodeEntities(token)));
  }
  return nodes;
}

function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

class FakeDocument extends FakeNode {
  constructor() {
    super(null);
    this.ownerDocument = this;
    this.nodeType = 9;
    this.activeElement = null;
    this.readyState = "complete";
    this.head = this.createElement("head");
    this.appendChild(this.head);
    this.body = this.createElement("body");
    this.appendChild(this.body);
  }

  createElement(tag) {
    return new FakeElement(this, tag);
  }

  createTextNode(value) {
    return new FakeText(this, value);
  }

  getElementById(id) {
    return this.querySelector(`#${id}`);
  }
}

/**
 * Install a fresh DOM on globalThis. Returns the document plus the previous
 * globals so `cleanup()` can put the environment back.
 */
export function installDom({ html = "", location: initialLocation = {} } = {}) {
  const document = new FakeDocument();
  // A tiny `location` stand-in: writing `hash` fires `hashchange`, which is
  // what routers in Tab apps listen for.
  const locationState = { hash: initialLocation.hash ?? "" };
  const location = {
    get hash() {
      return locationState.hash;
    },
    set hash(value) {
      const next = String(value).startsWith("#") ? String(value) : `#${value}`;
      if (next === locationState.hash) return;
      locationState.hash = next;
      document.dispatchEvent(new FakeEvent("hashchange", { target: document }));
    },
    pathname: initialLocation.pathname ?? "/",
    search: initialLocation.search ?? "",
    toString() {
      return `http://localhost/${locationState.hash}`;
    },
  };
  const root = document.createElement("div");
  root.setAttribute("id", "app");
  document.body.appendChild(root);
  if (html) root.innerHTML = html;

  const saved = new Map();
  const set = (name, value) => {
    saved.set(name, Object.prototype.hasOwnProperty.call(globalThis, name) ? { value: globalThis[name] } : { missing: true });
    globalThis[name] = value;
  };
  const fakeWindow = {
    addEventListener: (type, listener) => document.addEventListener(type, listener),
    removeEventListener: (type, listener) => document.removeEventListener(type, listener),
    location,
    document,
    localStorage: createLocalStorage(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  };
  set("document", document);
  set("window", fakeWindow);
  set("addEventListener", (type, listener) => document.addEventListener(type, listener));
  set("removeEventListener", (type, listener) => document.removeEventListener(type, listener));
  set("location", location);
  set("localStorage", fakeWindow.localStorage);
  set("Event", FakeEvent);
  set("Tab", undefined);

  return {
    document,
    window: fakeWindow,
    root,
    location,
    localStorage: fakeWindow.localStorage,
    cleanup() {
      for (const [name, value] of saved) {
        if (value.missing) delete globalThis[name];
        else globalThis[name] = value.value;
      }
    },
  };
}

function createLocalStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    _map: map,
  };
}

let counter = 0;

/**
 * Write a throwaway multi-file project to a temp folder.
 *   const project = await createProject({ "main.tab": "...", "lib/a.tab": "..." })
 *   const app = await renderProject(project.entry)
 */
export async function createProject(files) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tab-src-"));
  for (const [name, source] of Object.entries(files)) {
    const filename = path.join(dir, name);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, source, "utf8");
  }
  const entryName = Object.keys(files).find((name) => name.startsWith("main.")) ?? Object.keys(files)[0];
  return {
    dir,
    entry: path.join(dir, entryName),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/**
 * Compile a Tab snippet and mount it. Returns DOM helpers.
 *
 *   const app = await renderTab(`state count = 0 ... view { ... }`)
 *   app.click("button")
 *   assert.equal(app.text(), "Count: 1")
 */
export async function renderTab(source, options = {}) {
  const dom = installDom({ html: options.html ?? "", location: options.location });
  const filename = options.filename ?? path.join(process.cwd(), `virtual-${counter++}.tab`);
  const result = compile(source, {
    filename,
    moduleId: filename,
    runtimePath: pathToFileURL(RUNTIME_FILE).href,
    mount: options.mount ?? "#app",
  });
  options.setup?.(dom);
  const url = `data:text/javascript;base64,${Buffer.from(result.code).toString("base64")}`;
  try {
    await import(url);
  } catch (error) {
    dom.cleanup();
    throw error;
  }
  return helpers(dom, { code: result.code, exports: null });
}

function helpers(dom, extra = {}) {
  const { document, root } = dom;
  const find = (selector) => {
    const element = selector === "#app" ? root : document.querySelector(selector);
    if (!element) throw new Error(`No element matches '${selector}'. Current markup: ${root.innerHTML}`);
    return element;
  };
  return {
    ...dom,
    ...extra,
    find,
    findAll: (selector) => document.querySelectorAll(selector),
    html: () => root.innerHTML,
    text: (selector) => (selector ? find(selector).textContent : root.textContent),
    click(selector) {
      const element = find(selector);
      element.dispatchEvent(new FakeEvent("click", { target: element }));
      return element;
    },
    submit(selector) {
      const element = find(selector);
      element.dispatchEvent(new FakeEvent("submit", { target: element }));
      return element;
    },
    type(selector, value) {
      const element = find(selector);
      element.value = value;
      element.dispatchEvent(new FakeEvent("input", { target: element }));
      return element;
    },
    change(selector, value) {
      const element = find(selector);
      if (value !== undefined) element.value = value;
      element.dispatchEvent(new FakeEvent("change", { target: element }));
      return element;
    },
    keydown(selector, key) {
      const element = find(selector);
      element.dispatchEvent(new FakeEvent("keydown", { target: element, key }));
      return element;
    },
    flush: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

/**
 * Compile a whole example folder and mount its entry. Import of the compiled
 * module triggers the mount, exactly like the browser would.
 */
export async function renderProject(entry, options = {}) {
  const dom = installDom({ html: options.html ?? "", location: options.location });
  const outDir = await mkdtemp(path.join(os.tmpdir(), "tab-project-"));
  try {
    const project = await compileProject(entry, { outDir, root: path.dirname(entry), mount: options.mount });
    const url = `${pathToFileURL(project.entryOutput).href}?v=${counter++}`;
    const module = await import(url);
    const result = helpers(dom, { code: module, project });
    result.cleanupProject = () => rm(outDir, { recursive: true, force: true });
    result.dispose = async () => {
      await result.cleanupProject();
      dom.cleanup();
    };
    return result;
  } catch (error) {
    await rm(outDir, { recursive: true, force: true });
    dom.cleanup();
    throw error;
  }
}

/** Tick fake timers written with setTimeout. */
export function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
