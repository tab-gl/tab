// `tab run` — a dev server with hot reload.
//
// Every `.tab` file is compiled on demand and served as a module. Import
// specifiers are rewritten with the current version, so a reload fetches the
// whole graph fresh. The runtime keeps state in a registry in dev mode, which
// is what makes "swap the view, keep the state" work: the new module tree
// reuses the same state cells as the old one.
import http from "node:http";
import path from "node:path";
import { watch } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { RUNTIME_FILE, REPO_ROOT, compileSource, loadGraph, relativeId, toPosix } from "./compiler.js";
import { TabError, formatError } from "./diagnose.js";
import { runTypeCheck } from "./check.js";
import { errorPageHTML, injectPage, pageHTML, renderPage, uiStyleTag } from "./ssr.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const RUNTIME_URL = "/@tab/runtime.js";
const RUNTIME_MODULES = new Map([
  ["/@tab/runtime.js", RUNTIME_FILE],
  ["/@tab/stdlib.js", path.join(REPO_ROOT, "runtime", "stdlib.js")],
  ["/@tab/ui.js", path.join(REPO_ROOT, "runtime", "ui.js")],
]);
const STDLIB_URL = "/@tab/stdlib.js";

const HMR_CLIENT = `
const overlayId = "__tab_error_overlay";
function showError(text) {
  let overlay = document.getElementById(overlayId);
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = overlayId;
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#150b0bdd;color:#ffd7d7;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding:28px;overflow:auto;white-space:pre-wrap;backdrop-filter:blur(2px)";
    overlay.addEventListener("click", () => overlay.remove());
    document.body.appendChild(overlay);
    const hint = document.createElement("div");
    hint.textContent = "Tab could not compile. Fix the file and save — this overlay closes itself. (click to dismiss)";
    hint.style.cssText = "color:#ff9d9d;margin-bottom:16px;font-weight:600";
    overlay.appendChild(hint);
    const body = document.createElement("div");
    body.id = "__tab_error_text";
    overlay.appendChild(body);
  }
  const body = document.getElementById("__tab_error_text");
  if (body) body.textContent = text;
}
function clearError() {
  document.getElementById(overlayId)?.remove();
}
const entry = ENTRY_URL;
let version = 0;
async function boot(v) {
  try {
    await import(entry + "&v=" + v);
    clearError();
  } catch (error) {
    showError(String((error && (error.stack || error.message)) || error));
  }
}
boot(version);
const events = new EventSource("/@tab/events");
events.onmessage = (message) => {
  let data;
  try { data = JSON.parse(message.data); } catch { return; }
  if (data.type === "update") {
    version = data.version;
    boot(version);
  } else if (data.type === "error") {
    showError(data.message);
  }
};
`;

/** The module that boots the app and listens for hot updates. */
function clientModule(entryPath, version) {
  const source = HMR_CLIENT.replace("ENTRY_URL", JSON.stringify(`${entryPath}?v=${version}`));
  return `<script type="module">${source}</script>`;
}

