import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every 2c8 call in src/ must be an operation of the OpenAPI spec in
 * docs/dev/openapi-operations.txt (regenerate with scripts/openapi-operations.mjs),
 * or be listed below with the reason the backend accepts it anyway.
 */
const OUTSIDE_SPEC = new Map([
  [
    "DELETE /api/v1/repositories/{repositoryId}/mt-documents/{documentId}",
    "delete_mt_document: the spec lists only POST and PATCH; the backend answers 204",
  ],
]);

const root = path.resolve(import.meta.dirname, "..");

function normalise(p: string): string {
  return p.replace(/\{[^}]+\}/g, "{}");
}

function specOperations(): Set<string> {
  const text = fs.readFileSync(path.join(root, "docs/dev/openapi-operations.txt"), "utf8");
  return new Set(
    text
      .split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const [method, p] = line.split(" ");
        return `${method} ${normalise(p ?? "")}`;
      }),
  );
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test-support" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

/** "METHOD path" for every `path: "/api/v1/…"` literal, method from the same object. */
function usedOperations(): Array<{ operation: string; at: string }> {
  const used: Array<{ operation: string; at: string }> = [];
  for (const file of sourceFiles(path.join(root, "src"))) {
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(/path:\s*(["'`])(\/api\/v1[^"'`]*)\1/g)) {
      const start = text.lastIndexOf("{", match.index);
      const end = text.indexOf("}", match.index + match[0].length);
      const object = text.slice(start, end);
      const method = /method:\s*["']([A-Z]+)["']/.exec(object)?.[1] ?? "GET";
      const line = text.slice(0, match.index).split("\n").length;
      used.push({
        operation: `${method} ${match[2]}`,
        at: `${path.relative(root, file)}:${line}`,
      });
    }
  }
  return used;
}

describe("2c8 OpenAPI coverage", () => {
  const spec = specOperations();
  const used = usedOperations();

  it("finds the calls in src", () => {
    expect(spec.size).toBeGreaterThan(200);
    expect(used.length).toBeGreaterThan(100);
  });

  it("calls only operations in the spec, apart from the listed exceptions", () => {
    const outside = used.filter(
      (u) => !spec.has(normaliseOperation(u.operation)) && !OUTSIDE_SPEC.has(u.operation),
    );
    expect(outside).toEqual([]);
  });

  it("still needs every listed exception", () => {
    const usedSet = new Set(used.map((u) => u.operation));
    for (const operation of OUTSIDE_SPEC.keys()) {
      expect(usedSet.has(operation), operation).toBe(true);
      expect(spec.has(normaliseOperation(operation)), operation).toBe(false);
    }
  });
});

function normaliseOperation(operation: string): string {
  const [method, p] = operation.split(" ");
  return `${method} ${normalise(p ?? "")}`;
}
