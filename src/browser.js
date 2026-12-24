// The browser entry point of Tab.
//
// `tab dist` bundles this file together with the real compiler, runtime and UI
// tag table into one IIFE that sets `window.Tab`. The page-facing API is small
// on purpose:
//
//   Tab.compile(source)            compile, no side effects
//   Tab.mount(element, source)     compile + mount one instance, returns a handle
//   Tab.init()                     mount every <script type="text/tab"> not yet booted
//   Tab.ui.tags / Tab.ui.css       the official UI tag vocabulary and its styles
//
// The auto-start at the bottom of this file uses `Tab.mount` itself, so there is
// exactly one path from source to DOM, shared with the Node CLI and dev server.
import { compile as compileSource } from "./codegen.js";
import { TabError, formatError as renderError, isTabError } from "./diagnose.js";
import * as runtime from "../runtime/runtime.js";
import { UI_TAGS, UI_TAG_NAMES, uiCSS } from "../runtime/ui.js";

export const VERSION = "0.3.0";

const SCRIPT_SELECTOR = 'script[type="text/tab"]';
const ROOT_CLASS = "tab-root";

let rootCounter = 0;
let booted = false;

// --------------------------------------------------------------- public API

/**
 * Compile Tab source to JavaScript. Nothing is rendered and no state is
 * created; errors are `TabError`s carrying `filename`, `line`, `column`,
 * `length` and `help`.
 *
 * `options.mount` is the selector the compiled program mounts into when the
 * returned code runs (default `#app`).
 */
export function compile(source, options = {}) {
  if (typeof source !== "string") {
    throw new TypeError(`Tab.compile expects the program source as a string, not ${describe(source)}`);
  }
  const filename = options.filename ?? "inline.tab";
  try {
    const result = compileSource(source, {
      filename,
      moduleId: filename,
      format: "module",
      mount: options.mount ?? "#app",
    });
    return {
      code: result.code,
      ast: result.ast,
      imports: result.imports,
      exports: result.exports,
      components: result.components,
      mappings: result.mappings,
      source,
      filename,
    };
  } catch (error) {
    if (isTabError(error) && error.source == null) error.source = source;
    throw error;
  }
}

/**
 * Compile and mount a program inside `target` (an element or a selector).
 * The program gets its own container element inside the target, so content the
 * page already has is never overwritten. The returned handle is:
 *
 *   { id, el, root, compiled, disposed, dispose() }
 *
 * `dispose()` runs cleanup hooks, detaches the app from the runtime and removes
 * the container; calling it twice is safe.
 */
export function mount(target, source, options = {}) {
  if (typeof document === "undefined") throw new Error("Tab.mount needs a DOM (run it in a browser)");
  const element = resolveElement(target);
  const filename = options.filename ?? "inline.tab";
  let id;
  do {
    rootCounter += 1;
    id = `tab-app-${rootCounter}`;
  } while (typeof document.getElementById === "function" && document.getElementById(id));
  const root = document.createElement("div");
  root.className = ROOT_CLASS;
  root.setAttribute("id", id);
  root.setAttribute("data-tab-root", "");
  element.appendChild(root);

  let compiled = null;
  try {
    compiled = compile(source, { ...options, filename, mount: `#${id}` });
    run(compiled.code, { filename, source });
    if (!isMounted(id)) {
      throw new TabError("This Tab program has no top-level view block to mount", {
        filename,
        line: 1,
        column: 1,
        help: "add a `view { ... }` block, or mount a component program with `Tab.mount` on a view",
      });
    }
  } catch (error) {
    root.remove?.();
    throw error;
  }

  const handle = {
    id,
    el: element,
    root,
    compiled,
    disposed: false,
    dispose() {
      if (handle.disposed) return false;
      handle.disposed = true;
      try {
        runtime.dispose(`#${id}`);
      } finally {
        handle.root.remove?.();
      }
      return true;
    },
  };
  return handle;
}

function isMounted(id) {
  return runtime._apps instanceof Map ? runtime._apps.has(`#${id}`) : false;
}

/**
 * Run compiled code. Inline programs are plain modules without imports, so
 * `$require` only ever reports a helpful error.
 */
function run(code, { filename, source }) {
  let factory;
  try {
    factory = new Function("$exports", "$require", "$tab", `${code}\n//# sourceURL=${filename}`);
  } catch (error) {
    // A Content-Security-Policy without 'unsafe-eval' surfaces here, as an
    // EvalError. Say so: it is a configuration problem, not a Tab bug.
    if (isCSPError(error)) {
      throw new TabError("This page's Content-Security-Policy blocks Tab from compiling the program", {
        filename,
        line: 1,
        column: 1,
        help: "allow 'unsafe-eval' for tab.js in script-src, or compile ahead of time with `tab build`",
      });
    }
    throw new TabError(`Could not prepare the compiled program: ${error.message}`, {
      filename,
      line: 1,
      column: 1,
      help: "this is a Tab bug: the compiler emitted code the browser cannot parse",
    });
  }
  const requireFor = (specifier) => {
    throw new TabError(`Inline Tab programs cannot import '${specifier}'`, {
      filename,
      line: 1,
      column: 1,
      help: "use the CDN build with plain inline programs, or bundle .tab files with `tab build`",
    });
  };
  try {
    factory({}, requireFor, runtime);
  } catch (error) {
    if (isTabError(error)) {
      if (error.source == null) error.source = source;
      throw error;
    }
    throw new TabError(`The program failed to start: ${error?.message ?? error}`, {
      filename,
      line: 1,
      column: 1,
      help: "check the first lines that run, such as top-level state and onMount hooks",
    });
  }
}

