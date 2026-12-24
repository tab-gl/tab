// The official Tab UI tags.
//
// These are language-level tags: the compiler recognises the names and emits
// `$tab.ui("name", props, children)`, so a `.tab` file, `tab build`, `tab
// serve` and the browser CDN bundle all go through this one table. Each entry
// describes the HTML element a tag becomes, the class it always carries, the
// attributes it accepts and whether it can have children.
//
// Tag names are exact. There are no aliases (`img`, `pick`, `select` and
// `dialog` are not Tab tags) and HTML elements are still available when a
// program needs something the vocabulary does not cover.
/** A tag that becomes a plain element with a base class. */
function element(tag, className, options = {}) {
  return { tag, className, attributes: [], children: "any", ...options };
}

/**
 * Every official tag, in documentation order: layout, text & content,
 * form & input, collection & data, media, navigation & interaction.
 */
export const UI_TAGS = {
  // -- layout ---------------------------------------------------------------
  box: element("div", "tab-box", {
    summary: "A padded, bordered surface: the default container.",
  }),
  row: element("div", "tab-row", {
    summary: "Lays its children out in a horizontal line.",
  }),
  col: element("div", "tab-col", {
    summary: "Lays its children out in a vertical column.",
  }),
  stack: element("div", "tab-stack", {
    summary: "A vertical stack with a small gap between children.",
  }),
  card: element("section", "tab-card", {
    summary: "A raised panel with a heading area, for one piece of content.",
  }),
  wrap: element("div", "tab-wrap", {
    summary: "A centred page-width wrapper with horizontal padding.",
  }),
  grid: element("div", "tab-grid", {
    summary: "A responsive grid; `cols` sets the number of columns.",
    attributes: ["cols", "gap", "class", "style"],
  }),

  // -- text & content -------------------------------------------------------
  text: element("p", "tab-text", {
    summary: "A paragraph of body text.",
  }),
  head: element("h2", "tab-head", {
    summary: "A heading; `level` 1–6 picks the size (default 2).",
    attributes: ["level", "id", "class"],
  }),
  sub: element("p", "tab-sub", {
    summary: "Secondary text: a subtitle or supporting line.",
  }),
  label: element("label", "tab-label", {
    summary: "A form label; `for` points at a control id.",
    attributes: ["for", "class"],
  }),
  code: element("pre", "tab-code", {
    summary: "A block of monospaced code or preformatted output.",
  }),
  note: element("p", "tab-note", {
    summary: "A callout for hints, warnings and side notes.",
    attributes: ["tone", "class"],
  }),

  // -- form & input ---------------------------------------------------------
  btn: element("button", "tab-btn", {
    summary: "A button. `type=\"submit\"` inside a `<form>` submits it.",
    defaults: { type: "button" },
    attributes: ["type", "disabled", "on:", "class"],
  }),
  field: element("input", "tab-field", {
    summary: "A single-line text input; `type` selects the input type.",
    void: true,
    attributes: ["type", "value", "placeholder", "name", "disabled", "required", "readonly", "min", "max", "step", "on:", "class"],
    children: "none",
  }),
  picker: element("select", "tab-picker", {
    summary: "A dropdown; children are `<option>` elements.",
    attributes: ["value", "name", "disabled", "multiple", "on:", "class"],
  }),
  check: element("label", "tab-check", {
    summary: "A checkbox with its text. Children are the label text.",
    attributes: ["checked", "name", "value", "disabled", "on:", "class"],
  }),
  toggle: element("label", "tab-toggle", {
    summary: "A switch-style checkbox; same attributes as `<check>`.",
    attributes: ["checked", "name", "value", "disabled", "on:", "class"],
  }),
  range: element("input", "tab-range", {
    summary: "A slider; `min`, `max` and `step` bound the value.",
    void: true,
    defaults: { type: "range" },
    attributes: ["value", "min", "max", "step", "name", "disabled", "on:", "class"],
    children: "none",
  }),
  form: element("form", "tab-form", {
    summary: "A form container; `on:submit` receives the submit event.",
    attributes: ["on:", "class"],
  }),

  // -- collection & data ----------------------------------------------------
  list: element("ul", "tab-list", {
    summary: "An unordered list. Use `<item>` children, or `{for}` over rows.",
  }),
  item: element("li", "tab-item", {
    summary: "One entry in a `<list>`; `active` marks the current one.",
    attributes: ["active", "class"],
  }),
  table: element("table", "tab-table", {
    summary: "A data table; rows use `<tr>` and cells use `<cell>`.",
  }),
  cell: element("td", "tab-cell", {
    summary: "A table cell. `head` turns it into a `<th>`.",
    attributes: ["head", "span", "class"],
  }),

  // -- media ----------------------------------------------------------------
  pic: element("img", "tab-pic", {
    summary: "An image; `src` and `alt` behave as in HTML.",
    void: true,
    attributes: ["src", "alt", "width", "height", "class"],
    children: "none",
  }),
  icon: element("span", "tab-icon", {
    summary: "A small inline glyph or emoji; children are the icon content.",
    attributes: ["label", "class"],
  }),
  video: element("video", "tab-video", {
    summary: "A video player; `controls` is on unless set to `false`.",
    defaults: { controls: true },
    attributes: ["src", "controls", "autoplay", "loop", "muted", "poster", "class"],
  }),
  avatar: element("img", "tab-avatar", {
    summary: "A small round profile image; `name` becomes the alt text.",
    void: true,
    attributes: ["src", "name", "alt", "size", "class"],
    children: "none",
  }),

  // -- navigation & interaction --------------------------------------------
  link: element("a", "tab-link", {
    summary: "A link; `href` may be a URL, `#hash` or `#` route.",
    attributes: ["href", "target", "download", "on:", "class"],
  }),
  nav: element("nav", "tab-nav", {
    summary: "A navigation bar holding `<link>` and `<btn>` children.",
    attributes: ["class"],
  }),
  tab: element("button", "tab-tab", {
    summary: "A tab button; `active` marks the selected tab.",
    defaults: { type: "button", role: "tab" },
    attributes: ["active", "disabled", "on:", "class"],
  }),
  popup: element("div", "tab-popup", {
    summary: "A floating panel shown while `open` is true (default true).",
    attributes: ["open", "class"],
  }),
};

