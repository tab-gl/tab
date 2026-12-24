// The Tab runtime: reactive state, a tiny virtual DOM, component instances,
// keyed lists and hooks. Compiled .tab modules call into this module through
// the `$tab` namespace.
//
// Rendering is "render the tree, patch the DOM": a state change rerenders the
// component tree into virtual nodes and the patcher updates the existing DOM in
// place, which keeps focus, carets and scroll positions stable.
import { toArray, escapeHTML } from "./stdlib.js";
import { isUITag, resolveUITag, uiCSS } from "./ui.js";

export * from "./stdlib.js";
export { UI_TAGS, UI_TAG_NAMES, uiCSS } from "./ui.js";

const TEXT = "text";
const ELEMENT = "el";
const COMPONENT = "comp";
const RAW = "raw";

let currentInstance = null;
let batchDepth = 0;
let renderQueued = false;
let rendering = false;

const apps = new Map();
const proxyCache = new WeakMap();
const rawCache = new WeakMap();
const moduleHooks = [];

// ------------------------------------------------------------------ scheduling

/** Run `fn` and rerender once at the end, no matter how many states changed. */
export function batch(fn) {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0 && renderQueued) {
      renderQueued = false;
      renderAll();
    }
  }
}

function requestRender() {
  if (batchDepth > 0 || rendering) {
    renderQueued = true;
    return;
  }
  renderAll();
}

function renderAll() {
  if (rendering) {
    renderQueued = true;
    return;
  }
  rendering = true;
  let guard = 0;
  try {
    do {
      renderQueued = false;
      for (const app of apps.values()) renderApp(app);
      guard += 1;
      if (guard > 100) throw new Error("Tab gave up after 100 rerenders: a state change is probably rerendering forever");
    } while (renderQueued);
  } finally {
    rendering = false;
  }
}

// ---------------------------------------------------------------- reactivity

function isProxied(value) {
  return value !== null && typeof value === "object" && rawCache.has(value);
}

function unwrap(value) {
  return isProxied(value) ? rawCache.get(value) : value;
}

function isWrappable(value) {
  return value !== null && typeof value === "object" && !isProxied(value);
}

/**
 * Deep reactive proxy for state values. Reading returns proxied children,
 * writing schedules a rerender, so `items.push(x)` and `todo.done = true` both
 * work the way people expect.
 */
function reactive(target, notify) {
  if (!isWrappable(target)) return target;
  const cached = proxyCache.get(target);
  if (cached) return cached;
  const proxy = new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver);
      if (typeof value === "function") {
        if (Array.isArray(object) && ["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"].includes(property)) {
          return (...args) => {
            const result = object[property](...args);
            notify();
            return isWrappable(result) ? reactive(result, notify) : result;
          };
        }
        return value.bind(receiver);
      }
      return isWrappable(value) ? reactive(value, notify) : value;
    },
    set(object, property, value) {
      const current = object[property];
      object[property] = unwrap(value);
      if (current !== object[property]) notify();
      return true;
    },
    deleteProperty(object, property) {
      const existed = property in object;
      delete object[property];
      if (existed) notify();
      return true;
    },
  });
  proxyCache.set(target, proxy);
  rawCache.set(proxy, target);
  return proxy;
}

/**
 * Declare a reactive value.
 * `key` is only used in dev mode so hot reloads keep the value you typed in.
 */
export function state(initial, key = null) {
  const owner = currentInstance;
  const isStore = initial && typeof initial === "object" && initial.__tabStore;
  let value = isStore ? initial.read() : initial;
  const devKey = owner ? `${owner.path}:${key}` : `module:${key ?? "state"}`;
  const registry = globalThis.__tabDev ? (globalThis.__tabDevState ??= new Map()) : null;
  if (registry && registry.has(devKey)) {
    const existing = registry.get(devKey);
    existing.owner = owner;
    return existing;
  }
  // Server rendering hands its values over before the app boots, so hydration
  // starts from what the page already shows instead of from the defaults.
  const handedOver = globalThis.__tabState;
  if (handedOver && Object.hasOwn(handedOver, devKey)) value = handedOver[devKey];
  // `tab serve` sets a Map here to collect every value the server rendered.
  const collect = globalThis.__tabCollectState ?? null;
  const cell = {
    owner,
    key: devKey,
    get() {
      return isWrappable(value) ? reactive(value, notify) : value;
    },
    set(next) {
      let nextValue = unwrap(next);
      if (cell.owner?.dead) return nextValue;
      if (isStore) initial.write(nextValue);
      if (nextValue === value) return nextValue;
      value = nextValue;
      if (collect) collect.set(devKey, nextValue);
      notify();
      return nextValue;
    },
    update(fn) {
      return cell.set(fn(cell.get()));
    },
  };
  function notify() {
    if (cell.owner) cell.owner.dirty = true;
    requestRender();
  }
  if (registry) registry.set(devKey, cell);
  if (collect) collect.set(devKey, unwrap(value));
  return cell;
}

