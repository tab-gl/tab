# Tab

A small, English-first programming language for building reactive apps. Tab is hand-written and compiles `.tab` files to plain JavaScript, using a tiny DOM runtime with no framework, bundler, or source maps.

## Run it

Requires Node.js 20 or newer.

```sh
npm link
tab build examples/counter.tab
tab build examples/counter.tab --watch
tab dev examples/counter.tab
```

Open the URL printed by `tab dev`. It recompiles imported Tab files as they are requested and reloads the page when a `.tab` file changes. The root `index.html` loads the built counter example.

## A small app

```tab
state count = 0

fn increment() {
  count = count + 1
}

view {
  <main>
    <h1>Count: {count}</h1>
    <button on:click={increment}>Add one</button>
  </main>
}
```

## Language

The first release supports `let`, top-level `state`, numbers, strings (with `{expression}` interpolation), booleans, `null`, arrays, objects, `if`/`else`, `while`, named and anonymous `fn` functions, closures, imports/exports, line and block comments, and a `view` block with HTML tags, interpolated text/attributes, and `on:event={handler}` listeners. State writes rerender mounted views. The `each(array, fn(item) { ... })` helper renders escaped list items.

`state` declarations are top-level. `each` escapes its returned text; values inside `view` are escaped by default. HTML in a `view` is static except for `{expression}` insertions and event attributes. Imports use named exports and relative `.tab` paths.

The implementation pipeline is a hand-written lexer, recursive-descent/precedence parser, AST, and JavaScript emitter. Type checking is not included yet.

## Examples

See `examples/` for counter, list, form, todo, timer, and fetch-a-URL apps.
