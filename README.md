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

Tab is deliberately small: one file format, one runtime, a handful of commands. The language
reads like English (`do`, `state`, `view`, `let`) and stays out of the way of the markup you
were going to write anyway. It also ships **32 official UI tags** (`<box>`, `<btn>`,
`<card>`, `<table>`, …) so a screen needs less markup — and the whole toolchain can be
loaded straight from a CDN with no build step at all.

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
| `tab dist` | Builds the browser build `dist/tab.js` for `<script src>` / CDN use. |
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


## The UI tags

Tab has 32 built-in tags. They are part of the language, not a library: the compiler
recognises the names and emits the same runtime call everywhere, so a `.tab` file,
`tab serve`, `tab build` and the browser build all render them identically. Each tag
becomes a plain HTML element with a `tab-…` class you can style or override.

The spellings are exact. There are no aliases — `img`, `pick`, `select` and `dialog`
are not Tab tags — and plain HTML elements (`div`, `input`, `option`, `tr`, …) are still
available whenever you need something the vocabulary does not cover.

Event handlers use the normal Tab syntax, `on:click={…}`; the HTML spelling
`onclick={…}` is accepted too and `tab fmt` rewrites it to the `on:` form.

### Layout

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<box>` | Padded, bordered surface: the default container. | `class`, `id`, `style` | anything |
| `<row>` | Children in a horizontal line. | `class`, `id` | anything |
| `<col>` | Children in a vertical column. | `class`, `id` | anything |
| `<stack>` | Vertical stack with a small gap between children. | `class` | anything |
| `<card>` | Raised panel for one piece of content. | `class` | anything |
| `<wrap>` | Centred, page-width wrapper with padding. | `class` | anything |
| `<grid>` | Responsive grid. `cols` sets the column count, `gap` the spacing. | `cols`, `gap` | anything |

### Text and content

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<text>` | A paragraph of body text. | `class` | text, `{expr}`, inline tags |
| `<head>` | Heading. `level` 1–6 picks the size (default 2). | `level`, `id` | inline content |
| `<sub>` | Secondary text: a subtitle or supporting line. | `class` | inline content |
| `<label>` | Form label; `for` points at a control id. | `for` | text |
| `<code>` | Block of monospaced code or preformatted output. | `class` | text |
| `<note>` | Callout for hints and warnings; `tone` is `info`, `warn` or `error`. | `tone` | inline content |

### Form and input

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<btn>` | Button. `type="submit"` inside a `<form>` submits it. | `type`, `disabled`, `on:` | text or inline tags |
| `<field>` | Single-line text input; `type` selects the input type. | `type`, `value`, `placeholder`, `name`, `disabled`, `required`, `readonly`, `min`, `max`, `step`, `on:` | none |
| `<picker>` | Dropdown. Children are `<option>` elements. | `value`, `name`, `disabled`, `multiple`, `on:` | `<option>` elements |
| `<check>` | Checkbox with its text. | `checked`, `name`, `value`, `disabled`, `on:` | the label text |
| `<toggle>` | Switch-style checkbox; same attributes as `<check>`. | `checked`, `name`, `disabled`, `on:` | the label text |
| `<range>` | Slider; `min`, `max` and `step` bound the value. | `value`, `min`, `max`, `step`, `on:` | none |
| `<form>` | Form container; `on:submit` receives the submit event. | `on:` | fields and buttons |

### Collection and data

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<list>` | Unordered list. | `class` | `<item>` children or a `{for}` loop |
| `<item>` | One entry in a list; `active` marks the current one. | `active` | anything |
| `<table>` | Data table. Rows are `<tr>`, cells are `<cell>`. | `class` | `<tr>` rows |
| `<cell>` | Table cell; `head` turns it into `<th>`. | `head`, `span` | inline content |