/** The tag names, in documentation order. */
export const UI_TAG_NAMES = Object.keys(UI_TAGS);

/** Tags that render an element with no children (`<field>`, `<pic>`, …). */
export const UI_VOID_TAGS = UI_TAG_NAMES.filter((name) => UI_TAGS[name].void);

export function isUITag(name) {
  return Object.prototype.hasOwnProperty.call(UI_TAGS, name);
}

function mergeClass(base, extra) {
  if (extra == null || extra === false || extra === "") return base;
  if (base === "") return String(extra);
  return `${base} ${extra}`;
}

function mergeStyle(base, extra) {
  if (extra == null) return base;
  if (typeof extra === "string") {
    const text = Object.entries(base)
      .map(([name, value]) => `${name}: ${value}`)
      .join("; ");
    return text ? `${text}; ${extra}` : extra;
  }
  return { ...base, ...extra };
}

/**
 * Turn one official tag into `{ tag, props, children }`, using `build` to make
 * child elements. A handful of tags are made of more than one element (a
 * checkbox is a label around an input and a span), which is why the mapping
 * lives here instead of in the compiler.
 */
export function resolveUITag(name, props = {}, children = [], build) {
  const spec = UI_TAGS[name];
  if (!spec) throw new Error(`Unknown Tab UI tag <${name}>`);
  const source = props ?? {};
  const rest = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "class" || key === "className" || key === "style") continue;
    rest[key] = value;
  }
  const base = mergeClass(spec.className, source.class ?? source.className);
  const withBase = (props) => (base ? { ...props, class: base } : props);
  const withStyle = (props) => (source.style === undefined ? props : { ...props, style: mergeStyle({}, source.style) });
  switch (name) {
    case "head": {
      const level = rest.level ?? 2;
      const attrs = { ...rest };
      delete attrs.level;
      const tag = Number.isInteger(level) && level >= 1 && level <= 6 ? `h${level}` : "h2";
      return build(tag, withStyle(withBase(attrs)), children);
    }
    case "grid": {
      const attrs = { ...spec.defaults, ...rest };
      const cols = attrs.cols;
      delete attrs.cols;
      delete attrs.gap;
      const extra = {};
      if (cols != null) extra["--tab-cols"] = cols;
      if (rest.gap != null) extra["--tab-gap"] = rest.gap;
      const style = mergeStyle(extra, source.style);
      const props = withBase(attrs);
      if (Object.keys(style).length) props.style = style;
      return build("div", props, children);
    }
    case "check":
    case "toggle": {
      const input = { type: "checkbox" };
      const wrapper = { ...spec.defaults };
      for (const [key, value] of Object.entries(rest)) {
        if (["checked", "disabled", "name", "value", "required", "on"].includes(key)) input[key] = value;
        else wrapper[key] = value;
      }
      const labelClass = name === "check" ? "tab-check-label" : "tab-toggle-label";
      return build(
        "label",
        withStyle(withBase(wrapper)),
        [build("input", input, []), build("span", { class: labelClass }, children)],
      );
    }
    case "cell": {
      const attrs = { ...rest };
      const head = attrs.head;
      delete attrs.head;
      return build(head ? "th" : "td", withStyle(withBase(attrs)), children);
    }
    case "item": {
      const attrs = { ...rest };
      const active = attrs.active;
      delete attrs.active;
      const props = withStyle(withBase(attrs));
      if (active) props["data-active"] = "true";
      return build("li", props, children);
    }
    case "tab": {
      const attrs = { ...spec.defaults };
      let active = false;
      for (const [key, value] of Object.entries(rest)) {
        if (key === "active") active = value;
        else attrs[key] = value;
      }
      const props = withStyle(withBase(attrs));
      props["aria-selected"] = active ? "true" : "false";
      if (active) props["data-active"] = "true";
      return build("button", props, children);
    }
    case "popup": {
      const attrs = { ...spec.defaults };
      let open = true;
      for (const [key, value] of Object.entries(rest)) {
        if (key === "open") open = value;
        else attrs[key] = value;
      }
      const props = withStyle(withBase(attrs));
      props.hidden = !open;
      props["aria-hidden"] = open ? "false" : "true";
      return build("div", props, children);
    }
    case "note": {
      const attrs = { ...spec.defaults };
      const tone = rest.tone;
      for (const [key, value] of Object.entries(rest)) if (key !== "tone") attrs[key] = value;
      const props = withStyle(withBase(attrs));
      if (tone && tone !== "info") props[`data-tone`] = tone;
      return build("p", props, children);
    }
    case "icon": {
      const attrs = { ...spec.defaults };
      let label = null;
      for (const [key, value] of Object.entries(rest)) {
        if (key === "label") label = value;
        else attrs[key] = value;
      }
      const props = withStyle(withBase(attrs));
      if (label) {
        props.role = "img";
        props["aria-label"] = label;
      } else {
        props["aria-hidden"] = "true";
      }
      return build("span", props, children);
    }
    case "avatar": {
      const attrs = { ...spec.defaults, ...rest };
      if (attrs.alt == null) attrs.alt = attrs.name ?? "";
      delete attrs.name;
      const props = withStyle(withBase(attrs));
      if (props.size != null) {
        props.style = mergeStyle({ "--tab-avatar-size": `${props.size}px` }, props.style);
        delete props.size;
      }
      return build("img", props, []);
    }
    case "video": {
      const attrs = { ...spec.defaults, ...rest };
      const props = withStyle(withBase(attrs));
      if (props.controls === undefined) props.controls = true;
      return build("video", props, children);
    }
    case "field":
    case "range":
      return build("input", withStyle(withBase({ ...spec.defaults, ...rest })), []);
    default:
      return build(spec.tag, withStyle(withBase({ ...spec.defaults, ...rest })), spec.void || spec.children === "none" ? [] : children);
  }
}