// ------------------------------------------------------------------- hooks

export function onMount(fn) {
  if (currentInstance) currentInstance.mountHooks.push(fn);
  else moduleHooks.push(fn);
  return fn;
}

export function onCleanup(fn) {
  if (currentInstance) currentInstance.cleanups.push(fn);
  return fn;
}

// ------------------------------------------------------------------ vnodes

export function el(tag, props = {}, children = []) {
  return { type: ELEMENT, tag, props: props ?? {}, children: normalize(children), key: props?.key ?? null };
}

export function cnode(component, props = {}, children = []) {
  if (!component || component.__tabComponent !== true) {
    const label = typeof component === "function" ? "a plain function" : typeof component;
    throw new Error(`<${component?.name ?? "?"} /> is not a component (it is ${label}); declare it as \`do Name(props) { view { ... } }\``);
  }
  return { type: COMPONENT, def: component, props: props ?? {}, children: normalize(children), key: props?.key ?? null };
}

const styledDocuments = new WeakSet();

/**
 * Put the UI tag stylesheet into the page once per document. Server renders
 * include it inline, so the browser path normally finds it already there.
 */
export function ensureUIStyles() {
  if (typeof document === "undefined" || !document || styledDocuments.has(document)) return false;
  styledDocuments.add(document);
  if (typeof document.getElementById === "function" && document.getElementById(STYLE_ID)) return false;
  const head = document.head ?? document.querySelector?.("head") ?? document.body;
  if (!head || typeof document.createElement !== "function") return false;
  const style = document.createElement("style");
  style.setAttribute("id", STYLE_ID);
  style.textContent = uiCSS();
  head.appendChild(style);
  return true;
}

const STYLE_ID = "tab-ui-styles";

/**
 * An official Tab UI tag (`<box>`, `<btn>`, …). The compiler emits this for
 * every name in runtime/ui.js, which keeps one render path for Node, the dev
 * server and the browser bundle.
 */
export function ui(name, props = {}, children = []) {
  if (!isUITag(name)) throw new Error(`Unknown Tab UI tag <${name}>`);
  ensureUIStyles();
  return resolveUITag(name, props, children, (tag, tagProps, kids) => el(tag, tagProps, kids));
}

export function raw(value) {
  return { type: RAW, value };
}

export function component(name, setup) {
  return { __tabComponent: true, name, setup };
}

function isVNode(value) {
  return value !== null && typeof value === "object" && (value.type === ELEMENT || value.type === COMPONENT || value.type === TEXT || value.type === RAW);
}

function normalize(children) {
  const out = [];
  const walk = (value) => {
    if (value == null || value === true || value === false) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (isVNode(value)) {
      out.push(value);
      return;
    }
    if (isProxied(value)) {
      walk(unwrap(value));
      return;
    }
    if (typeof value === "object") {
      out.push({ type: TEXT, value: JSON.stringify(value) });
      return;
    }
    out.push({ type: TEXT, value: String(value) });
  };
  walk(children);
  return out;
}

/** Turn anything iterable (or a single value) into an array for `{for}`. */
export function iterate(value) {
  return toArray(value);
}

export function prop(props, name, fallback) {
  return props?.[name] === undefined || props?.[name] === null ? fallback : props[name];
}

