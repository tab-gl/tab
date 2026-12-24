// Test helpers for `tab test`. Compiled test files call these through `$tab`
// (the compiler rewrites bare `test(…)` and `assert(…)` names), so a .tab test
// file needs no imports at all.

export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = "AssertionError";
  }
}

const results = [];
const pending = [];
let assertionCount = 0;

function currentFile() {
  return globalThis.__tabTestFile ?? "test.tab";
}

function describe(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "undefined";
  if (typeof value === "function") return "a function";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== "object") return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** Fail the current test unless `condition` is truthy. */
export function assert(condition, message = null) {
  assertionCount += 1;
  if (!condition) throw new AssertionError(message ?? "Expected a truthy value");
  return true;
}

/** Fail unless `actual` deep-equals `expected`. */
export function assertEqual(actual, expected, message = null) {
  assertionCount += 1;
  if (!deepEqual(actual, expected)) {
    throw new AssertionError(message ?? `Expected ${describe(expected)} but got ${describe(actual)}`);
  }
  return true;
}

/** Register and run a named test. */
export function test(name, fn) {
  const entry = { name, file: currentFile(), passed: true, error: null, assertions: 0 };
  results.push(entry);
  const before = assertionCount;
  try {
    const value = fn();
    if (value && typeof value.then === "function") {
      pending.push(
        value.then(
          () => {},
          (error) => {
            entry.passed = false;
            entry.error = error;
          },
        ),
      );
    }
  } catch (error) {
    entry.passed = false;
    entry.error = error;
  }
  entry.assertions = assertionCount - before;
  return entry;
}

export function results_() {
  return results;
}

/** Everything recorded so far, after async tests have settled. */
export async function collected() {
  while (pending.length) await Promise.all(pending.splice(0));
  return results.slice();
}

export function reset() {
  results.length = 0;
  pending.length = 0;
  assertionCount = 0;
}
