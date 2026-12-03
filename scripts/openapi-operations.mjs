#!/usr/bin/env node
// Writes the operations of a 2c8 OpenAPI spec as "METHOD path" lines, the
// format of docs/dev/openapi-operations.txt (read by src/openapi-coverage.test.ts).
//
//   node scripts/openapi-operations.mjs https://developer.2c8.com/reference/openapi.json \
//     > docs/dev/openapi-operations.txt
//
// The argument may also be a local file. No API key is needed.
import { readFile } from "node:fs/promises";

const source = process.argv[2];
if (!source) {
  console.error("usage: openapi-operations.mjs <spec URL or file>");
  process.exit(2);
}

const text = /^https:\/\//.test(source)
  ? await (await fetch(source, { redirect: "error" })).text()
  : await readFile(source, "utf8");
const spec = JSON.parse(text);

const methods = ["get", "post", "put", "patch", "delete"];
const lines = [];
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const method of methods) {
    if (item[method]) {
      lines.push(`${method.toUpperCase()} ${path}`);
    }
  }
}
lines.sort((a, b) => {
  const [ma, pa] = a.split(" ");
  const [mb, pb] = b.split(" ");
  return pa === pb ? methods.indexOf(ma.toLowerCase()) - methods.indexOf(mb.toLowerCase()) : pa < pb ? -1 : 1;
});

process.stdout.write(
  `# 2c8 MT backend OpenAPI ${spec.openapi}, info.version ${spec.info?.version}: ${lines.length} operations\n` +
    `${lines.join("\n")}\n`,
);