### Media

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<pic>` | Image. `src` and `alt` behave as in HTML. | `src`, `alt`, `width`, `height` | none |
| `<icon>` | Small inline glyph or emoji; `label` gives it an accessible name. | `label` | the glyph |
| `<video>` | Video player; `controls` is on unless you set it to `false`. | `src`, `controls`, `autoplay`, `loop`, `muted`, `poster` | optional `<source>` |
| `<avatar>` | Round profile image; `name` becomes the alt text, `size` the edge in pixels. | `src`, `name`, `alt`, `size` | none |

### Navigation and interaction

| Tag | What it is | Attributes | Children |
| --- | --- | --- | --- |
| `<link>` | Link; `href` may be a URL, a `#hash` or a route. | `href`, `target`, `download`, `on:` | text |
| `<nav>` | Navigation bar holding `<link>` and `<tab>` children. | `class` | inline tags |
| `<tab>` | Tab button; `active` marks the selected tab. | `active`, `disabled`, `on:` | text |
| `<popup>` | Floating panel, shown while `open` is true (default true). | `open` | anything |

A screen built from the vocabulary — no `div`s, no class names to remember:

```tab
state filter = "all"
state search = ""

view {
  <wrap>
    <stack>
      <head level={1}>Inbox</head>
      <row>
        <field value={search} placeholder="Search mail" on:input={search = "ada"} />
        <btn on:click={search = ""}>Clear</btn>
      </row>
      <nav>
        <tab active={filter == "all"} on:click={filter = "all"}>All</tab>
        <tab active={filter == "unread"} on:click={filter = "unread"}>Unread</tab>
      </nav>
      <list>
        <item active>
          <row>
            <avatar src="/ada.png" name="Ada Lovelace" />
            <text>Ada Lovelace</text>
            <sub>2 minutes ago</sub>
          </row>
        </item>
        <item>
          <row>
            <icon label="star">*</icon>
            <text>Weekly report</text>
          </row>
        </item>
      </list>
      <grid cols={2}>
        <card>
          <head level={3}>Storage</head>
          <range value={7} min={0} max={10} />
        </card>
        <card>
          <head level={3}>Account</head>
          <check checked>Email me</check>
          <toggle>Beta features</toggle>
        </card>
      </grid>
      <note tone="warn">Drafts are not sent until you press Send.</note>
    </stack>
  </wrap>
}
```

Notes on behaviour:

* A tag with `class="…"` adds to its own class, it does not replace it.
* `<check>`, `<toggle>` and `<avatar>` are one tag but more than one element: a checkbox is
  a `<label>` around an `<input>` and a `<span>`, an avatar is an `<img>` with a fixed size.
  Handlers on `<check>` go on the input, so `on:change` behaves as you expect.
* `<popup>` is positioned by CSS; give its parent `position: relative` if you want it
  anchored to a button. `open={shown}` toggles it without removing it from the DOM.
* The styles live in `Tab.ui.css` — one stylesheet, `id="tab-ui-styles"`, added to the page
  automatically. Override the `tab-…` classes to change the look; nothing is inlined per
  element except `<grid>`'s CSS variables.


## Use Tab directly from a CDN

`tab build` turns *one project* into a bundle. `tab dist` builds something else: the
browser build — a single file that contains the **real compiler, runtime, standard library
and all 32 UI tags**, so a page can compile and run Tab with no build step of its own.

```sh
$ tab dist
[1/4] compiling the browser entry
[2/4] bundling 9 modules (compiler, runtime, stdlib, UI tags)
[3/4] writing dist/tab.js
[4/4] verifying the written file
built dist/tab.js
  9 modules: compiler, runtime, stdlib, UI tags
  188.6 kB raw · 42.2 kB gzip · built in 45 ms
```

The sizes above are measured from the file that was written, so they match what your
server sends. The output is deterministic: the same sources produce the same bytes, and
the file starts with a version banner instead of a timestamp.

**Tab is a programming language, not a React wrapper.** The bundle contains no framework
and no dependencies; `dist/tab.js` is the compiler you already run from the CLI, compiled
for a browser. Nothing is fetched at runtime, and Node is only needed on the machine that
runs `tab dist`.

