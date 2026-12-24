// `tab init` — scaffold a project you can run immediately.
import { mkdir, writeFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { format } from "./formatter.js";

const MAIN = `import { Counter } from "./components/counter.tab"
import { Greeting } from "./components/greeting.tab"

state name = "friend"

view {
  <main class="app">
    <Greeting who={name} />
    <Counter step={1} />
    <footer>
      <p>Edit <code>src/main.tab</code> and save. The page updates and keeps its state.</p>
    </footer>
  </main>
}
`;

const COUNTER = `// A reusable component: state lives inside the component, props come from the
// parent, and each <Counter /> gets its own count.
export do Counter(step, start = 0) {
  state count = start

  do add() {
    count = count + step
  }

  do reset() {
    count = start
  }

  view {
    <section class="counter">
      <h2>Counter</h2>
      <p class="value">{count}</p>
      <div class="row">
        <button on:click={add}>+{step}</button>
        <button class="ghost" on:click={reset}>Reset</button>
      </div>
    </section>
  }
}
`;

const GREETING = `export do Greeting(who) {
  view {
    <header class="greeting">
      <h1>Hello {who}!</h1>
      <p>This is a Tab app. No bundler, no dependencies, just .tab files.</p>
    </header>
  }
}
`;

const HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Tab app</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.tab"></script>
  </body>
</html>
`;

const CSS = `:root {
  color-scheme: light dark;
  --accent: #4f46e5;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #f6f6fb;
  color: #16161d;
}

.app {
  width: min(560px, 92vw);
  padding: 2rem;
  border-radius: 16px;
  background: white;
  box-shadow: 0 12px 30px rgb(20 20 40 / 10%);
}

h1 { margin: 0 0 0.25rem; font-size: 1.6rem; }
h2 { margin: 0 0 0.5rem; font-size: 1rem; text-transform: uppercase; letter-spacing: 0.08em; color: #6b7280; }

.counter { margin-top: 1.5rem; border-top: 1px solid #eee; padding-top: 1rem; }
.value { font-size: 2.5rem; font-weight: 700; margin: 0.25rem 0 1rem; color: var(--accent); }

.row { display: flex; gap: 0.5rem; }

button {
  font: inherit;
  padding: 0.5rem 0.9rem;
  border-radius: 10px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: white;
  cursor: pointer;
}

button.ghost { background: transparent; color: var(--accent); }
button:active { transform: translateY(1px); }

footer { margin-top: 1.5rem; color: #6b7280; font-size: 0.85rem; }
code { background: #f3f4f6; padding: 0.1rem 0.3rem; border-radius: 4px; }

@media (prefers-color-scheme: dark) {
  body { background: #0f1015; color: #ececf1; }
  .app { background: #17181f; box-shadow: none; }
  code { background: #23252f; }
}
`;

const GITIGNORE = `node_modules/
dist/
.tab-cache/
*.js.map
`;

const TEST_FILE = `import { double } from "./logic.tab"

test("double doubles", do() {
  assertEqual(double(2), 4)
  assertEqual(double(-3), -6)
})
`;

const LOGIC = `export do double(value) {
  return value * 2
}
`;

const README = (name) => `# ${name}

Built with [Tab](https://github.com/tab-gl/tab): a small, English-first language
that compiles to plain JavaScript.

## Run it

\`\`\`sh
tab run src/main.tab   # dev server with hot reload
tab build src/main.tab # dist/app.js + dist/index.html
tab test               # run every *.test.tab file
tab fmt src            # format the sources
\`\`\`

## Layout

\`\`\`
src/main.tab              entry file: state + view
src/components/*.tab      components with props and their own state
src/logic.tab             plain functions you can test
src/logic.test.tab        tests, run with \`tab test\`
\`\`\`

The \`view { ... }\` block is markup with \`{expressions}\`. \`state\` is reactive: any
change rerenders the parts of the DOM that need it.
`;

/**
 * Create a new Tab project in `target`.
 * Returns the list of files written.
 */
export async function scaffold(target, options = {}) {
  const dir = path.resolve(target);
  const name = options.name ?? path.basename(dir);
  const existing = await readdir(dir).catch(() => []);
  if (existing.length && !options.force) {
    const hasFiles = existing.filter((entry) => !["node_modules", ".git"].includes(entry));
    if (hasFiles.length) {
      const error = new Error(`Directory '${dir}' is not empty. Use --force to write anyway.`);
      error.code = "ENOTEMPTY";
      throw error;
    }
  }
  const files = {
    "src/main.tab": MAIN,
    "src/components/counter.tab": COUNTER,
    "src/components/greeting.tab": GREETING,
    "src/logic.tab": LOGIC,
    "src/logic.test.tab": TEST_FILE,
    "index.html": HTML,
    "styles.css": CSS,
    "package.json": `${JSON.stringify(
      {
        name,
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: {
          dev: "tab run src/main.tab",
          build: "tab build src/main.tab",
          test: "tab test",
          fmt: "tab fmt src",
        },
      },
      null,
      2,
    )}\n`,
    ".gitignore": GITIGNORE,
    "README.md": README(name),
  };
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(dir, relative);
    await mkdir(path.dirname(file), { recursive: true });
    // Templates are written through the formatter so a new project is already
    // `tab fmt --check` clean.
    const body = relative.endsWith(".tab") ? format(contents, { filename: relative }) : contents;
    await writeFile(file, body, "utf8");
  }
  return { dir, name, files: Object.keys(files) };
}

export async function directoryHasFiles(dir) {
  const info = await stat(dir).catch(() => null);
  if (!info) return false;
  const entries = await readdir(dir).catch(() => []);
  return entries.some((entry) => !["node_modules", ".git"].includes(entry));
}
