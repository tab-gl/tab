const mounts = new Set();

export function state(initial) {
  let value = initial;
  return {
    get() {
      return value;
    },
    set(next) {
      value = next;
      for (const render of mounts) render();
      return value;
    },
  };
}

class RawHTML {
  constructor(value) {
    this.value = value;
  }
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function html(parts, ...values) {
  return parts.reduce((result, part, index) => {
    if (index >= values.length) return result + part;
    const value = values[index];
    return result + part + (value instanceof RawHTML ? value.value : escapeHTML(value));
  }, "");
}

export function each(items, render = (item) => item) {
  if (!Array.isArray(items)) throw new TypeError("each() expects an array");
  return new RawHTML(items.map((item, index) => `<li>${escapeHTML(render(item, index))}</li>`).join(""));
}

export function mount(renderMarkup, events = [], selector = "#app") {
  const root = document.querySelector(selector);
  if (!root) throw new Error(`Tab could not find mount element: ${selector}`);
  const render = () => {
    const controls = root.querySelectorAll("input, textarea, select, button");
    const active = document.activeElement;
    const focusIndex = Array.from(controls).indexOf(active);
    const selection = focusIndex >= 0 && typeof active.selectionStart === "number"
      ? [active.selectionStart, active.selectionEnd]
      : null;
    root.innerHTML = renderMarkup();
    if (focusIndex >= 0) {
      const next = root.querySelectorAll("input, textarea, select, button")[focusIndex];
      if (next) {
        next.focus();
        if (selection && typeof next.setSelectionRange === "function") {
          next.setSelectionRange(...selection);
        }
      }
    }
    for (const { id, event, handler } of events) {
      for (const element of root.querySelectorAll(`[data-tab-event-${id}]`)) {
        element.addEventListener(event, (eventObject) => handler(eventObject));
      }
    }
  };
  mounts.add(render);
  render();
  return () => mounts.delete(render);
}
