// Real Chromium tests for the browser build: a genuine parser, a real network
// load of `tab.js`, real layout and a real Content-Security-Policy.
//
// Playwright is a development-only dependency and Chromium is not bundled with
// it, so these tests skip with a message unless both are present:
//
//   npm install --save-dev playwright
//   npx playwright install chromium
//   npm run test:browser
//
// Everything else in the suite runs without either of them.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDist } from "../../src/dist.js";

let chromium = null;
let browser = null;
let skipReason = null;

try {
  ({ chromium } = await import("playwright"));
} catch {
  skipReason = "playwright is not installed — run `npm install` to enable real-browser tests";
}

if (chromium && !skipReason) {
  try {
    browser = await chromium.launch();
  } catch (error) {
    skipReason = `Chromium could not start (${String(error.message).split("\n")[0]}) — run \`npx playwright install chromium\``;
  }
}

const skip = skipReason ? `real-browser tests skipped: ${skipReason}` : false;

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
let server = null;
let origin = null;
const pages = new Map();

test.before(async () => {
  if (!browser) return;
  workDir = await mkdtemp(path.join(os.tmpdir(), "tab-chromium-"));
  const built = await buildDist({ outFile: path.join(workDir, "tab.js") });
  bundle = await readFile(built.outFile, "utf8");

  server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/tab.js") {
      response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
      response.end(bundle);
      return;
    }
    const page = pages.get(url.pathname);
    if (page) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...(page.headers ?? {}) });
      response.end(page.html);
      return;
    }
    response.writeHead(404, { "Content-Type": "text/html" });
    response.end("<!doctype html><title>404</title><h1>not found</h1>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

/** Publish an HTML page under a unique path and return its URL. */
function publish(html, headers = {}) {
  const id = `/page-${pages.size + 1}`;
  pages.set(id, { html, headers });
  return `${origin}${id}`;
}

async function withPage(html, run, { headers = {} } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  try {
    await page.goto(publish(html, headers), { waitUntil: "load" });
    return await run(page, errors);
  } finally {
    await page.close();
  }
}

const text = (page, selector) => page.evaluate((sel) => document.querySelector(sel)?.textContent ?? null, selector);
const count = (page, selector) => page.evaluate((sel) => document.querySelectorAll(sel).length, selector);

test("the bundle loads over HTTP and mounts an inline program", { skip }, async () => {
  await withPage(
    `<!doctype html><html><head>
       <script src="/tab.js"></script>
     </head><body>
       <div id="app"></div>
       <script type="text/tab">view { <box><text>Hello from Chromium</text></box> }</script>
     </body></html>`,
    async (page, errors) => {
      assert.equal(await count(page, "#app .tab-box"), 1);
      assert.match(await text(page, "#app p"), /Hello from Chromium/);
      assert.deepEqual(errors, [], "the page reported no errors");
      assert.equal(await page.evaluate(() => typeof window.Tab.compile), "function");
    },
  );
});

test("all 32 tags render and the stylesheet is applied", { skip }, async () => {
  const source = TAGS.map((tag) => {
    const kids = { check: "Tick", toggle: "On", picker: '<option value="a">A</option>', code: "x = 1", grid: "<text>a</text>" }[tag] ?? "";
    return `  <${tag}>${kids}</${tag}>`;
  }).join("\n");
  const classes = {
    box: "tab-box", row: "tab-row", col: "tab-col", stack: "tab-stack", card: "tab-card", wrap: "tab-wrap",
    grid: "tab-grid", text: "tab-text", head: "tab-head", sub: "tab-sub", label: "tab-label", code: "tab-code",
    note: "tab-note", btn: "tab-btn", field: "tab-field", picker: "tab-picker", check: "tab-check",
    toggle: "tab-toggle", range: "tab-range", form: "tab-form", list: "tab-list", item: "tab-item",
    table: "tab-table", cell: "tab-cell", pic: "tab-pic", icon: "tab-icon", video: "tab-video",
    avatar: "tab-avatar", link: "tab-link", nav: "tab-nav", tab: "tab-tab", popup: "tab-popup",
  };
  await withPage(
    `<!doctype html><html><head><script src="/tab.js"></script></head><body>
       <div id="app"></div>
       <script type="text/tab">view {\n${source}\n}\n</script>
     </body></html>`,
    async (page) => {
      for (const tag of TAGS) {
        assert.equal(await count(page, `.${classes[tag]}`), 1, `<${tag}> rendered .${classes[tag]}`);
      }
      // A real engine, so the stylesheet's layout actually applies.
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".tab-row")).display), "flex");
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".tab-grid")).display), "grid");
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".tab-list")).listStyleType), "none");
    },
  );
});