export function list(items, render, keyOf = null) {
  const out = [];
  const source = toArray(unwrap(items));
  for (let index = 0; index < source.length; index += 1) {
    const item = source[index];
    const rendered = normalize(render(item, index));
    const key = keyOf ? keyOf(item, index) : index;
    for (const vnode of rendered) {
      if (vnode.key == null) vnode.key = `${key}`;
      out.push(vnode);
    }
  }
  return out;
}

// -------------------------------------------------------------- instances

function createInstance(def, props, children, path) {
  const instance = {
    def,
    props: {},
    children: [],
    path,
    slots: [],
    mountHooks: [],
    cleanups: [],
    mounted: false,
    dead: false,
    dirty: false,
    render: null,
  };
  updateProps(instance, props, children);
  const previous = currentInstance;
  currentInstance = instance;
  try {
    instance.render = def.setup(instance.props, instance.children);
  } finally {
    currentInstance = previous;
  }
  if (typeof instance.render !== "function") {
    throw new Error(`Component '${def.name}' must return a view`);
  }
  return instance;
}

function updateProps(instance, props, children) {
  if (props) {
    for (const key of Object.keys(instance.props)) {
      if (!(key in props)) delete instance.props[key];
    }
    Object.assign(instance.props, props);
  }
  if (children) {
    // Children are replaced in place: the component's render closure captured
    // this array, so it has to keep its identity across renders.
    instance.children.length = 0;
    for (const child of children) instance.children.push(child);
  }
}

function disposeInstance(instance) {
  if (!instance || instance.dead) return;
  instance.dead = true;
  for (const slot of instance.slots) disposeInstance(slot.instance);
  for (const cleanup of instance.cleanups) {
    try {
      cleanup();
    } catch (error) {
      console.error("Tab cleanup failed", error);
    }
  }
}

function runMountHooks(instance) {
  if (!instance.mounted) {
    instance.mounted = true;
    for (const hook of instance.mountHooks) {
      try {
        hook();
      } catch (error) {
        console.error("Tab onMount hook failed", error);
      }
    }
  }
  for (const slot of instance.slots) runMountHooks(slot.instance);
}

// ------------------------------------------------------------------ rendering

/** Adjacent text vnodes become one, matching how the browser parses HTML. */
function mergeText(nodes) {
  const out = [];
  for (const node of nodes) {
    const previous = out[out.length - 1];
    if (node.type === TEXT && previous?.type === TEXT) {
      out[out.length - 1] = { type: TEXT, value: previous.value + node.value };
      continue;
    }
    out.push(node);
  }
  return out;
}

function expand(nodes, instance, state) {
  const out = [];
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === COMPONENT) {
      let previousSlot = null;
      if (node.key != null) {
        previousSlot = state.keyed.get(node.key) ?? null;
        if (previousSlot) state.keyed.delete(node.key);
      } else {
        previousSlot = state.unkeyed[state.unkeyedIndex] ?? null;
        state.unkeyedIndex += 1;
      }
      let child;
      if (previousSlot && previousSlot.def === node.def) {
        child = previousSlot.instance;
        updateProps(child, node.props, node.children);
      } else {
        if (previousSlot) disposeInstance(previousSlot.instance);
        const path = `${instance.path}/${node.key ?? state.list.length}`;
        child = createInstance(node.def, node.props, node.children, path);
      }
      state.list.push({ def: node.def, key: node.key, instance: child });
      const rendered = renderInstance(child);
      if (node.key != null) {
        // A keyed component passes its key down to its root nodes so the
        // patcher can move the DOM instead of rewriting it in place.
        for (let index = 0; index < rendered.length; index += 1) {
          if (rendered[index].key == null) rendered[index].key = `${node.key}/${index}`;
        }
      }
      out.push(...rendered);
    } else if (node.type === ELEMENT) {
      // Element vnodes are copied, never mutated: the same children array can
      // be rendered by several consecutive renders.
      out.push({
        type: ELEMENT,
        tag: node.tag,
        props: node.props,
        key: node.key,
        children: mergeText(expand(node.children, instance, state)),
      });
    } else if (node.type === TEXT) {
      out.push({ type: TEXT, value: String(node.value) });
    } else {
      out.push(node);
    }
  }
  return out;
}

