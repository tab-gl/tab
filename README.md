# Tab

**A small language for building apps.** Write `.tab` files, get plain JavaScript with a
reactive runtime. No bundler config, no dependencies, no build step to think about.

```tab
state count = 0

do add() {
  count = count + 1
}

view {
  <main>
    <h1>Count: {count}</h1>
    <button on:click={add}>Add one</button>
  </main>
}
```

That is a whole app. `tab run main.tab` serves it; `tab build main.tab` produces a
self-contained `dist/app.js` you can drop on any static host.

Tab is deliberately small: one file format, one runtime, five commands. The language reads
like English (`do`, `state`, `view`, `let`) and stays out of the way of the markup you were
going to write anyway.

---

## Quick start

```sh
npx tab-language init my-app
cd my-app
npx tab-language run src/main.tab   # dev server with hot reload
```

Or, from a checkout of this repository:

```sh
node src/cli.js run examples/counter/main.tab
```

### Commands

| Command | What it does |
| --- | --- |
| `tab run <entry.tab>` | Dev server with hot reload. State survives every edit. |
| `tab serve <entry.tab>` | Server-rendered dev server: HTML per request, hydrated in the browser. |
| `tab build <entry.tab>` | Bundles to `dist/app.js` + `dist/index.html` + a source map. |
| `tab fmt [paths…]` | Formats `.tab` files. `--check` lists what would change. |
| `tab test [paths…]` | Runs every `*.test.tab` file. |
| `tab init [dir]` | Scaffolds a project that already runs, builds and passes its tests. |

Useful flags: `--types` (type check first), `--port`, `--out`, `--title`, `--force`,
`--check`, `--verbose`.

---

## The language

### State is the app

```tab
state name = "world"
state count = 0
```

`state` creates a reactive value. Assigning to it rerenders only the DOM that reads it —
there is no `setState`, no dependencies array, no subscriptions.

```tab
do bump() {
  count = count + 1          // this is the whole update story
}
```

### Views are markup

`view { … }` is a block of HTML with `{expressions}` inside. Attributes, events, nested
elements: all the HTML you know, plus values.

```tab
view {
  <main class={count > 0 ? "busy" : ""}>
    <h1>Hello {name}</h1>
    <button on:click={bump} disabled={count > 9}>Count: {count}</button>
  </main>
}
```

* Text and `{values}` render next to each other: `<p>Count: {count}</p>`.
* `on:click`, `on:input`, `on:change`, `on:submit`, `on:keydown` … attach handlers.
* Attributes take `{expressions}` or plain strings; void tags (`<br>`, `<input>`) stay
  unclosed, components always self-close (`<Counter />`).
* HTML comments and `//` comments inside a view are kept by the formatter.

### Control flow reads like sentences

```tab
view {
  {if (count === 0) {
    <p>Nothing yet.</p>
  } else if (count === 1) {
    <p>One click.</p>
  } else {
    <p>{count} clicks.</p>
  }}

  <ul>
    {for (item, index of items) key={item.id} {
      <li>{index + 1}. {item.text}</li>
    }}
  </ul>
}
```

`key={…}` lets the runtime move DOM nodes instead of rebuilding them, so inputs keep focus
and focus stays where you left it. Inside `{for …}` the loop variable is in scope.

Ternary and `??` work exactly where you expect:

```tab
view {
  <p>{user ? user.name : "guest"}</p>
  <p>{settings.title ?? "Untitled"}</p>
}
```

### Functions and components are the same keyword

Any `do` with a `view` is a component.

```tab
// components/counter.tab
export do Counter(step = 1, start = 0) {
  state count = start

  do add() {
    count = count + step
  }

  view {
    <section>
      <p>{count}</p>
      <button on:click={add}>+{step}</button>
    </section>
  }
}
```

```tab
// main.tab
import { Counter } from "./components/counter.tab"

view {
  <main>
    <Counter step={2} />
    <Counter start={10} />
  </main>
}
```