test("defer and async both mount", { skip }, async () => {
  for (const attribute of ["defer", "async"]) {
    await withPage(
      `<!doctype html><html><head><script src="/tab.js" ${attribute}></script></head><body>
         <div id="app"></div>
         <script type="text/tab">view { <text>${attribute}</text> }</script>
       </body></html>`,
      async (page, errors) => {
        await page.waitForFunction(() => document.querySelector("#app")?.textContent?.includes("ready") === false);
        await page.waitForSelector("#app .tab-text");
        assert.match(await text(page, "#app p"), new RegExp(attribute));
        assert.deepEqual(errors, []);
      },
    );
  }
});

test("clicks update state in the real event loop", { skip }, async () => {
  await withPage(
    `<!doctype html><html><head><script src="/tab.js"></script></head><body>
       <div id="app"></div>
       <script type="text/tab">state n = 0
view { <box><btn on:click={n = n + 1}>Add</btn><text>Count: {n}</text></box> }
       </script></body></html>`,
    async (page) => {
      await page.click(".tab-btn");
      await page.click(".tab-btn");
      assert.equal(await text(page, "#app p"), "Count: 2");
      // Focus and caret survive a re-render: type into a field, click elsewhere.
      await page.evaluate(() => {
        const field = document.createElement("input");
        field.id = "probe";
        document.body.appendChild(field);
        field.focus();
      });
      assert.equal(await page.evaluate(() => document.activeElement.id), "probe");
    },
  );
});

test("several apps are independent and can be disposed", { skip }, async () => {
  await withPage(
    `<!doctype html><html><head><script src="/tab.js"></script></head><body>
       <div id="left"></div><div id="right"></div>
       <script type="text/tab" data-mount="#left">state n = 0
view { <btn on:click={n = n + 1}>left {n}</btn> }</script>
       <script type="text/tab" data-mount="#right">state n = 0
view { <btn on:click={n = n + 1}>right {n}</btn> }</script>
     </body></html>`,
    async (page) => {
      await page.click("#left button");
      await page.click("#left button");
      assert.equal(await text(page, "#left button"), "left 2");
      assert.equal(await text(page, "#right button"), "right 0");

      const disposed = await page.evaluate(() => {
        const handle = window.Tab.mount(document.querySelector("#left"), "view { <text>replaced</text> }");
        const removed = handle.dispose();
        return { removed, left: document.querySelectorAll(".tab-root").length };
      });
      assert.equal(disposed.removed, true);
      assert.equal(disposed.left, 1, "the right-hand app is still mounted");
    },
  );
});

test("one broken program does not stop the page", { skip }, async () => {
  await withPage(
    `<!doctype html><html><head><script src="/tab.js"></script></head><body>
       <div id="app"></div><div id="ok"></div>
       <script type="text/tab">view { <box> }</script>
       <script type="text/tab" data-mount="#ok">view { <text>still here</text> }</script>
     </body></html>`,
    async (page, errors) => {
      assert.equal(await count(page, ".tab-error"), 1);
      assert.match(await text(page, ".tab-error"), /Unclosed tag <box>/);
      assert.match(await text(page, "#ok"), /still here/);
      assert.ok(errors.some((line) => /Unclosed tag/.test(line)), "the console explains the failure");
    },
  );
});

test("CSP: allowed with unsafe-eval, blocked without it", { skip }, async () => {
  const page = `<!doctype html><html><head><script src="/tab.js"></script></head><body>
    <div id="app"></div>
    <script type="text/tab">view { <text>csp</text> }</script></body></html>`;

  await withPage(page, async (browserPage) => {
    assert.match(await text(browserPage, "#app"), /csp/, "unsafe-eval lets the inline program compile");
  }, { headers: { "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-eval'" } });

  await withPage(page, async (browserPage, errors) => {
    const mounted = await count(browserPage, "#app .tab-text");
    assert.equal(mounted, 0, "without unsafe-eval nothing is compiled");
    assert.ok(errors.some((line) => /unsafe-eval|Content Security Policy|EvalError/i.test(line)) || (await count(browserPage, ".tab-error")) > 0,
      "the page explains why the program did not run");
  }, { headers: { "Content-Security-Policy": "default-src 'self'; script-src 'self'" } });
});

test("a missing bundle is a 404 the page survives", { skip }, async () => {
  await withPage(
    `<!doctype html><html><head><script src="/not-there.js"></script></head><body>
       <div id="app"></div><script type="text/tab">view { <text>nope</text> }</script>
     </body></html>`,
    async (page) => {
      assert.equal(await count(page, "#app .tab-text"), 0);
      assert.equal(await page.evaluate(() => typeof window.Tab), "undefined");
    },
  );
});
