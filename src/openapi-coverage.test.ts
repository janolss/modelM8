import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import counts from "../docs/dev/counts.json";
import {
  generatedFiles,
  measure,
  normalize,
  scan,
  spec,
  usedOperations,
} from "../scripts/docs-counts.mjs";
import { READ_ONLY_POST_PATHS } from "./api/read-only-posts.js";
import { WRITE_OPERATIONS } from "./api/write-operations.js";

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

describe("2c8 OpenAPI coverage", () => {
  const used = usedOperations();
  it("matches the registered gates, knowledge and API inventory", async () => {
    const actual = await measure(used);
    console.log(
      "Registered tools: %d, internal operations: %d, static OpenAPI matches: %d",
      actual.registeredTools,
      actual.internalOperations,
      actual.staticMatches,
    );
    for (const [file, output] of Object.entries(generatedFiles(actual))) {
      expect(
        readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n"),
        `${file} needs npm run docs:counts`,
      ).toBe(output.replaceAll("\r\n", "\n"));
    }
    expect(actual, "Run npm run docs:counts after reviewing changes").toEqual(counts);
  });
  it("resolves named methods, shorthand and nested request data", () => {
    const calls = scan(
      "example.ts",
      'const verb="POST"; send({path:"/api/v1/test",body:{method:"PUT"},method:verb}); {const method="PATCH";send({method,path:"/api/v1/test"})}',
    );
    expect(calls.map((c) => c.operation)).toEqual(["POST /api/v1/test", "PATCH /api/v1/test"]);
    expect(() => scan("example.ts", 'send({method,path:"/api/v1/test"})')).toThrow("Unresolved");
    for (const collection of ["layer-types", "plugin-data"])
      expect(
        used.some((c) => c.operation === `POST /api/v1/repositories/{repositoryId}/${collection}`),
      ).toBe(true);
  });
  it("finds the calls in src", () => {
    expect(spec.size).toBeGreaterThan(200);
    expect(used.length).toBeGreaterThan(100);
  });

  it("calls only operations in the spec, apart from the listed exceptions", () => {
    const outside = used.filter(
      (u) => !spec.has(normalize(u.operation)) && !OUTSIDE_SPEC.has(u.operation),
    );
    expect(outside).toEqual([]);
  });

  it("still needs every listed exception", () => {
    const usedSet = new Set(used.map((u) => u.operation));
    for (const operation of OUTSIDE_SPEC.keys()) {
      expect(usedSet.has(operation), operation).toBe(true);
      expect(spec.has(normalize(operation)), operation).toBe(false);
    }
  });

  it("has a write rule for every mutating call in src, and no rule without a call", () => {
    const mutating = new Set(
      used
        .map((u) => u.operation)
        .filter((operation) => {
          const [method, path] = operation.split(" ");
          return method !== "GET" && !(method === "POST" && READ_ONLY_POST_PATHS.has(path ?? ""));
        }),
    );
    expect([...mutating].filter((operation) => !WRITE_OPERATIONS.has(operation))).toEqual([]);
    expect([...WRITE_OPERATIONS.keys()].filter((operation) => !mutating.has(operation))).toEqual(
      [],
    );
    for (const operation of WRITE_OPERATIONS.keys()) {
      expect(spec.has(normalize(operation)) || OUTSIDE_SPEC.has(operation), operation).toBe(true);
    }
  });
});