* Props are plain parameters; `step = 1` is a default.
* `state` inside a component belongs to that instance — two `<Counter />`s never share.
* Children arrive as `children`: `<Card title="Hi">anything</Card>` renders `{children}`
  inside the card.
* Lifecycle: `onMount(do() { … })` and `onCleanup(do() { … })`.

### Modules

```tab
export let version = 2
export do format(n) { return "#" + n }
export { format as render }              // rename on the way out
export { where, when } from "./time.tab" // pass through another module
```

```tab
import { format, version } from "./lib/format.tab"
```

Exports stay live: if a module reassigns `version`, importers see the new value.

### The standard library

No imports needed — these names are always in scope:

| | |
| --- | --- |
| Lists | `push(list, item)`, `pop(list)`, `filter(list, fn)`, `map(list, fn)`, `join(list, sep)` |
| Data | `fetchJSON(url)` — resolves to parsed JSON, rejects with a readable message |
| Storage | `store("key", initial)` — a `state` that persists in `localStorage` |
| Browser | `navigate("/path")` — sets the hash, `escapeHTML(value)` |

List helpers return new lists, which is what makes `items = push(items, item)` trigger a
rerender.

### Tests are `.tab` files too

```tab
// lib/todo.test.tab
import { addItem } from "./todo.tab"

test("addItem ignores blanks", do() {
  assertEqual(addItem([], "   "), [])
  assertEqual(addItem([], "milk")[0].text, "milk")
})
```

```sh
$ tab test
ok 1 - lib/todo.test.tab › addItem ignores blanks
ok 2 - lib/todo.test.tab › ids keep counting up

4 passed, 0 failed
```

`test(name, fn)`, `assert(condition, message)` and `assertEqual(actual, expected, message)`
are built in. A bare `assert(...)` at the top of a file is a test of its own.

### Types are optional

Tab compiles without a type pass. Add annotations when you want them and run with
`--types`:

```tab
state name: string = ""
state count: number = 0

do greet(who: string): string {
  return "hello " + who
}
```

```sh
$ tab build src/main.tab --types
error: Cannot assign 'string' to 'number'
  --> src/main.tab:2:7
   |
 2 | state count: number = "zero"
   |        ^^^^^
```

Only annotated code is checked, so you can adopt types one function at a time.

---

## Errors you can read

Compile errors point at the line, the column and the fix:

```sh
$ tab run src/main.tab
error: Unknown component 'Countr'
  --> src/main.tab:7:6
   |
 7 |     <Countr step={1} />
   |      ^^^^^^
   |
   = help: did you mean 'Counter'?
```

The same care is spent on runtime warnings (a bad `onMount` cleanup, a failed fetch) and on
the dev server overlay: fix the file, save it, and the overlay closes itself.

---

## Dev server and hot reload

`tab run` compiles each `.tab` file on request and watches the project. When a file
changes, the browser re-imports the graph and mounts it again — but state cells live in a
registry keyed by component and name, so **the app keeps its state while you edit**. Type
into an input, edit a component, save: the text is still there.

Compile errors show up as an overlay without breaking the running app.

## Server rendering

`tab serve` renders the page's HTML on the server for **every request**, so the first
paint is the real markup — no blank screen, and the page reads fine with JavaScript off.
The browser then hydrates that markup and the page becomes interactive.

```sh
$ tab serve src/main.tab
Tab server-rendered dev server ready
  local:    http://localhost:3000/
  mode:     HTML is rendered on every request, then hydrates in the browser
```

`tab run --ssr` is the same thing. Nothing is built ahead of time: the `.tab` files are
compiled when the request comes in, so editing a file and refreshing shows the new HTML.

```sh
$ curl -s localhost:3000/ | head -c 300
<div id="app"><main><h1>Count: 3</h1><button>Add one</button></main></div>
<script>globalThis.__tabState = {"module:main.tab#count":3};</script>
<script type="module">…</script>
```

