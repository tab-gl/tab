import test from "node:test";
import assert from "node:assert/strict";
import { createProject } from "./harness.js";
import { startDevServer, rewriteImports } from "../src/dev.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/** Read the next SSE `data:` payload from a live EventSource connection. */
function nextEvent(iterator, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for a server-sent event")), timeout);
    (async () => {
      for (;;) {
        const { value, done } = await iterator.read();
        if (done) throw new Error("event stream closed");
        const text = new TextDecoder().decode(value);
        const match = /^data: (.*)$/m.exec(text);
        if (match) {
          clearTimeout(timer);
          resolve(JSON.parse(match[1]));
          return;
        }
      }
    })().catch((error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function withServer(project, entry, callback, options = {}) {
  const server = await startDevServer(path.join(project.dir, entry), { port: 0, root: project.dir, ...options });
  try {
    await callback(server);
  } finally {
    await server.close();
  }
}

test("serves the shell, the entry module and the runtime", async () => {
  const project = await createProject({
    "main.tab": `import { Counter } from "./counter.tab"
view { <main><Counter /></main> }`,
    "counter.tab": `export do Counter() { view { <p>hi</p> } }`,
  });
  try {
    await withServer(project, "main.tab", async (server) => {
      const html = await fetch(server.url).then((response) => response.text());
      assert.match(html, /__tabDev = true/);
      assert.match(html, /<div id="app"><\/div>/);
      assert.match(html, /\/main\.js\?v=0/);

      const module = await fetch(`${server.url}main.js?v=0`).then((response) => response.text());
      assert.match(module, /from "\/@tab\/runtime\.js"/);
      assert.match(module, /from "\.\/counter\.js\?v=0"/);
      assert.match(module, /\$tab\.mount/);

      const runtime = await fetch(`${server.url}@tab/runtime.js`).then((response) => response.text());
      assert.match(runtime, /export function mount/);

      const stdlib = await fetch(`${server.url}@tab/stdlib.js`).then((response) => response.text());
      assert.match(stdlib, /export function push/);

      // The runtime imports the UI tag table, so it needs its own URL too.
      assert.match(runtime, /from "\.\/ui\.js"/);
      const ui = await fetch(`${server.url}@tab/ui.js`);
      assert.equal(ui.status, 200);
      assert.match(await ui.text(), /export const UI_TAGS/);

      const counter = await fetch(`${server.url}counter.js?v=0`).then((response) => response.text());
      assert.match(counter, /\$tab\.component\("Counter"/);
    });
  } finally {
    await project.cleanup();
  }
});

test("a change bumps the version and tells connected browsers", async () => {
  const project = await createProject({ "main.tab": `view { <h1>one</h1> }` });
  try {
    await withServer(project, "main.tab", async (server) => {
      const response = await fetch(`${server.url}@tab/events`);
      const iterator = response.body.getReader();
      const connected = await nextEvent(iterator);
      assert.equal(connected.type, "connected");
      assert.equal(connected.version, 0);

      await writeFile(path.join(project.dir, "main.tab"), `view { <h1>two</h1> }`, "utf8");
      const same = await nextEvent(iterator);
      assert.equal(same.type, "update");
      assert.equal(same.version, 1);

      const updated = await fetch(`${server.url}main.js?v=1`).then((r) => r.text());
      assert.match(updated, /"two"/);
      await iterator.cancel();
    });
  } finally {
    await project.cleanup();
  }
});

test("a broken file sends the formatted error instead of an update", async () => {
  const project = await createProject({ "main.tab": `view { <h1>fine</h1> }` });
  try {
    await withServer(project, "main.tab", async (server) => {
      const response = await fetch(`${server.url}@tab/events`);
      const iterator = response.body.getReader();
      await nextEvent(iterator);

      await writeFile(path.join(project.dir, "main.tab"), `view { <h1>{if (}</h1> }`, "utf8");
      const event = await nextEvent(iterator);
      assert.equal(event.type, "error");
      assert.match(event.message, /main\.tab/);
      assert.match(event.message, /\^/);
      await iterator.cancel();
    });
  } finally {
    await project.cleanup();
  }
});

test("a hand-written index.html is pointed at the compiled entry", async () => {
  const project = await createProject({
    "main.tab": `view { <h1>hi</h1> }`,
    "index.html": `<!doctype html><html><head><title>Mine</title></head><body><div id="app"></div><script type="module" src="/main.tab"></script></body></html>`,
  });
  try {
    await withServer(project, "main.tab", async (server) => {
      const html = await fetch(server.url).then((response) => response.text());
      assert.match(html, /<title>Mine<\/title>/);
      assert.match(html, /__tabDev = true/);
      assert.match(html, /import\(entry \+ "&v=" \+ v\)/, "the hot reload client is injected");
      assert.match(html, /"\/main\.js\?v=0"/, "the client boots the compiled entry");
      assert.doesNotMatch(html, /src="\/main\.tab"/);
    }, { shell: false });
  } finally {
    await project.cleanup();
  }
});

test("a file that does not compile stops the server with a readable error", async () => {
  const project = await createProject({ "main.tab": `view { <h1>{oops(}</h1> }` });
  try {
    await assert.rejects(
      () => startDevServer(path.join(project.dir, "main.tab"), { port: 0, root: project.dir }),
      (error) => /main\.tab/.test(error.message),
    );
  } finally {
    await project.cleanup();
  }
});

test("rewriteImports keeps existing query strings intact", () => {
  assert.equal(
    rewriteImports(`import { a } from "./a.js";\nimport { b } from "../b.js?raw";`, 7),
    `import { a } from "./a.js?v=7";\nimport { b } from "../b.js?raw&v=7";`,
  );
});