/**
 * Mount every `<script type="text/tab">` that has not been mounted yet.
 * Returns the handles it created. One failing script reports its own error and
 * does not stop the others.
 */
export function init() {
  if (typeof document === "undefined") return [];
  const scripts = Array.from(document.querySelectorAll(SCRIPT_SELECTOR));
  const handles = [];
  scripts.forEach((script, index) => {
    if (script.__tabBooted) return;
    script.__tabBooted = true;
    const filename = scriptName(script, index);
    let target = null;
    try {
      target = resolveTarget(script, filename);
      const source = script.textContent ?? "";
      if (!source.trim()) {
        throw new TabError("This <script type=\"text/tab\"> is empty", {
          filename,
          line: 1,
          column: 1,
          help: "put a Tab program inside the script tag",
        });
      }
      const handle = mount(target, source, { filename });
      script.setAttribute("data-tab-mounted", handle.id);
      handles.push(handle);
    } catch (error) {
      reportScriptError(script, target, error);
    }
  });
  return handles;
}

/** Render any thrown value as the same readable block the CLI prints. */
export function formatError(error, source = null) {
  const body = source ?? error?.source ?? null;
  if (isTabError(error)) return renderError(error, body, { color: false });
  return `error: ${error?.stack ?? error}`;
}

/** The documented surface: this object, and nothing else, is `window.Tab`. */
export const api = {
  version: VERSION,
  compile,
  mount,
  init,
  formatError,
  ui: {
    tags: UI_TAG_NAMES,
    css: uiCSS(),
    spec: (name) => UI_TAGS[name] ?? null,
  },
};

// ------------------------------------------------------------- auto start

function scriptName(script, index) {
  const named = script.getAttribute?.("data-name");
  if (named) return named;
  const id = script.getAttribute?.("id");
  if (id) return `${id}.tab`;
  return `inline-${index + 1}.tab`;
}

/**
 * Where a script mounts:
 *   1. `data-mount="#selector"` when present — validated, and must match;
 *   2. the closest `#app` around the script;
 *   3. the first `#app` in the document;
 *   4. otherwise a new container right after the script, so nothing on the
 *      page is created over or overwritten silently.
 */
function resolveTarget(script, filename) {
  const attribute = script.getAttribute?.("data-mount");
  if (attribute != null) {
    const selector = String(attribute).trim();
    if (!selector) {
      throw new TabError("data-mount is empty", {
        filename,
        line: 1,
        column: 1,
        help: "point it at a container: data-mount=\"#main\"",
      });
    }
    let found;
    try {
      found = document.querySelector(selector);
    } catch {
      throw new TabError(`data-mount="${selector}" is not a valid selector`, {
        filename,
        line: 1,
        column: 1,
        help: "use a CSS selector such as #main or .panel",
      });
    }
    if (!found) {
      throw new TabError(`data-mount="${selector}" matched no element`, {
        filename,
        line: 1,
        column: 1,
        help: "add that element to the page, or fix the selector",
      });
    }
    return found;
  }
  const closest = typeof script.closest === "function" ? script.closest("#app") : null;
  if (closest) return closest;
  const global = document.querySelector("#app");
  if (global) return global;
  const fallback = document.createElement("div");
  fallback.className = ROOT_CLASS;
  fallback.setAttribute("data-tab-fallback", "");
  const parent = script.parentNode;
  if (parent) parent.insertBefore(fallback, script.nextSibling ?? null);
  else document.body.appendChild(fallback);
  return fallback;
}

function reportScriptError(script, target, error) {
  const text = formatError(error);
  if (typeof console !== "undefined" && typeof console.error === "function") console.error(`Tab: ${text}`);
  if (typeof document === "undefined" || typeof document.createElement !== "function") return;
  const box = document.createElement("pre");
  box.className = "tab-error";
  box.setAttribute("role", "alert");
  box.textContent = text;
  const host = target ?? script.parentNode ?? document.body;
  if (host && typeof host.insertBefore === "function" && script.parentNode === host) host.insertBefore(box, script.nextSibling ?? null);
  else if (host && typeof host.appendChild === "function") host.appendChild(box);
}

function isCSPError(error) {
  if (!error) return false;
  if (error.name === "EvalError") return true;
  return /unsafe-eval|content security policy/i.test(String(error.message ?? ""));
}

function resolveElement(target) {
  if (target && target.nodeType === 1) return target;
  if (typeof target === "string") {
    let found = null;
    try {
      found = document.querySelector(target);
    } catch {
      throw new Error(`Tab.mount got '${target}', which is not a valid CSS selector`);
    }
    if (!found) throw new Error(`Tab.mount could not find '${target}' in the page`);
    return found;
  }
  throw new TypeError(`Tab.mount expects a DOM element or a CSS selector, not ${describe(target)}`);
}

function describe(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value;
}

function boot() {
  if (booted) return;
  booted = true;
  init();
}

/** Called once when the bundle loads; safe to call again after adding markup. */
export function autoInit() {
  if (typeof document === "undefined") return false;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
    return false;
  }
  boot();
  return true;
}

if (typeof globalThis !== "undefined") globalThis.Tab = api;

autoInit();