Three things make it work:

* **The same escaping on both sides.** Text and attribute values go through one function,
  so `"Hello <world>"` is `Hello &lt;world&gt;` on the server and the same characters in the
  DOM after hydration.
* **The state travels with the page.** Every value the render created is collected under
  the key the browser will compute for it (`module:main.tab#count`, `/root/0:Counter.count`)
  and shipped as JSON — escaped so it cannot break out of its `<script>`. Hydration starts
  from those values instead of the defaults.
* **Hydration adopts, it does not rebuild.** The client walks the existing nodes, attaches
  event handlers and reuses them, so the DOM that was painted is the DOM you interact
  with. If the markup and the view disagree, the page falls back to a full render.

Components, props, keyed lists and `store()` all render on the server. `onMount` runs in
the browser only — after hydration — so timers and listeners are never started twice.
Any page-shaped URL (`/about`, `/settings/profile`) gets the rendered app as well, so a
route survives a hard refresh; missing files still 404.

A broken page answers with a readable error page instead of a blank response, including
the file, line and caret:

```sh
$ curl -sI localhost:3000/            # HTTP/1.1 500
$ curl -s localhost:3000/ | grep -A3 'could not compile'
Tab could not compile this page
error: Unexpected end of file
  --> src/main.tab:2:13
```

`tab run` (client-only) and `tab build` are unchanged.

## Builds

```sh
$ tab build src/main.tab
built dist/
  dist/app.js
  dist/index.html
  dist/app.js.map
  6 modules, 30.4 kB, source map included
```

`dist/app.js` is a single IIFE that carries the runtime, the standard library and your
modules. No loader, no import maps, no `type="module"` needed. Open `dist/index.html` from
the filesystem and it works.

---

## How it works

```
.tab source
   │  lexer.js ── tokens (view bodies are captured raw)
   │  parser.js ─ AST (statements, functions, imports)
   │  view.js ─── templates → Text | Element | Expr | If | For
   │  types.js ── optional annotations pass
   │  codegen.js  AST → JavaScript, with source mappings
   │  bundler.js  modules → one IIFE, inlined runtime
   ▼
plain JavaScript
```

* `runtime/` — the reactive core: `state`, components, keyed lists, DOM patching, hooks.
  No dependencies.
* `src/` — the toolchain: lexer, parser, template parser, type checker, code generator,
  formatter, bundler and dev server.
* `test/` — 189 tests: every language feature, the formatter's round trips, module
  semantics, the CLI, the dev server and every example.

The generated code is readable on purpose: `state count = 0` becomes
`const $s0 = $tab.state(0, "main.tab#count")` and `{count}` becomes `$s0.get()`.

---

## Examples

| Example | Shows |
| --- | --- |
| [`counter`](examples/counter/main.tab) | components, props with defaults, local state |
| [`todo`](examples/todo/main.tab) | keyed lists, `store()` persistence, `else if`, tests |
| [`form`](examples/form/main.tab) | input handling, validation, annotated types |
| [`fetch`](examples/fetch/main.tab) | `fetchJSON`, loading and error states, `??` |
| [`timer`](examples/timer/main.tab) | `onMount` / `onCleanup`, toggling behaviour |
| [`router`](examples/router/main.tab) | hash routing with `navigate` and `hashchange` |
| [`layout`](examples/layout/main.tab) | children inside a component, mixed content |

```sh
node src/cli.js run examples/todo/main.tab
node src/cli.js test examples/todo
```

## Notes and limits

* Components render into `#app` unless you mount somewhere else yourself.
* No `await` (use `.then()` — the compiler suggests the rewrite), no `this`, no classes,
  no build plugins. Modules, state, markup and functions are the whole surface.
* Everything compiles to ES2020. Any browser from the last few years works.

```sh
node --test                     # the full suite
node src/cli.js fmt src test examples
```

MIT licensed.