function renderInstance(instance) {
  const previous = currentInstance;
  currentInstance = instance;
  let rendered;
  try {
    rendered = instance.render();
  } finally {
    currentInstance = previous;
  }
  const state = { keyed: new Map(), unkeyed: [], unkeyedIndex: 0, list: [] };
  for (const slot of instance.slots) {
    if (slot.key != null) state.keyed.set(slot.key, slot);
    else state.unkeyed.push(slot);
  }
  const expanded = mergeText(expand(normalize(rendered), instance, state));
  for (const slot of state.keyed.values()) disposeInstance(slot.instance);
  for (let index = state.unkeyedIndex; index < state.unkeyed.length; index += 1) {
    disposeInstance(state.unkeyed[index].instance);
  }
  instance.slots = state.list;
  return expanded;
}

function renderApp(app) {
  const vnodes = renderInstance(app.instance);
  patchChildren(app.root, app.vnodes, vnodes);
  app.vnodes = vnodes;
  runMountHooks(app.instance);
  for (const hook of moduleHooks.splice(0)) {
    try {
      hook();
    } catch (error) {
      console.error("Tab onMount hook failed", error);
    }
  }
}

// --------------------------------------------------------------------- patch

// Attributes whose value a browser resolves as a URL. A `javascript:` value in
// one of these is executable, so both render paths filter them through
// `sanitizeURL` — client and server agree because it is the same function.
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "poster", "data", "xlink:href"]);
const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel", "sms", "ftp", "blob"]);
const SAFE_IMAGE_DATA = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,]/;

/**
 * Keep a URL attribute value, or return null to drop it. Relative URLs,
 * `#hash` links and query strings pass through; `javascript:`, `vbscript:`,
 * `data:text/html,…` and friends do not. `src` may carry a `data:image/…` URI.
 */
export function sanitizeURL(name, value) {
  if (!URL_ATTRIBUTES.has(String(name).toLowerCase())) return value;
  if (value == null || typeof value === "boolean") return value;
  const raw = String(value);
  // Browsers strip control characters and whitespace before reading the
  // scheme, so `java\nscript:` is still script. Normalise the same way.
  const compact = raw.replace(/[\u0000-\u0020\u007f]/g, "");
  const colon = compact.indexOf(":");
  if (colon < 1) return raw; // relative path, #hash, ?query, //host
  const scheme = compact.slice(0, colon).toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) return raw; // not a scheme at all
  if (SAFE_SCHEMES.has(scheme)) return raw;
  if (scheme === "data" && String(name).toLowerCase() === "src" && SAFE_IMAGE_DATA.test(compact.toLowerCase())) return raw;
  return null;
}

const BOOLEAN_ATTRIBUTES = new Set([
  "allowfullscreen", "async", "autofocus", "autoplay", "checked", "controls", "default",
  "defer", "disabled", "formnovalidate", "hidden", "itemscope", "loop", "multiple",
  "muted", "novalidate", "open", "readonly", "required", "reversed", "selected",
]);

function setProp(dom, name, value) {
  if (name === "key" || name === "on") return;
  if (!ATTRIBUTE_NAME.test(name)) return;
  const safeValue = sanitizeURL(name, value);
  if (safeValue === null) {
    dom.removeAttribute(name);
    return;
  }
  value = safeValue;
  const tag = dom.tagName ? dom.tagName.toLowerCase() : "";
  if (name === "class" || name === "className") {
    dom.className = value == null || value === false ? "" : String(value);
    return;
  }
  if (name === "style" && value && typeof value === "object") {
    for (const [property, styleValue] of Object.entries(value)) {
      if (property.startsWith("--")) dom.style.setProperty(property, styleValue);
      else dom.style[property] = styleValue;
    }
    return;
  }
  if (name === "value" && (tag === "input" || tag === "textarea" || tag === "select")) {
    const next = value == null ? "" : String(value);
    if (dom.value !== next) dom.value = next;
    if (tag === "textarea" && dom.childNodes) dom.childNodes.length = 0;
    return;
  }
  if (name === "checked" || name === "selected" || name === "value" && tag === "option") {
    dom[name] = name === "value" ? String(value ?? "") : Boolean(value);
    if (name === "value") dom.setAttribute("value", String(value ?? ""));
    return;
  }
  if (BOOLEAN_ATTRIBUTES.has(name)) {
    dom[name] = Boolean(value);
    if (value) dom.setAttribute(name, "");
    else dom.removeAttribute(name);
    return;
  }
  if (value === false || value == null) {
    dom.removeAttribute(name);
    return;
  }
  if (value === true) {
    dom.setAttribute(name, "");
    return;
  }
  dom.setAttribute(name, String(value));
}