function shellHTML({ title, entryPath, version, css = null }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <script>globalThis.__tabDev = true;</script>
    ${css ? `<link rel="stylesheet" href="${css}" />` : ""}
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    </style>
    ${uiStyleTag()}
  </head>
  <body>
    <div id="app"></div>
    ${clientModule(entryPath, version)}
  </body>
</html>
`;
}

/**
 * Start the dev server. Resolves once it is listening.
 * Returns { server, url, close, version }.
 */
export async function startDevServer(entry, options = {}) {
  const entryPath = path.resolve(entry);
  // `src/main.tab` keeps the project root as the serving root, so `index.html`
  // and `styles.css` next to it work; a flat entry serves its own folder.
  const entryDir = path.dirname(entryPath);
  const root = path.resolve(options.root ?? (path.basename(entryDir) === "src" ? path.dirname(entryDir) : entryDir));
  const port = options.port ?? 3000;
  const host = options.host ?? "0.0.0.0";
  const typecheck = Boolean(options.types);
  const ssr = Boolean(options.ssr);
  const clients = new Set();
  let version = 0;
  let lastError = null;

  const entryURL = `/${toPosix(path.relative(root, entryPath)).replace(/\.tab$/, ".js")}`;

  const broadcast = (payload) => {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of clients) {
      try {
        client.write(data);
      } catch {
        clients.delete(client);
      }
    }
  };

  const check = async () => {
    const graph = await loadGraph(entryPath, { root });
    const problems = [];
    for (const module of graph.order) {
      try {
        if (typecheck) {
          const found = runTypeCheck(module.source, { filename: module.id });
          problems.push(...found.map((error) => ({ error, source: module.source })));
        } else {
          compileSource(module.source, { filename: module.path, root, runtimePath: RUNTIME_URL, format: "esm" });
        }
      } catch (error) {
        problems.push({ error, source: module.source });
      }
    }
    return { graph, problems };
  };

  const sendSSRPage = async (response, { title, css }) => {
    try {
      const page = await renderPage(entryPath, { root });
      const client = clientModule(entryURL, version);
      const projectIndex = path.join(root, "index.html");
      const hasIndex = !options.shell && (await stat(projectIndex).then((info) => info.isFile(), () => false));
      // A hand-written index.html keeps its own markup, styles and head.
      const injected = hasIndex
        ? injectPage(rewriteHTML(await readFile(projectIndex, "utf8"), { entryURL, version }), {
            appHtml: page.html,
            state: page.state,
          })
        : null;
      const rendered = injected ?? pageHTML({ title, html: page.html, state: page.state, css, client });
      response.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
      response.end(rendered);
    } catch (error) {
      sendErrorPage(response, error, { root, entryPath });
    }
  };

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/@tab/events") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      response.write(`data: ${JSON.stringify({ type: "connected", version })}\n\n`);
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    // The runtime is a real module graph now (runtime.js → stdlib.js, ui.js),
    // so every file it imports needs its own URL next to it.
    const runtimeFile = RUNTIME_MODULES.get(pathname);
    if (runtimeFile) {
      const body = await readFile(runtimeFile, "utf8");
      response.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-cache" });
      response.end(body);
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      const title = options.title ?? path.basename(root) ?? "Tab app";
      const hasCss = await stat(path.join(root, "styles.css")).then((info) => info.isFile(), () => false);
      const css = hasCss ? `/styles.css?v=${version}` : null;
      if (ssr) {
        await sendSSRPage(response, { title, css });
        return;
      }
      // Prefer a hand-written index.html in the project, else the dev shell.
      const projectIndex = path.join(root, "index.html");
      const hasIndex = await stat(projectIndex).then((info) => info.isFile(), () => false);
      if (hasIndex && !options.shell) {
        const body = await readFile(projectIndex, "utf8");
        response.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
        response.end(rewriteHTML(body, { entryURL, version }));
        return;
      }
      response.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
      response.end(shellHTML({ title, entryPath: entryURL, version, css }));
      return;
    }

    const relative = toPosix(pathname).replace(/^\//, "");
    const requested = path.resolve(root, relative);

    // A request for module.js is served from module.tab when it exists.
    if (pathname.endsWith(".js")) {
      const tabFile = requested.replace(/\.js$/, ".tab");
      if (await stat(tabFile).then((info) => info.isFile(), () => false)) {
        try {
          const source = await readFile(tabFile, "utf8");
          if (typecheck) {
            const problems = runTypeCheck(source, { filename: relativeId(root, tabFile) });
            if (problems.length) throw problems[0];
          }
          const result = compileSource(source, { filename: tabFile, root, runtimePath: RUNTIME_URL, format: "esm", ssr });
          const guard = url.searchParams.get("v") ?? String(version);
          const body = rewriteImports(result.code, guard);
          response.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-cache" });
          response.end(body);
        } catch (error) {
          lastError = error;
          const source = await readFile(tabFile, "utf8").catch(() => "");
          const message = error instanceof TabError ? formatError(error, source, { color: false }) : String(error?.stack ?? error);
          response.writeHead(200, { "Content-Type": MIME[".js"], "Cache-Control": "no-cache" });
          response.end(`console.error(${JSON.stringify(message)});\ndocument.dispatchEvent(new CustomEvent("tab:error"));\n`);
        }
        return;
      }
    }

    // Static files from the project, then from the repository (runtime, docs).
    for (const base of [root, REPO_ROOT]) {
      const candidate = path.resolve(base, relative);
      if (!candidate.startsWith(base)) continue;
      const info = await stat(candidate).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        const indexFile = path.join(candidate, "index.html");
        const indexInfo = await stat(indexFile).catch(() => null);
        if (indexInfo?.isFile()) {
          response.writeHead(200, { "Content-Type": MIME[".html"] });
          response.end(rewriteHTML(await readFile(indexFile, "utf8"), { entryURL, version }));
          return;
        }
        continue;
      }
      const type = MIME[path.extname(candidate).toLowerCase()] ?? "application/octet-stream";
      response.writeHead(200, { "Content-Type": type, "Cache-Control": candidate.endsWith(".js") ? "no-cache" : "public, max-age=60" });
      response.end(await readFile(candidate));
      return;
    }

    // Server rendering answers any page-shaped URL with the app, which is what
    // a client-side route needs on a hard refresh.
    if (ssr && request.method === "GET" && !path.extname(pathname)) {
      const hasCss = await stat(path.join(root, "styles.css")).then((info) => info.isFile(), () => false);
      await sendSSRPage(response, {
        title: options.title ?? path.basename(root) ?? "Tab app",
        css: hasCss ? `/styles.css?v=${version}` : null,
      });
      return;
    }

    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end(`Not found: ${pathname}`);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://localhost:${actualPort}/`;

  // Proactively compile on change so errors show up in the overlay immediately.
  let timer = null;
  let watcher = null;
  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const { problems } = await check();
        if (problems.length) {
          const { error, source } = problems[0];
          const message = error instanceof TabError ? formatError(error, source, { color: false }) : String(error?.stack ?? error);
          lastError = message;
          broadcast({ type: "error", message });
          return;
        }
        lastError = null;
        version += 1;
        broadcast({ type: "update", version });
      } catch (error) {
        const message = error instanceof TabError ? formatError(error, null, { color: false }) : String(error?.stack ?? error);
        lastError = message;
        broadcast({ type: "error", message });
      }
    }, 60);
  };
  try {
    watcher = watch(root, { recursive: true }, (event, filename) => {
      if (!filename) return;
      const name = filename.toString();
      if (name.endsWith(".tab") || name.endsWith(".html") || name.endsWith(".css")) onChange();
    });
  } catch {
    watcher = watch(root, (event, filename) => {
      if (filename?.toString().endsWith(".tab")) onChange();
    });
  }

  // Fail fast with a clear message if the entry does not compile. In server
  // rendering mode a broken page is fine to start with: every request answers
  // with the error page until the file is fixed.
  const initial = await check();
  if (initial.problems.length && !ssr) {
    const { error, source } = initial.problems[0];
    const message = error instanceof TabError ? formatError(error, source, { color: false }) : String(error?.stack ?? error);
    await new Promise((resolve) => server.close(resolve));
    watcher?.close();
    throw new TabError(message, { filename: relativeId(root, entryPath), line: error.line ?? 1, column: error.column ?? 1 });
  }

  return {
    server,
    url,
    port: actualPort,
    get version() {
      return version;
    },
    get error() {
      return lastError;
    },
    close: () =>
      new Promise((resolve) => {
        watcher?.close();
        for (const client of clients) client.end();
        clients.clear();
        server.close(() => resolve());
      }),
  };
}

