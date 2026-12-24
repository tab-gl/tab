import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { compile } from "./codegen.js";

const runtimeFile = fileURLToPath(new URL("../runtime/runtime.js", import.meta.url));

export async function compileFile(input, output = input.replace(/\.tab$/, ".js"), visited = new Set()) {
  const sourcePath = path.resolve(input);
  const outputPath = path.resolve(output);
  if (visited.has(sourcePath)) return [];
  visited.add(sourcePath);
  const source = await readFile(sourcePath, "utf8");
  const relativeRuntime = path.relative(path.dirname(outputPath), runtimeFile).split(path.sep).join("/");
  const runtimePath = relativeRuntime.startsWith(".") ? relativeRuntime : `./${relativeRuntime}`;
  const result = compile(source, { filename: sourcePath, runtimePath });
  await writeFile(outputPath, result.code, "utf8");
  const outputs = [outputPath];
  for (const dependency of result.imports) {
    if (!dependency.endsWith(".tab")) continue;
    const dependencyPath = path.resolve(path.dirname(sourcePath), dependency);
    outputs.push(...await compileFile(dependencyPath, dependencyPath.replace(/\.tab$/, ".js"), visited));
  }
  return outputs;
}

export function moduleURL(filename) {
  return pathToFileURL(path.resolve(filename)).href;
}