function patchProps(dom, oldProps = {}, newProps = {}) {
  for (const [name, value] of Object.entries(newProps)) {
    if (name === "key") continue;
    if (name === "on") continue;
    if (oldProps[name] !== value) setProp(dom, name, value);
  }
  for (const name of Object.keys(oldProps)) {
    if (name === "key" || name === "on") continue;
    if (!(name in newProps)) {
      if (name === "value" && (dom.tagName ?? "").toLowerCase() === "input") dom.value = "";
      else dom.removeAttribute(name);
    }
  }
}

function patchEvents(dom, oldOn = {}, newOn = {}) {
  dom.__tabOn = newOn ?? {};
  if (oldOn === newOn) return;
  const attached = dom.__tabEvents ?? (dom.__tabEvents = new Set());
  for (const name of Object.keys(dom.__tabOn)) {
    if (attached.has(name)) continue;
    attached.add(name);
    dom.addEventListener(name, (event) => {
      const handler = dom.__tabOn?.[name];
      if (typeof handler !== "function") return;
      batch(() => handler(event));
    });
  }
}

function createDom(vnode) {
  if (vnode.type === TEXT) {
    vnode.dom = document.createTextNode(String(vnode.value));
    return vnode.dom;
  }
  if (vnode.type === RAW) {
    const holder = document.createElement("span");
    holder.innerHTML = String(vnode.value ?? "");
    vnode.dom = holder;
    return holder;
  }
  const dom = document.createElement(vnode.tag);
  patchProps(dom, {}, vnode.props);
  patchEvents(dom, {}, vnode.props.on);
  const children = patchChildren(dom, [], vnode.children);
  vnode.children = children;
  vnode.dom = dom;
  return dom;
}

function patchVNode(parent, oldVNode, newVNode) {
  if (oldVNode.type !== newVNode.type || (newVNode.type === ELEMENT && oldVNode.tag !== newVNode.tag)) {
    const dom = createDom(newVNode);
    parent.replaceChild(dom, oldVNode.dom);
    return newVNode;
  }
  if (newVNode.type === TEXT) {
    if (oldVNode.value !== newVNode.value) oldVNode.dom.nodeValue = String(newVNode.value);
    newVNode.dom = oldVNode.dom;
    return newVNode;
  }
  if (newVNode.type === RAW) {
    if (oldVNode.value !== newVNode.value) oldVNode.dom.innerHTML = String(newVNode.value ?? "");
    newVNode.dom = oldVNode.dom;
    return newVNode;
  }
  const dom = oldVNode.dom;
  patchProps(dom, oldVNode.props, newVNode.props);
  postProcessProps(dom, newVNode);
  patchEvents(dom, oldVNode.props.on, newVNode.props.on);
  newVNode.children = patchChildren(dom, oldVNode.children, newVNode.children);
  newVNode.dom = dom;
  return newVNode;
}

// `value`/`checked` can be wiped by child patching for textareas and selects,
// so re-apply them after children are updated.
function postProcessProps(dom, vnode) {
  const tag = (dom.tagName ?? "").toLowerCase();
  if ((tag === "textarea" || tag === "select") && "value" in vnode.props) {
    const next = vnode.props.value == null ? "" : String(vnode.props.value);
    if (dom.value !== next) dom.value = next;
  }
}

/**
 * Reconcile a list of virtual children against the DOM, reusing nodes by key
 * (or by position for unkeyed children). Returns the new child vnodes.
 */