/** Add a cache-busting version to relative imports so a reload refetches them. */
export function rewriteImports(code, version) {
  return code.replace(/(from\s+")(\.[^"]*)(")/g, (match, before, specifier, after) => {
    const [pathPart, ...rest] = specifier.split("?");
    const query = rest.join("?");
    return `${before}${pathPart}?${query ? `${query}&` : ""}v=${version}${after}`;
  });
}

/** Serve a readable error page instead of a blank screen. */
function sendErrorPage(response, error, { root, entryPath }) {
  const filename = error instanceof TabError && error.filename ? error.filename : path.basename(entryPath);
  let source = null;
  try {
    source = readFileSync(path.resolve(root, filename), "utf8");
  } catch {
    source = null;
  }
  const status = error instanceof TabError ? 500 : 500;
  response.writeHead(status, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
  response.end(errorPageHTML(error, { filename, source, status }));
}

/**
 * Point a hand-written index.html at the compiled entry module and give it the
 * same hot reload client the generated shell uses.
 */
function rewriteHTML(html, { entryURL, version }) {
  const client = clientModule(entryURL, version);
  const withClient = /<script\s+type="module"\s+src="[^"]*\.tab"[^>]*><\/script>/.test(html)
    ? html.replace(/<script\s+type="module"\s+src="[^"]*\.tab"[^>]*><\/script>/g, client)
    : html.includes("</body>")
      ? html.replace("</body>", `    ${client}\n  </body>`)
      : `${html}\n${client}`;
  const dev = withClient.includes("__tabDev = true")
    ? withClient
    : withClient.replace("<head>", `<head>\n    <script>globalThis.__tabDev = true;</script>`);
  // Hand-written pages get the UI tag stylesheet too; the runtime would add it
  // on first render, but shipping it with the page avoids an unstyled flash.
  if (/id="tab-ui-styles"/.test(dev)) return dev;
  if (dev.includes("</head>")) return dev.replace("</head>", `    ${uiStyleTag()}\n  </head>`);
  return `${uiStyleTag()}\n${dev}`;
}
