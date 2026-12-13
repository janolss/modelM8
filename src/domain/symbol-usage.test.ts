import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../client/two-c8-client.js";
import { ProcessReader } from "./process-reader.js";

/** A repository of `others` non-process models followed by `processes` process models. */
function repository(others: number, processes: number, served = others + processes) {
  const models = Array.from({ length: others + processes }, (_, i) => ({
    uuid: `m${i}`,
    modelType: i < others ? "CONCEPT_MODEL" : "PROCESS_MODEL",
    titles: [{ lang: "sv", value: `Modell ${i}` }],
  }));
  const client = {
    request: async (request: { path: string; query?: Record<string, string> }) => {
      if (request.path.endsWith("/models")) {
        const start = Number(request.query?.startAt ?? 0);
        const size = Number(request.query?.maxResults ?? 100);
        return { total: models.length, data: models.slice(0, served).slice(start, start + size) };
      }
      if (request.path.endsWith("/canvas")) return { vertices: [], edges: [] };
      return { total: 0, data: [] };
    },
  } as unknown as TwoC8Client;
  return new ProcessReader(client);
}

const search = (reader: ProcessReader, maxModels?: number) =>
  reader.findSymbolUsage({ repositoryId: "r", symbolId: "s", maxModels });

describe("findSymbolUsage", () => {
  it("is complete when every process model was scanned, whatever else the repository holds", async () => {
    const result = await search(repository(12, 16));
    expect(result).toMatchObject({
      scannedModels: 16,
      processModels: 16,
      truncated: false,
      modelScanComplete: true,
    });
    expect(result).not.toHaveProperty("maxModels");
    expect(result.methodologyNotes).toContain("All 16 process models were scanned.");
  });

  it("finds process models that come after the first page of models", async () => {
    const result = await search(repository(150, 30));
    expect(result).toMatchObject({ scannedModels: 30, truncated: false, modelScanComplete: true });
  });

  it("says how much was left out when the budget is too small", async () => {
    const result = await search(repository(5, 130), 100);
    expect(result).toMatchObject({
      scannedModels: 100,
      processModels: 130,
      maxModels: 100,
      truncated: true,
      modelScanComplete: false,
    });
  });
});

describe("findSymbolUsage over every kind of model", () => {
  const everywhere = (reader: ProcessReader) =>
    reader.findSymbolUsage({ repositoryId: "r", symbolId: "s", allModelTypes: true });

  it("scans models that are not process models too", async () => {
    const result = await everywhere(repository(12, 16));
    expect(result).toMatchObject({ scannedModels: 28, modelScanComplete: true });
  });

  it("is not complete when the listing ends before the server's total", async () => {
    for (const result of [
      await everywhere(repository(100, 30, 100)),
      await search(repository(0, 130, 100)),
    ]) {
      expect(result).toMatchObject({ truncated: true, modelScanComplete: false });
    }
  });
});

describe("findModels", () => {
  it("counts only the models it lists", async () => {
    const result = await repository(120, 16).findModels({ repositoryId: "r" });
    expect(result.models).toHaveLength(16);
    expect(result.total).toBe(16);
  });
});
