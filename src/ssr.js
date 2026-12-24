// Server rendering for `tab serve`.
//
// The entry (and everything it imports) is compiled with the *server* runtime,
// which turns `$tab.hydrate(...)` into "give me the HTML for this view". The
// same values used for the render are collected and shipped to the browser, so
// hydration starts from what the page already shows.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT, compileSource, loadGraph, relativeId, toPosix } from "./compiler.js";
import { TabError, formatError } from "./diagnose.js";
import { uiCSS } from "../runtime/ui.js";

export const SERVER_RUNTIME = path.join(REPO_ROOT, "runtime", "server.js");

// Compiling on every request would be wasteful; the sources decide the cache
// key, so an edit invalidates it and the next refresh renders the new page.
const cache = new Map();
const MAX_CACHE = 4;

function stampOf(graph) {
  let hash = 2166136261;
  for (const module of graph.order) {
    const text = `${module.id}\u0000${module.source}`;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(36);
}

/**
 * Render the page for an entry file.
 * Resolves to { html, state, modules, root } — `state` holds every value the
 * render created, keyed exactly as the browser will key it.
 */
export function renderPage(entry, options = {}) {
  // Renders share `lastRender` and the state collector, so they take turns.
  const run = queue.then(() => renderNow(entry, options), () => renderNow(entry, options));
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

let queue = Promise.resolve();

async function renderNow(entry, options = {}) {
  const entryPath = path.resolve(entry);
  const root = path.resolve(options.root ?? path.dirname(entryPath));
  const graph = await loadGraph(entryPath, { root });
  const stamp = stampOf(graph);
  const known = cache.get(stamp);
  if (known) return known;

  const runtimeURL = pathToFileURL(SERVER_RUNTIME).href;
  const workDir = await mkdtemp(path.join(os.tmpdir(), "tab-ssr-"));
  let entryOutput = null;
  for (const module of graph.order) {
    const compiled = compileSource(module.source, {
      filename: module.path,
      root,
      runtimePath: runtimeURL,
      format: "esm",
      ssr: true,
    });
    const relative = toPosix(path.relative(root, module.path)).replace(/\.tab$/, ".js");
    const output = path.resolve(workDir, relative);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, compiled.code, "utf8");
    if (module.path === entryPath) entryOutput = output;
  }

  const runtime = await import(runtimeURL);
  const collected = new Map();
  globalThis.__tabCollectState = collected;
  try {
    await import(pathToFileURL(entryOutput).href);
  } finally {
    delete globalThis.__tabCollectState;
  }
  const rendered = runtime.takeRender();
  const result = {
    html: rendered?.html ?? "",
    state: Object.fromEntries(collected),
    root,
    entry: relativeId(root, entryPath),
    modules: graph.order.map((module) => relativeId(root, module.path)),
  };

  cache.set(stamp, result);
  pruneCache();
  return result;
}

function pruneCache() {
  for (const key of [...cache.keys()].slice(0, Math.max(0, cache.size - MAX_CACHE))) cache.delete(key);
}

/** JSON that is safe inside a <script> tag. */
export function safeJson(value) {
  return JSON.stringify(value ?? {})
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * Build the served page: the app markup is already in `#app`, the collected
 * state rides along, and the client module boots with `hydrate`.
 */
/**
 * The UI tag stylesheet, inline. Server-rendered HTML and the dev server ship
 * it with the page so the first paint is already styled; the browser runtime
 * looks for this id and does not add a second copy.
 */
export function uiStyleTag() {
  return `<style id="tab-ui-styles">\n${uiCSS()}</style>`;
}

export function pageHTML({ title, html, state, client, css = null, lang = "en" }) {
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeText(title)}</title>
    <script>globalThis.__tabDev = true;</script>
    ${css ? `<link rel="stylesheet" href="${escapeAttribute(css)}" />` : ""}
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    </style>
    ${uiStyleTag()}
  </head>
  <body>
    <div id="app">${html}</div>
    <script>globalThis.__tabState = ${safeJson(state)};</script>
    ${client}
  </body>
</html>
`;
}

/**
 * Put server-rendered markup, its state and the client module into a
 * hand-written index.html. Returns null when the page has no `#app` container,
 * so the caller can fall back to the generated shell.
 */
export function injectPage(html, { appHtml, state }) {
  const empty = /<div id="app"\s*\/>|<div id="app">\s*<\/div>/;
  if (!empty.test(html)) return null;
  const stateTag = `<script>globalThis.__tabState = ${safeJson(state)};</script>`;
  const filled = html.replace(empty, `<div id="app">${appHtml}</div>`);
  // The state has to be in place before the client module runs; modules are
  // deferred, so dropping it just in front of the script is enough.
  const moduleAt = filled.indexOf('<script type="module"');
  if (moduleAt >= 0) return `${filled.slice(0, moduleAt)}${stateTag}\n    ${filled.slice(moduleAt)}`;
  return filled.replace(/<\/body>/, `    ${stateTag}\n  </body>`);
}

/** A rendered error page: what broke, where, and the source line around it. */
export function errorPageHTML(error, { filename = null, source = null, status = 500 } = {}) {
  const body =
    error instanceof TabError
      ? formatError(error, source, { color: false })
      : `${error?.name ?? "Error"}: ${error?.message ?? error}${filename ? `\nwhile rendering ${filename}` : ""}${
          error?.stack ? `\n\n${String(error.stack).split("\n").slice(1, 6).join("\n")}` : ""
        }`;
  const heading = error instanceof TabError ? "Tab could not compile this page" : "Tab could not render this page";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${status} · ${escapeText(heading)}</title>
    <style>
      :root { color-scheme: dark; }
      body { margin: 0; background: #150b0b; color: #ffd7d7; font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
      main { max-width: 900px; margin: 0 auto; padding: 3rem 1.5rem; }
      h1 { font-size: 1rem; letter-spacing: .08em; text-transform: uppercase; color: #ff9d9d; margin: 0 0 1.5rem; }
      pre { white-space: pre-wrap; word-break: break-word; margin: 0; }
      p.hint { color: #b98f8f; margin-top: 2rem; font-size: 12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeText(heading)}</h1>
      <pre>${escapeText(body)}</pre>
      <p class="hint">Fix the file and refresh — this page is rendered fresh on every request.</p>
    </main>
  </body>
</html>
`;
}

function escapeText(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttribute(value) {
  return escapeText(value).replaceAll('"', "&quot;");
}
