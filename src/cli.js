#!/usr/bin/env node
import { watch } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileFile } from "./compiler.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function usage() {
  console.log(`Tab 0.1.0

Usage:
  tab build <file.tab> [--watch]
  tab dev <file.tab> [--port 3000]
`);
}

async function build(input) {
  const outputs = await compileFile(input);
  for (const output of outputs) console.log(`Built ${output}`);
}

async function watchBuild(input) {
  const absolute = path.resolve(input);
  const rebuild = async () => {
    try {
      await build(absolute);
    } catch (error) {
      console.error(error.message);
    }
  };
  await rebuild();
  const watcher = watch(path.dirname(absolute), { recursive: true }, (_event, filename) => {
    if (!filename || filename.toString().endsWith(".tab")) void rebuild();
  });
  console.log("Watching .tab files. Press Ctrl+C to stop.");
  process.on("SIGINT", () => {
    watcher.close();
    process.exit(0);
  });
}

async function dev(input, port) {
  const absoluteEntry = path.resolve(input);
  const root = process.cwd();
  if (!absoluteEntry.startsWith(`${root}${path.sep}`)) {
    throw new Error("The dev entry must be inside the current directory");
  }
  const relativeEntry = path.relative(root, absoluteEntry).split(path.sep).join("/");
  const clients = new Set();
  const server = http.createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (pathname === "/__tab_events") {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      response.write("data: connected\n\n");
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }
    if (pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tab app</title></head>
<body><div id="app"></div><script type="module" src="/${relativeEntry.replace(/\.tab$/, ".js")}"></script>
<script>new EventSource("/__tab_events").onmessage=()=>location.reload()</script></body></html>`);
      return;
    }
    const target = path.resolve(root, `.${pathname}`);
    if (!target.startsWith(`${root}${path.sep}`) && target !== root) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    try {
      let content;
      let type;
      if (pathname.endsWith(".js")) {
        const sourcePath = target.replace(/\.js$/, ".tab");
        if (await stat(sourcePath).then(() => true, () => false)) {
          await compileFile(sourcePath, target);
        }
        content = await readFile(target);
        type = "text/javascript; charset=utf-8";
      } else {
        content = await readFile(target);
        type = pathname.endsWith(".css") ? "text/css" : pathname.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
      }
      response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      response.end(content);
    } catch (error) {
      if (error.code === "ENOENT") {
        response.writeHead(404).end("Not found");
      } else {
        console.error(error.message);
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end(error.message);
      }
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`Tab dev server: http://127.0.0.1:${port}`));
  const watcher = watch(root, { recursive: true }, (_event, filename) => {
    if (filename?.toString().endsWith(".tab")) {
      for (const client of clients) client.write("data: changed\n\n");
    }
  });
  process.on("SIGINT", () => {
    watcher.close();
    server.close();
  });
}

const [command, input, ...args] = process.argv.slice(2);
if (!command || command === "help" || command === "--help") {
  usage();
} else if (command === "build") {
  if (!input) {
    console.error("Usage: tab build <file.tab> [--watch]");
    process.exitCode = 1;
  } else if (args.includes("--watch")) {
    await watchBuild(input);
  } else {
    await build(input);
  }
} else if (command === "dev") {
  if (!input) {
    console.error("Usage: tab dev <file.tab> [--port 3000]");
    process.exitCode = 1;
  } else {
    const portIndex = args.indexOf("--port");
    const port = portIndex < 0 ? 3000 : Number(args[portIndex + 1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port must be between 1 and 65535");
    await dev(input, port);
  }
} else {
  console.error(`Unknown command '${command}'`);
  usage();
  process.exitCode = 1;
}