function patchChildren(parent, oldChildren = [], newChildren = []) {
  const keyed = new Map();
  const unkeyed = [];
  for (const child of oldChildren) {
    if (!child || !child.dom) continue;
    if (child.key != null) keyed.set(child.key, child);
    else unkeyed.push(child);
  }
  let unkeyedIndex = 0;
  for (const vnode of newChildren) {
    let previous = null;
    if (vnode.key != null) {
      previous = keyed.get(vnode.key) ?? null;
      if (previous) keyed.delete(vnode.key);
    } else {
      previous = unkeyed[unkeyedIndex++] ?? null;
    }
    if (previous) patchVNode(parent, previous, vnode);
    else createDom(vnode);
  }

  const keep = new Set(newChildren.map((child) => child.dom));
  for (const child of oldChildren) {
    if (child?.dom && !keep.has(child.dom)) parent.removeChild(child.dom);
  }
  for (const leftover of keyed.values()) {
    if (leftover.dom) parent.removeChild(leftover.dom);
  }

  for (let index = 0; index < newChildren.length; index += 1) {
    const dom = newChildren[index].dom;
    const current = parent.childNodes[index];
    if (current !== dom) parent.insertBefore(dom, current ?? null);
  }
  return newChildren;
}

// ---------------------------------------------------------------------- mounts

/**
 * Mount a render function into a DOM node. Called once per file that has a
 * top-level `view { ... }`.
 */
function appInstance(render) {
  return {
    def: { name: "app", setup: () => render },
    props: {},
    children: [],
    path: `/root`,
    slots: [],
    mountHooks: [],
    cleanups: [],
    mounted: false,
    dead: false,
    dirty: false,
    render,
  };
}

function clearRoot(root) {
  if (typeof root.replaceChildren === "function") root.replaceChildren();
  else root.textContent = "";
}

function runModuleHooks() {
  for (const hook of moduleHooks.splice(0)) {
    try {
      hook();
    } catch (error) {
      console.error("Tab onMount hook failed", error);
    }
  }
}

export function mount(selector, render) {
  if (typeof document === "undefined") throw new Error("Tab can only mount in a browser (no document found)");
  const root = document.querySelector(selector);
  if (!root) throw new Error(`Tab could not find the mount element '${selector}'`);
  dispose(selector);
  // Mounting again (a hot reload, or a second app in a test) starts from an
  // empty container instead of stacking a second tree on top of the old one.
  clearRoot(root);
  const instance = appInstance(render);
  const app = { selector, root, instance, vnodes: [] };
  apps.set(selector, app);
  renderApp(app);
  return () => {
    if (apps.get(selector) === app) dispose(selector);
  };
}

/**
 * Take over HTML that was rendered on the server. The nodes already in the
 * container are adopted — no `innerHTML` wipe — and their event handlers are
 * attached. If anything does not line up with the view, the app falls back to a
 * normal render.
 */
export function hydrate(selector, render) {
  if (typeof document === "undefined") throw new Error("Tab can only hydrate in a browser (no document found)");
  const root = document.querySelector(selector);
  if (!root) throw new Error(`Tab could not find the mount element '${selector}'`);
  dispose(selector);
  const instance = appInstance(render);
  const vnodes = renderInstance(instance);
  let adopted = false;
  try {
    adopted = adoptChildren(root, vnodes);
  } catch {
    adopted = false;
  }
  if (!adopted) {
    clearRoot(root);
    patchChildren(root, [], vnodes);
  }
  const app = { selector, root, instance, vnodes, hydrated: adopted };
  apps.set(selector, app);
  runMountHooks(instance);
  runModuleHooks();
  return () => {
    if (apps.get(selector) === app) dispose(selector);
  };
}

/** True when the mount was able to take over the server's HTML. */
export function hydrated(selector = "#app") {
  return apps.get(selector)?.hydrated === true;
}

/**
 * Attach vnodes to existing DOM nodes. Returns false the moment the markup and
 * the view disagree, so the caller can render from scratch instead.
 */
