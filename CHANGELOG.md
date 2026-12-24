# Changelog

## 0.3.0 — unreleased

The browser release: Tab now runs in a page with no build step.

**UI tags.** 32 official tags (`box`, `row`, `col`, `stack`, `card`, `wrap`, `grid`, `text`,
`head`, `sub`, `label`, `code`, `note`, `btn`, `field`, `picker`, `check`, `toggle`, `range`,
`form`, `list`, `item`, `table`, `cell`, `pic`, `icon`, `video`, `avatar`, `link`, `nav`,
`tab`, `popup`) are language-level primitives: the compiler emits `$tab.ui(…)`, one table in
`runtime/ui.js` maps them to markup, and their stylesheet ships with every render path.
Spellings are exact — there are no aliases. `onclick={…}` is accepted as a spelling of
`on:click={…}` and `tab fmt` writes the canonical form.

**Browser build.** `tab dist` writes `dist/tab.js`: one deterministic IIFE with the real
compiler, runtime, stdlib and UI tags, installing `window.Tab` (`compile`, `mount`,
`init`, `formatError`, `ui`, `version`). `<script type="text/tab">` programs are discovered
and mounted automatically into `data-mount="#sel"`, the nearest `#app`, or a container of
their own. Each program reports its own errors; `Tab.mount` returns a handle with
`dispose()`.

**Server rendering.** `tab serve` renders HTML per request and hydrates it in the browser,
with the state shipped as JSON. Page-shaped URLs render the app; errors render a readable
page. No build step.

**Security.** URL attributes (`href`, `src`, `action`, `formaction`, `poster`) drop
executable schemes on both render paths, including obfuscated ones (`java\tscript:`);
`data:image/…` is allowed only on `src`. Attribute names are validated before
serialisation.

**Verification.** 286 tests. The browser build is checked three ways: the dependency-free
suite, jsdom (real parser, selectors and events), and Playwright against real Chromium
(defer/async, layout from the stylesheet, focus and caret preservation, CSP with and
without `unsafe-eval`). `TAB_CHROMIUM=/path/to/chrome` points the Chromium suite at a build
you already have.

**Fixes.** `export { x }` no longer defines its getter twice when bundled; the parser and
template parser use namespace imports for their cycle; quotes around a mustache in markup
are text, not an unclosed string; `<col>` and `<link>` take children as UI tags; the dev
server serves `/@tab/ui.js`; diagnostics no longer touch `process` in a browser.

## 0.2.0

Type checking (`--types`), the formatter, the test runner, the module system, the dev
server with state-preserving hot reload, `tab build`, and the examples.

## 0.1.0

First version of the language: `state`, `do`, `view`, components, keyed lists.
