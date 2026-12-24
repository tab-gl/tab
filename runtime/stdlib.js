// The Tab standard library. Everything here is available in every .tab file
// without an import, because the compiler rewrites these names to `$tab.*`.
//
// List helpers return new arrays instead of mutating in place. State values are
// reactive, so `items = push(items, "new")` is the idiom that always rerenders.

export function toArray(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "object" && typeof value[Symbol.iterator] === "function") return [...value];
  return [value];
}

/** Append to a list and return the new list. */
export function push(list, ...items) {
  return [...toArray(list), ...items];
}

/** Remove the last item and return the new list. */
export function pop(list) {
  const copy = toArray(list).slice();
  copy.pop();
  return copy;
}

export function filter(list, predicate) {
  return toArray(list).filter((item, index) => predicate(item, index));
}

export function map(list, transform) {
  return toArray(list).map((item, index) => transform(item, index));
}

export function join(list, separator = ", ") {
  return toArray(list).join(separator);
}

/**
 * Fetch JSON from a URL. Rejects with a readable error when the response is
 * not ok, so `fetchJSON(url).then(...).catch(...)` covers both cases.
 */
export async function fetchJSON(url, options = {}) {
  const request = { ...options, headers: { Accept: "application/json", ...(options.headers ?? {}) } };
  const response = await fetch(url, request);
  if (!response.ok) {
    throw new Error(`Request failed (${response.status} ${response.statusText || "error"}) for ${url}`);
  }
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Response from ${url} was not JSON`);
  }
}

/**
 * Persistent state. `state todos = store("todos", [])` loads from
 * localStorage on first run and saves on every change.
 */
export function store(key, initial) {
  const storage = () => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };
  return {
    __tabStore: true,
    key,
    read() {
      const backend = storage();
      if (!backend) return initial;
      const raw = backend.getItem(key);
      if (raw == null) return initial;
      try {
        return JSON.parse(raw);
      } catch {
        return initial;
      }
    },
    write(value) {
      const backend = storage();
      if (!backend) return;
      try {
        backend.setItem(key, JSON.stringify(value));
      } catch {
        // Quota or privacy mode: persistence is best effort.
      }
    },
  };
}

/** Hash navigation used by router-style apps. */
export function navigate(path) {
  const target = String(path).startsWith("#") ? String(path) : `#${path}`;
  if (globalThis.location) globalThis.location.hash = target;
  else if (typeof history !== "undefined") history.replaceState?.(null, "", target);
}

export function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
