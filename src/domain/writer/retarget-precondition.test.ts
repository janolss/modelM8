import { expect, it, vi } from "vitest";
import { loadMethodologyPack } from "../../methodology/loader.js";
import { ProcessWriter, VertexChangedError } from "./process-writer.js";

function writerWith(vertex: Record<string, unknown> | undefined) {
  const request = vi.fn(async (options: { method?: string; path: string }) => {
    if (options.path.endsWith("/canvas") && (options.method ?? "GET") === "GET") {
      return { vertices: vertex ? [vertex] : [], edges: [] };
    }
    throw new Error(`unexpected ${options.method ?? "GET"} ${options.path}`);
  });
  const writer = new ProcessWriter({ request } as never, loadMethodologyPack());
  return { writer, request };
}

const args = {
  repositoryId: "11111111-1111-4111-8111-111111111111",
  modelId: "m",
  vertexId: "v",
  newSymbolId: "keep",
  languageId: "sv",
  expectSymbolId: "dup",
};

it.each([
  ["gone", undefined],
  ["other-symbol", { uuid: "v", symbol: "keep" }],
  ["breakdowns", { uuid: "v", symbol: "dup", breakdowns: [{}] }],
] as const)("refuses before any change when the vertex is %s", async (reason, vertex) => {
  const { writer, request } = writerWith(vertex);
  const error = await writer.retargetVertexSymbol(args).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(VertexChangedError);
  expect((error as VertexChangedError).reason).toBe(reason);
  expect(request.mock.calls.every(([o]) => (o.method ?? "GET") === "GET")).toBe(true);
});