/** The stylesheet the UI tags expect. One copy, used by every render path. */
export function uiCSS() {
  return `/* Tab UI tags. Generated from runtime/ui.js; safe to override. */
.tab-box, .tab-card, .tab-wrap, .tab-stack, .tab-col, .tab-row, .tab-grid, .tab-popup {
  box-sizing: border-box;
}
.tab-box {
  padding: 1rem;
  border: 1px solid #d8dee9;
  border-radius: 8px;
  background: #fff;
}
.tab-row { display: flex; flex-direction: row; gap: 0.5rem; align-items: center; }
.tab-col { display: flex; flex-direction: column; gap: 0.5rem; }
.tab-stack { display: flex; flex-direction: column; gap: 0.75rem; }
.tab-wrap { max-width: 60rem; margin: 0 auto; padding: 1.5rem 1rem; }
.tab-card {
  padding: 1rem;
  border-radius: 10px;
  background: #fff;
  border: 1px solid #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
.tab-grid {
  display: grid;
  grid-template-columns: repeat(var(--tab-cols, 2), minmax(0, 1fr));
  gap: var(--tab-gap, 0.75rem);
}
.tab-text, .tab-sub, .tab-note { margin: 0; line-height: 1.55; }
.tab-sub { color: #4b5563; font-size: 0.95rem; }
.tab-note {
  padding: 0.6rem 0.8rem;
  border-left: 3px solid #2563eb;
  background: #eff6ff;
  border-radius: 0 6px 6px 0;
  font-size: 0.95rem;
}
.tab-note[data-tone="warn"] { border-left-color: #d97706; background: #fffbeb; }
.tab-note[data-tone="error"] { border-left-color: #dc2626; background: #fef2f2; }
.tab-head { margin: 0; line-height: 1.25; }
.tab-label { font-weight: 600; font-size: 0.9rem; }
.tab-code {
  margin: 0;
  padding: 0.75rem 0.9rem;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 8px;
  overflow-x: auto;
  font-size: 0.9rem;
}
.tab-btn {
  appearance: none;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #0f172a;
  padding: 0.45rem 0.9rem;
  border-radius: 6px;
  font: inherit;
  cursor: pointer;
}
.tab-btn:hover:not(:disabled) { background: #eef2f7; }
.tab-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.tab-field, .tab-picker {
  font: inherit;
  padding: 0.45rem 0.6rem;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #fff;
  color: inherit;
  min-width: 0;
}
.tab-field:focus, .tab-picker:focus, .tab-btn:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
.tab-range { width: 100%; accent-color: #2563eb; }
.tab-check, .tab-toggle { display: inline-flex; align-items: center; gap: 0.45rem; cursor: pointer; }
.tab-toggle { position: relative; }
.tab-toggle input { appearance: none; width: 2.1rem; height: 1.15rem; border-radius: 999px; background: #cbd5e1; margin: 0; cursor: pointer; transition: background 120ms ease; }
.tab-toggle input:checked { background: #2563eb; }
.tab-toggle input::after {
  content: "";
  display: block;
  width: 0.85rem;
  height: 0.85rem;
  margin: 0.15rem;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms ease;
}
.tab-toggle input:checked::after { transform: translateX(0.95rem); }
.tab-form { display: flex; flex-direction: column; gap: 0.75rem; }
.tab-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.tab-item { padding: 0.45rem 0.2rem; border-bottom: 1px solid #eef2f7; }
.tab-item[data-active="true"] { font-weight: 600; }
.tab-table { width: 100%; border-collapse: collapse; font-size: 0.95rem; }
.tab-table th, .tab-table .tab-cell { padding: 0.45rem 0.6rem; border-bottom: 1px solid #e2e8f0; text-align: left; }
.tab-table th { font-weight: 600; color: #334155; }
.tab-pic { max-width: 100%; height: auto; display: block; border-radius: 8px; }
.tab-icon { display: inline-flex; align-items: center; line-height: 1; }
.tab-video { max-width: 100%; border-radius: 8px; display: block; background: #000; }
.tab-avatar { width: var(--tab-avatar-size, 2rem); height: var(--tab-avatar-size, 2rem); border-radius: 50%; object-fit: cover; display: inline-block; }
.tab-link { color: #1d4ed8; text-decoration: none; }
.tab-link:hover { text-decoration: underline; }
.tab-nav { display: flex; gap: 1rem; align-items: center; padding: 0.5rem 0; }
.tab-tab {
  appearance: none;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: inherit;
  font: inherit;
  padding: 0.35rem 0.6rem;
  cursor: pointer;
}
.tab-tab[data-active="true"] { border-bottom-color: #2563eb; font-weight: 600; }
.tab-popup {
  position: absolute;
  z-index: 20;
  padding: 0.75rem;
  background: #fff;
  border: 1px solid #d8dee9;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
}
.tab-popup[hidden] { display: none; }
.tab-error {
  margin: 0.5rem 0;
  padding: 0.75rem 0.9rem;
  border: 1px solid #fca5a5;
  border-left-width: 4px;
  border-radius: 6px;
  background: #fef2f2;
  color: #7f1d1d;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.85rem;
  white-space: pre-wrap;
}
`;
}
