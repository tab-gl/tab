// Source map (v3) support: VLQ encoding plus a builder that lets a whole
// bundle keep pointing at the original `.tab` files.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeVLQ(value) {
  let vlq = value < 0 ? (-value * 2) + 1 : value * 2;
  let output = "";
  do {
    let digit = vlq % 32;
    vlq = Math.floor(vlq / 32);
    if (vlq > 0) digit += 32;
    output += BASE64[digit];
  } while (vlq > 0);
  return output;
}

export function decodeVLQ(text) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of text) {
    const digit = BASE64.indexOf(char);
    if (digit < 0) continue;
    const hasMore = digit & 32;
    value += (digit & 31) * 2 ** shift;
    if (hasMore) {
      shift += 5;
    } else {
      const negative = value & 1;
      value >>= 1;
      values.push(negative ? -value : value);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

/**
 * Build a v3 source map. Mappings are added with 1-based lines and 0-based
 * columns, which matches how the parser reports positions.
 */
export class SourceMapBuilder {
  constructor() {
    this.mappings = [];
    this.sources = [];
    this.contents = [];
  }

  sourceIndex(name, content) {
    let index = this.sources.indexOf(name);
    if (index >= 0) return index;
    this.sources.push(name);
    this.contents.push(content ?? null);
    return this.sources.length - 1;
  }

  add(entry) {
    this.mappings.push(entry);
  }

  addAll(entries) {
    for (const entry of entries) this.mappings.push(entry);
  }

  build({ file = null } = {}) {
    const byLine = new Map();
    for (const entry of this.mappings) {
      const line = entry.generatedLine - 1;
      if (!byLine.has(line)) byLine.set(line, []);
      byLine.get(line).push(entry);
    }
    const maxLine = this.mappings.reduce((max, entry) => Math.max(max, entry.generatedLine - 1), 0);
    const lines = [];
    let previousSource = 0;
    let previousSourceLine = 0;
    let previousSourceColumn = 0;
    for (let line = 0; line <= maxLine; line += 1) {
      const entries = (byLine.get(line) ?? []).slice().sort((a, b) => a.generatedColumn - b.generatedColumn);
      let previousColumn = 0;
      const segments = [];
      for (const entry of entries) {
        const sourceIndex = this.sourceIndex(entry.source, entry.sourceContent);
        const sourceLine = (entry.line ?? 1) - 1;
        const sourceColumn = (entry.column ?? 1) - 1;
        segments.push(
          encodeVLQ(entry.generatedColumn - previousColumn) +
          encodeVLQ(sourceIndex - previousSource) +
          encodeVLQ(sourceLine - previousSourceLine) +
          encodeVLQ(sourceColumn - previousSourceColumn),
        );
        previousColumn = entry.generatedColumn;
        previousSource = sourceIndex;
        previousSourceLine = sourceLine;
        previousSourceColumn = sourceColumn;
      }
      lines.push(segments.join(","));
    }
    const payload = {
      version: 3,
      file: file ?? undefined,
      sources: this.sources.slice(),
      sourcesContent: this.contents.slice(),
      names: [],
      mappings: lines.join(";"),
    };
    if (!payload.file) delete payload.file;
    return payload;
  }

  toJSON(options) {
    return JSON.stringify(this.build(options));
  }

  toDataURL(options) {
    return `data:application/json;charset=utf-8;base64,${Buffer.from(this.toJSON(options)).toString("base64")}`;
  }
}