### 1. Add one script tag

Version-pinned URLs (the file is published with the npm package, so pin the version you
tested with):

```html
<script src="https://cdn.jsdelivr.net/npm/tab-language@0.3.0/dist/tab.js"></script>
<script src="https://unpkg.com/tab-language@0.3.0/dist/tab.js"></script>
```

`npm install tab-language` and serve `node_modules/tab-language/dist/tab.js` yourself if you
would rather not use a third party. `dist/` is not committed to the repository on purpose —
`tab dist` (or `npm run build:cdn`) regenerates it, and `npm publish` builds it for you.

### 2. Write Tab in the page

A complete page — copy it into a file and open it:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Tab from a CDN</title>
    <script src="https://cdn.jsdelivr.net/npm/tab-language@0.3.0/dist/tab.js"></script>
  </head>
  <body>
    <div id="app"></div>

    <script type="text/tab">
      state count = 0

      view {
        <wrap>
          <card>
            <head level={1}>Hello from Tab</head>
            <text>You clicked {count} times.</text>
            <btn on:click={count = count + 1}>Click me</btn>
          </card>
        </wrap>
      }
    </script>
  </body>
</html>
```

Nothing else is needed: no `type="module"`, no import map, no config file.

### 3. How a page is discovered and mounted

On load — and after `DOMContentLoaded` if the bundle arrived while the document was still
parsing — Tab finds every `<script type="text/tab">` **in document order** and mounts each
one independently:

* A script with `data-mount="#selector"` mounts into that element. The selector is
  validated, and a selector that matches nothing is an error rather than a silent no-op.
* Otherwise the nearest `#app` around the script is used; failing that, the first `#app`
  in the document.
* If the page has no `#app` at all, the program gets its own container inserted directly
  after its script tag. Nothing else on the page is created over or overwritten — a mount
  never clears the element it is given, it appends its own `.tab-root` container.
* Each `<script>` runs once. Loading the bundle twice, or calling `Tab.init()` again, will
  not mount a script a second time; `Tab.init()` does pick up markup added later.

```html
<div id="widgets"></div>

<script type="text/tab" data-mount="#widgets">
  view { <note>A second, independent program.</note> }
</script>

<script type="text/tab">
  view { <text>This one uses #app.</text> }
</script>
```

`defer` and `async` both work. With `async`, the bundle may run before or after the inline
scripts exist; the `DOMContentLoaded` fallback covers the case where it runs early.

### 4. `window.Tab`

The bundle adds exactly one global.

| Member | What it does |
| --- | --- |
| `Tab.compile(source, options?)` | Compiles Tab source and returns `{ code, ast, imports, exports, components, source, filename }`. No DOM, no state, no side effects. Throws a `TabError` with `filename`, `line`, `column`, `length` and `help`. `options.filename` names the program in errors, `options.mount` sets the selector the compiled code will mount into. |
| `Tab.mount(target, source, options?)` | Compiles and mounts one instance. `target` is an element or a selector. Returns a handle — see below. |
| `Tab.init()` | Mounts every not-yet-mounted script and returns the handles it created. This is what runs automatically. |
| `Tab.formatError(error)` | Renders an error as the same block the CLI prints, with a caret under the offending line. |
| `Tab.ui.tags` | The 32 tag names. |
| `Tab.ui.css` | The UI tag stylesheet as a string. |
| `Tab.version` | The version in the bundle's banner. |

`Tab.mount` returns a handle:

```js
const handle = Tab.mount("#panel", `
  state n = 0
  view { <btn on:click={n = n + 1}>{n}</btn> }
`);

handle.id;        // "tab-app-1"
handle.el;        // the element you passed in
handle.root;      // the container Tab created inside it
handle.disposed;  // false
handle.dispose(); // runs onCleanup hooks, detaches from the runtime, removes the container
```

Disposing twice is safe (the second call returns `false`), and one instance never touches
another: state, event listeners and cleanup hooks belong to their own app.