function adoptChildren(parent, vnodes) {
  const nodes = [...(parent.childNodes ?? [])];
  let index = 0;
  for (const vnode of vnodes) {
    const node = nodes[index];
    if (vnode.type === TEXT) {
      if (!node || node.nodeType !== 3 || String(node.nodeValue) !== String(vnode.value)) return false;
      vnode.dom = node;
      index += 1;
      continue;
    }
    if (vnode.type === RAW) {
      if (!node) return false;
      vnode.dom = node;
      index += 1;
      continue;
    }
    if (vnode.type !== ELEMENT) return false;
    if (!node || node.nodeType !== 1) return false;
    if (String(node.tagName ?? "").toLowerCase() !== String(vnode.tag).toLowerCase()) return false;
    vnode.dom = node;
    patchProps(node, {}, vnode.props);
    patchEvents(node, {}, vnode.props.on);
    if (String(vnode.tag).toLowerCase() === "textarea" && vnode.props && "value" in vnode.props) {
      // The server wrote the value as text; the property takes over from here.
      while (node.firstChild) node.removeChild(node.firstChild);
    } else if (!adoptChildren(node, vnode.children ?? [])) {
      return false;
    }
    index += 1;
  }
  return index === nodes.length;
}

export function dispose(selector) {
  const app = apps.get(selector);
  if (!app) return;
  apps.delete(selector);
  disposeInstance(app.instance);
}

export function disposeAll() {
  for (const selector of [...apps.keys()]) dispose(selector);
}

// ------------------------------------------------------------ server render

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);

function styleToText(value) {
  return Object.entries(value)
    .map(([property, styleValue]) => `${property.startsWith("--") ? property : property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}: ${styleValue}`)
    .join("; ");
}

/** Attributes exactly the ones `setProp` would produce, escaped like text. */
const ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_:.$-]*$/;

function attributesToHTML(tag, props = {}) {
  let out = "";
  for (let [name, value] of Object.entries(props)) {
    if (name === "key" || name === "on") continue;
    if (!ATTRIBUTE_NAME.test(name)) continue;
    const safeValue = sanitizeURL(name, value);
    if (safeValue === null) continue;
    value = safeValue;
    if (name === "class" || name === "className") {
      if (value == null || value === false || value === "") continue;
      out += ` class="${escapeHTML(String(value))}"`;
      continue;
    }
    if (name === "style" && value && typeof value === "object") {
      out += ` style="${escapeHTML(styleToText(value))}"`;
      continue;
    }
    if (name === "checked" || name === "selected") {
      if (value) out += ` ${name}=""`;
      continue;
    }
    if (name === "value" && tag === "textarea") continue;
    if (value === false || value == null) continue;
    if (value === true) {
      out += ` ${name}=""`;
      continue;
    }
    out += ` ${name}="${escapeHTML(String(value))}"`;
  }
  return out;
}

/** Serialize one vnode. Text and attribute values use the same escaping. */
export function vnodeToHTML(vnode) {
  if (!vnode) return "";
  if (vnode.type === TEXT) return escapeHTML(vnode.value);
  if (vnode.type === RAW) return String(vnode.value ?? "");
  if (vnode.type !== ELEMENT) return "";
  const tag = String(vnode.tag);
  const lower = tag.toLowerCase();
  const attributes = attributesToHTML(lower, vnode.props);
  if (VOID_ELEMENTS.has(lower)) return `<${tag}${attributes}>`;
  if (lower === "textarea" && vnode.props && vnode.props.value != null) {
    return `<${tag}${attributes}>${escapeHTML(String(vnode.props.value))}</${tag}>`;
  }
  let inner = "";
  for (const child of vnode.children ?? []) inner += vnodeToHTML(child);
  return `<${tag}${attributes}>${inner}</${tag}>`;
}

let lastRender = null;

/**
 * Render a view to an HTML string instead of a DOM. Used by `tab serve`; the
 * expansion is the same one the browser runs, so component paths — and
 * therefore state keys — line up when the page hydrates.
 */
export function renderToHTML(selector, render) {
  const instance = appInstance(render);
  const vnodes = renderInstance(instance);
  const html = vnodes.map((vnode) => vnodeToHTML(vnode)).join("");
  // Nothing runs on the server: `onMount` waits for the browser to hydrate.
  moduleHooks.length = 0;
  instance.dead = true;
  lastRender = { selector, html, vnodes };
  return lastRender;
}

/** The most recent server render, read by the `tab serve` process. */
export function takeRender() {
  const result = lastRender;
  lastRender = null;
  return result;
}

/** Test helper: read the current virtual tree for a mount. */
export function tree(selector = "#app") {
  return apps.get(selector)?.vnodes ?? [];
}

export { apps as _apps };
