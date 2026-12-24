// The runtime `tab serve` uses to render a page on the server.
//
// It is the normal runtime plus `hydrate`, which here means "render this view
// to an HTML string"; the browser build of the same module adopts that HTML
// instead. Everything else — state, components, keyed lists — is shared, so the
// server and the client walk the component tree identically.
import * as runtime from "./runtime.js";

export * from "./runtime.js";
export { renderToHTML, takeRender } from "./runtime.js";

/** On the server, "hydrating" means producing the markup the client adopts. */
export function hydrate(selector, render) {
  return runtime.renderToHTML(selector, render);
}

export function mount() {
  throw new Error("tab serve renders on the server; the page mounts in the browser");
}