```html
<script>
  // A program built at runtime, e.g. from a fetch() response.
  const handle = Tab.mount(document.querySelector("#panel"), sourceFromServer);
  window.addEventListener("beforeunload", () => handle.dispose());
</script>
```

### 5. Errors

A program that fails to compile — or throws on its first render — never takes the page
with it. Each script reports its own failure, in the console and in a `.tab-error` block
placed where that program would have rendered, and the remaining scripts mount normally.

```
error: Unclosed tag <box>
  --> inline-2.tab:3:3
    |
  3 |   <box>
    |   ^
    |
  = help: close the tag with </box>
```

Use `data-name="inbox.tab"` (or an `id`) on a script tag to name it in error messages
instead of `inline-1.tab`.

### 6. Things to know

* **Content Security Policy.** Inline programs are compiled and then run with `new Function`,
  so the page needs `unsafe-eval` for `script-src`. If the policy forbids it, the program
  does not run and the page shows an error block naming the directive, with the way out
  (`allow 'unsafe-eval'`, or compile ahead of time with `tab build`). Both cases are covered
  by the Chromium tests.
* **Inline programs cannot `import`.** Everything a page needs has to be in the script, or
  in a project you bundle with `tab build`. Importing from an inline program is a clear
  error, not a silent failure.
* **Write `</script>` never inside a program.** Browsers end the script tag at that
  sequence; escape it as `<\/script>` in a string, as in HTML.
* **Dynamic values are escaped.** `{text}` inserts text nodes and attributes are set with
  the DOM, so data from `fetch` or `localStorage` cannot inject markup. Use `raw()` only
  for markup you produced yourself.
* **URLs are filtered.** `href`, `src`, `action`, `formaction` and `poster` drop executable
  schemes (`javascript:`, `vbscript:`, `data:text/html,…`) on both the server and the
  client, including obfuscated spellings such as `java\tscript:`. Relative URLs, `#hash`,
  `http(s)`, `mailto:`, `tel:` and `data:image/…` (on `src`) pass through.
* **Pin the version.** The bundle is the compiler: upgrading it changes error messages and
  generated code, so pin the exact version in the URL and test before bumping.
* **Caching.** Serve `dist/tab.js` with a long `max-age` and a version in the path or query
  (`?v=0.3.0`); it never changes between releases.
* **Browsers.** The bundle is shipped as written — no transpiling. It needs ES2020 syntax
  plus `replaceAll`, `.at()` and `Object.hasOwn`, so Chrome/Edge 93+, Firefox 92+ and
  Safari 15.4+ (late 2021 and later) run it as-is.
* **Which is which.** `tab build` bundles *your project* (`dist/app.js`), `tab dist` builds
  *the toolchain* (`dist/tab.js`). The two are independent and can be used together.

### Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Nothing renders and the console is quiet | The script tag is missing `type="text/tab"`, or the bundle was never loaded (check the network tab for `tab.js`). |
| `Uncaught SyntaxError: Unexpected token '<'` | The server returned an HTML 404 page for `tab.js`; fix the URL. |
| `Tab is not defined` | The bundle is loaded after the code that uses it, or it failed to load. Put the `<script src>` first. |
| `data-mount="#x" matched no element` | The element does not exist yet or the selector is wrong. The script must come after the element, or use `DOMContentLoaded`. |
| `EvalError` / CSP console error | The page's CSP forbids `new Function`; allow `unsafe-eval` for this bundle or use `tab build`. |
| Program renders twice | Two copies of the bundle on the page. Keep one; extra copies never mount a script twice, but they do waste bandwidth. |
| Tag renders but is unstyled | The page's CSS is overriding the `tab-…` classes, or `Tab.ui.css` was removed. |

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
* `test/` — 286 tests: every language feature, the UI tags, the browser build, the
  formatter's round trips, module semantics, the CLI, the dev server and every example.
  264 of them run on a clean checkout; 12 more run once `npm install` brings in jsdom, and
  10 drive real Chromium through Playwright.

