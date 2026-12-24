import test from "node:test";
import assert from "node:assert/strict";
import { createProject } from "./harness.js";
import { findTestFiles, runTestFiles, formatResults } from "../src/testrunner.js";

test("finds .tab test files and skips node_modules", async () => {
  const project = await createProject({
    "main.tab": `view { <p>app</p> }`,
    "math.test.tab": `test("one", do() { assert(true) })`,
    "lib/deep.test.tab": `test("two", do() { assert(true) })`,
    "node_modules/pkg/ignored.test.tab": `test("nope", do() { assert(false) })`,
  });
  try {
    const files = await findTestFiles([project.dir]);
    assert.deepEqual(files.map((file) => file.replace(`${project.dir}/`, "")), ["lib/deep.test.tab", "math.test.tab"]);
  } finally {
    await project.cleanup();
  }
});

test("runs passing and failing tests, counting assertions", async () => {
  const project = await createProject({
    "logic.tab": `export do double(n) { return n * 2 }`,
    "logic.test.tab": `import { double } from "./logic.tab"
test("doubles", do() {
  assertEqual(double(2), 4)
  assertEqual(double(0), 0)
})
test("fails on purpose", do() {
  assertEqual(double(2), 5, "two doubled should be four")
})`,
  });
  try {
    const run = await runTestFiles(await findTestFiles([project.dir]));
    assert.equal(run.passed, 1);
    assert.equal(run.failed, 1);
    const [passing, failing] = run.results;
    assert.equal(passing.name, "doubles");
    assert.equal(passing.assertions, 2);
    assert.equal(failing.passed, false);
    assert.match(failing.error.message, /two doubled should be four/);
  } finally {
    await project.cleanup();
  }
});

test("a bare failing assert in a test file fails the file", async () => {
  const project = await createProject({
    "bare.test.tab": `state total = 1 + 1
assert(total == 2)
assert(total == 3, "total should be three")`,
  });
  try {
    const run = await runTestFiles(await findTestFiles([project.dir]));
    assert.equal(run.failed, 1);
    assert.equal(run.results[0].name, "(file)");
    assert.match(run.results[0].error.message, /total should be three/);
  } finally {
    await project.cleanup();
  }
});

test("a compile error is reported per file without stopping the run", async () => {
  const project = await createProject({
    "broken.test.tab": `test("nope", do() { assert(1 +) })`,
    "good.test.tab": `test("fine", do() { assert(true) })`,
  });
  try {
    const run = await runTestFiles(await findTestFiles([project.dir]));
    assert.equal(run.failed, 1);
    assert.equal(run.passed, 1);
    const broken = run.results.find((result) => result.name === "(compile)");
    assert.ok(broken);
    assert.equal(broken.passed, false);
    assert.match(formatResults(run, { color: false }), /not ok/);
  } finally {
    await project.cleanup();
  }
});

test("test files can import helpers from other .tab files", async () => {
  const project = await createProject({
    "lib/format.tab": `export do title(text) {
  return text.toUpperCase()
}`,
    "format.test.tab": `import { title } from "./lib/format.tab"
test("upper cases", do() {
  assertEqual(title("tab"), "TAB")
})`,
  });
  try {
    const run = await runTestFiles(await findTestFiles([project.dir]));
    assert.equal(run.passed, 1);
    assert.equal(run.failed, 0);
  } finally {
    await project.cleanup();
  }
});

test("formatResults prints a summary with counts", async () => {
  const run = {
    passed: 2,
    failed: 0,
    results: [
      { file: "/tmp/a.test.tab", name: "one", passed: true, assertions: 1 },
      { file: "/tmp/a.test.tab", name: "two", passed: true, assertions: 2 },
    ],
  };
  const text = formatResults(run, { color: false });
  assert.match(text, /ok 1 - .*one/);
  assert.match(text, /2 passed, 0 failed/);
});
