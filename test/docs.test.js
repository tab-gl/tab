import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/parser.js";
import { format } from "../src/formatter.js";

const root = fileURLToPath(new URL("..", import.meta.url));

test("every tab snippet in the README compiles", async () => {
  const text = await readFile(path.join(root, "README.md"), "utf8");
  const blocks = [...text.matchAll(/```tab\n([\s\S]*?)```/g)].map((match) => match[1]);
  assert.ok(blocks.length >= 10, `expected the README to show code, found ${blocks.length} blocks`);
  for (const [index, block] of blocks.entries()) {
    assert.doesNotThrow(() => parse(block, `readme-block-${index}.tab`), `README block ${index} does not compile`);
  }
});

test("the examples are formatted", async () => {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".tab")) files.push(full);
    }
  };
  await walk(path.join(root, "examples"));
  assert.ok(files.length >= 10);
  for (const file of files) {
    const source = await readFile(file, "utf8");
    assert.equal(format(source, { filename: file }), source, `${path.relative(root, file)} is not formatted`);
  }
});