The generated code is readable on purpose: `state count = 0` becomes
`const $s0 = $tab.state(0, "main.tab#count")` and `{count}` becomes `$s0.get()`.


## Testing

Three levels, in order of convenience. Only the first is needed to work on Tab.

```sh
node --test                 # 264 tests: no install, no dependencies
npm install                 # adds jsdom + playwright (development only)
npm run test:dom            # the browser build inside jsdom: real parser, selectors, events
npx playwright install chromium
npm run test:browser        # the same pages in real Chromium over HTTP, incl. CSP
TAB_CHROMIUM=/path/to/chrome npm run test:browser   # ...or use a Chromium build you have
```

* **`node --test`** — everything that does not need a browser: lexer, parser, codegen,
  formatter, types, runtime, UI tags, modules, SSR, the CLI, the dev server, the browser
  build's bytes, and the CDN bootstrap against the small fake DOM in `test/harness.js`.
  Works on a clean checkout with no `npm install`.
* **`npm run test:dom`** (`test/browser.test.js`) — evaluates the built `dist/tab.js`
  inside jsdom, so the page is parsed by a real HTML parser, selectors are real, events are
  real and `readyState` behaves like a page. Covers all 32 tags, reactivity, `data-mount`,
  several programs, error isolation, disposal and the URL filter.
* **`npm run test:browser`** (`test/browser/chromium.test.js`) — Playwright drives real
  Chromium against an HTTP server: `defer`/`async`, all 32 tags rendered by a real engine,
  layout from the stylesheet (rows on one line, grid columns, a 48px avatar, a switch with
  a box), clicks, focus and caret surviving a re-render, disposal, a broken program among
  healthy ones, and a Content-Security-Policy that allows `unsafe-eval` versus one that
  does not. It skips (with the install command in the message) when Playwright or the
  Chromium binary is missing, and `TAB_CHROMIUM=/path/to/chrome` points it at a Chromium
  build you already have.

The Chromium suite is the one that can disagree with the rest: jsdom has no layout engine
and does not enforce CSP. All three levels pass on this tree — `286 tests: 286 pass, 0 fail`
with a browser available, and `264 pass / 22 skipped` on a clean checkout without one.

## Releasing

The published package is whatever `npm pack` produces. It is checked like this:

```sh
npm pack --dry-run                     # runs prepack: builds dist/tab.js
npm pack --dry-run --json | grep tab.js
npx tab dist --quiet                   # what prepack runs; --quiet keeps stdout clean
```

`prepack` builds `dist/tab.js` so the tarball always carries a bundle that matches the
source, `prepublishOnly` builds it again and runs the test suite, and `unpkg`/`jsdelivr`
in `package.json` point at it — which is what makes
`https://cdn.jsdelivr.net/npm/tab-language@0.3.0/dist/tab.js` work without a build step on
the consumer's side.

Before tagging a release:

1. `node --test` and `npm run test:dom` green; `npm run test:browser` green on a machine
   with Chromium.
2. `npm pack`, then install the tarball in an empty directory and run `tab --version`,
   `tab init app`, `tab test`, `tab build` and `tab dist` from it. The tarball must not
   need the repository.
3. `npm run fmt -- --check` (or `tab fmt --check src test examples`) is clean.
4. Bump `version` in `package.json` and `VERSION` in `src/browser.js` together — the bundle
   banner carries it and `tab dist` fails the build if they disagree.
5. `git tag vX.Y.Z`, publish, then confirm the jsDelivr and unpkg URLs answer for that
   exact version.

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
* The compiler emits ES2020. The runtime uses a few ES2021/ES2022 built-ins
  (`replaceAll`, `.at`, `Object.hasOwn`), so it targets browsers from late 2021 on.

```sh
node --test                     # the full suite, no install needed
npm run test:dom                # the bundle in jsdom (needs `npm install`)
npm run test:browser            # the bundle in Chromium (needs Playwright + Chromium)
node src/cli.js fmt src test examples
```

MIT licensed.
