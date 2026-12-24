import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/codegen.js";
import { encodeVLQ, decodeVLQ, SourceMapBuilder } from "../src/sourcemap.js";

test("VLQ round-trips positive and negative numbers", () => {
  for (const value of [0, 1, -1, 15, 16, -16, 1000, -1000, 123456]) {
    assert.equal(decodeVLQ(encodeVLQ(value))[0], value);
  }
});

test("a source map is valid v3 JSON with content", () => {
  const builder = new SourceMapBuilder();
  builder.add({ generatedLine: 1, generatedColumn: 0, source: "a.tab", line: 1, column: 1, sourceContent: "state a = 1" });
  builder.add({ generatedLine: 2, generatedColumn: 2, source: "a.tab", line: 4, column: 3, sourceContent: "state a = 1" });
  const map = builder.build({ file: "a.js" });
  assert.equal(map.version, 3);
  assert.deepEqual(map.sources, ["a.tab"]);
  assert.deepEqual(map.sourcesContent, ["state a = 1"]);
  assert.equal(map.file, "a.js");
  assert.equal(map.mappings.split(";").length, 2);
});

test("decoding a compiled map lands on the original .tab lines", () => {
  const source = `state count = 0
do add() {
  count = count + 1
}
view {
  <p>{count}</p>
}`;
  const result = compile(source, { filename: "counter.tab" });
  const builder = new SourceMapBuilder();
  builder.addAll(result.mappings.map((mapping) => ({ ...mapping, sourceContent: source })));
  const map = builder.build({ file: "counter.js" });

  // Walk the encoded mappings and check that every generated line maps to a
  // line that exists in the original file, and that the view maps to line 5.
  const decoded = [];
  let sourceLine = 0;
  for (const [lineIndex, line] of map.mappings.split(";").entries()) {
    let previousColumn = 0;
    if (!line) continue;
    for (const segment of line.split(",")) {
      const values = decodeVLQ(segment);
      previousColumn += values[0];
      sourceLine += values[2];
      decoded.push({ generatedLine: lineIndex + 1, generatedColumn: previousColumn, sourceLine: sourceLine + 1 });
    }
  }
  assert.ok(decoded.length >= 4, "there are several mappings");
  for (const entry of decoded) {
    assert.ok(entry.sourceLine >= 1 && entry.sourceLine <= source.split("\n").length);
  }
  const viewMapping = decoded.find((entry) => entry.sourceLine === 5);
  assert.ok(viewMapping, "the view statement maps back to line 5");
  const generatedLine = result.code.split("\n")[viewMapping.generatedLine - 1];
  assert.match(generatedLine, /\$tab\.mount/);
});

test("inline data URL comments are decodable", () => {
  const builder = new SourceMapBuilder();
  builder.add({ generatedLine: 1, generatedColumn: 0, source: "x.tab", line: 2, column: 1 });
  const url = builder.toDataURL({ file: "x.js" });
  const payload = JSON.parse(Buffer.from(url.split(",")[1], "base64").toString("utf8"));
  assert.equal(payload.version, 3);
  assert.deepEqual(payload.sources, ["x.tab"]);
});

test("compile() returns one mapping per statement at least", () => {
  const result = compile(`state a = 1\nstate b = 2\nlet c = 3\nview { <p>{c}</p> }`, { filename: "m.tab" });
  assert.ok(result.mappings.length >= 4);
  assert.ok(result.mappings.every((mapping) => mapping.generatedLine >= 1 && mapping.line >= 1));
});
