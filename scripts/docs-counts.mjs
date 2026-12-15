import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseSync } from "rolldown/utils";
import { loadMethodologyPack } from "../src/methodology/loader.ts";
import { createServer } from "../src/server.ts";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
export const normalize = (operation) => operation.replace(/\{[^}]+\}/g, "{}");
export const spec = new Set(
  read("docs/dev/openapi-operations.txt")
    .split(/\r?\n/)
    .filter((s) => s && !s.startsWith("#"))
    .map(normalize),
);

// Resolve string constants in lexical order. Never silently turn an unknown method into GET.
export function scan(file, source) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(file + ": " + errors[0].message);
  const calls = [];
  function visit(node, bindings) {
    if (!node || typeof node !== "object") return;
    if (node.type === "BlockStatement") bindings = new Map(bindings);
    const resolve = (value) =>
      value?.type === "Identifier" ? bindings.get(value.name) : value?.value;
    if (node.type === "VariableDeclaration") {
      for (const d of node.declarations)
        if (d.id.type === "Identifier")
          bindings.set(d.id.name, node.kind === "const" ? resolve(d.init) : undefined);
    }
    if (node.type === "ObjectExpression") {
      const field = (name) => node.properties.find((p) => (p.key?.name ?? p.key?.value) === name);
      const route = resolve(field("path")?.value);
      if (typeof route === "string" && route.startsWith("/api/v1/")) {
        const prop = field("method");
        const method = prop ? resolve(prop.value) : "GET";
        const at = file + ":" + source.slice(0, node.start).split("\n").length;
        if (!method) throw new Error("Unresolved HTTP method at " + at);
        calls.push({ operation: method + " " + route, at });
      }
    }
    for (const child of Object.values(node)) if (typeof child === "object") visit(child, bindings);
  }
  visit(program, new Map());
  return calls;
}
export function usedOperations() {
  return fs
    .readdirSync(path.join(root, "src"), { recursive: true })
    .filter(
      (f) =>
        f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("test-support" + path.sep),
    )
    .flatMap((file) => scan(file, read("src/" + file)));
}

export async function measure(calls = usedOperations()) {
  const gates = [];
  let prompts, resources, methodology;
  for (const allowWrites of [false, true])
    for (const allowDeletes of [false, true])
      for (const allowRepositoryDelete of [false, true]) {
        const server = createServer({
          baseUrl: "https://invalid.example",
          apiKey: "test",
          allowWrites,
          allowDeletes,
          allowRepositoryDelete,
          denyRepositoryNames: [],
          denyRepositoryIds: [],
          requireLockBeforeWrite: true,
          autoLockOnCreate: true,
          unlockMode: "confirm_phrase",
          writeMode: "direct",
          writeModeSource: "default",
          knowledgeDir: path.join(root, "knowledge"),
        });
        const [a, b] = InMemoryTransport.createLinkedPair();
        const c = new Client({ name: "inventory", version: "1" });
        await server.connect(a);
        try {
          await c.connect(b);
          const { tools } = await c.listTools();
          gates.push({
            allowWrites,
            allowDeletes,
            allowRepositoryDelete,
            tools: tools.length,
            removals: tools
              .map((t) => t.name)
              .filter((n) => n.startsWith("delete_"))
              .sort(),
          });
          if (!prompts) {
            prompts = (await c.listPrompts()).prompts.length;
            const list = (await c.listResources()).resources;
            resources = list.length;
            methodology = list.filter((r) => r.uri.startsWith("methodology://")).length;
          }
        } finally {
          await c.close();
        }
      }
  const pack = loadMethodologyPack(path.join(root, "knowledge"));
  const unique = new Set(calls.map((c) => normalize(c.operation)));
  const matched = [...unique].filter((op) => spec.has(op));
  const methods = Object.fromEntries(
    ["GET", "POST", "PATCH", "DELETE", "PUT"].map((m) => [
      m,
      matched.filter((op) => op.startsWith(m + " ")).length,
    ]),
  );
  return {
    gates,
    prompts,
    resources,
    methodology,
    rules: Object.keys(pack.rules).length,
    objectTypes: pack.objectTypes.length,
    modelTypes: pack.modelTypes.length,
    registeredTools: gates.at(-1).tools,
    internalOperations: unique.size,
    staticMatches: matched.length,
    callSites: calls.length,
    methods,
  };
}

export function tables(counts) {
  const {
    gates,
    registeredTools,
    internalOperations,
    staticMatches,
    methods,
    resources,
    methodology,
    rules,
    objectTypes,
    modelTypes,
    prompts,
    callSites,
  } = counts;
  const flags = [
    "| TWO_C8_ALLOW_WRITES | TWO_C8_ALLOW_DELETES | TWO_C8_ALLOW_REPOSITORY_DELETE | Tools | Registered removals |",
    "|---|---|---|---:|---|",
  ];
  for (const g of gates) {
    const bits = [g.allowWrites, g.allowDeletes, g.allowRepositoryDelete].map((b) =>
      b ? "on" : "off",
    );
    flags.push(
      "| " +
        [...bits, g.tools, g.removals.map((n) => "`" + n + "`").join(", ") || "None"].join(" | ") +
        " |",
    );
  }
  const summary = [
    "| Metric | Historical baseline | Main (generated) |",
    "|---|---:|---:|",
    "| Registered MCP tools (all gates) | 135 | " + registeredTools + " |",
    "| Read-only tools | 77 | " + gates[0].tools + " |",
    "| MCP prompts | 5 | " + prompts + " |",
    "| Resources (methodology + diagnostic) | 29 (28 + 1) | " +
      resources +
      " (" +
      methodology +
      " + " +
      (resources - methodology) +
      ") |",
    "| Knowledge object types / model types / rules | 19 / 14 / 14 | " +
      [objectTypes, modelTypes, rules].join(" / ") +
      " |",
    "| Internal operations (unique method/path pairs) | — | " + internalOperations + " |",
    "| Static matches in OpenAPI | 101 (GET 50, POST 24, PATCH 13, DELETE 13, PUT 1) | " +
      staticMatches +
      " (" +
      Object.entries(methods)
        .map(([m, n]) => m + " " + n)
        .join(", ") +
      ") |",
    "| Static call sites | — | " + callSites + " |",
  ];
  return {
    "docs/getting-started.md": flags.join("\n"),
    "docs/dev/API-GAP-ANALYSIS.md": summary.join("\n"),
  };
}
export function generatedFiles(counts) {
  const outputs = { "docs/dev/counts.json": JSON.stringify(counts, null, 2) + "\n" };
  for (const [file, table] of Object.entries(tables(counts))) {
    const pattern = /<!-- counts:start -->[\s\S]*?<!-- counts:end -->/;
    const current = read(file);
    if (!pattern.test(current)) throw new Error("Missing counts markers in " + file);
    outputs[file] = current.replace(
      pattern,
      "<!-- counts:start -->\n" + table + "\n<!-- counts:end -->",
    );
  }
  return outputs;
}
if (import.meta.main) {
  const counts = await measure();
  if (process.argv.includes("--json")) console.log(JSON.stringify(counts, null, 2));
  else
    for (const [file, output] of Object.entries(generatedFiles(counts)))
      fs.writeFileSync(path.join(root, file), output);
}
