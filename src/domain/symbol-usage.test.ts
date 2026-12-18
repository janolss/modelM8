import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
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
  it("scans models of every type", async () => {
    const result = await search(repository(12, 16));
    expect(result).toMatchObject({
      scannedModels: 28,
      modelsInRepository: 28,
      truncated: false,
      modelScanComplete: true,
    });
    expect(result).not.toHaveProperty("maxModels");
    expect(result).not.toHaveProperty("stoppedBy");
    expect(result.methodologyNotes).toContain("All 28 models were scanned.");
  });

  it("finds models that come after the first page of models", async () => {
    const result = await search(repository(150, 30));
    expect(result).toMatchObject({ scannedModels: 180, truncated: false, modelScanComplete: true });
  });

  it("says how much was left out when the budget is too small", async () => {
    const result = await search(repository(5, 130), 100);
    expect(result).toMatchObject({
      scannedModels: 100,
      modelsInRepository: 135,
      maxModels: 100,
      stoppedBy: "budget",
      truncated: true,
      modelScanComplete: false,
    });
  });

  it("scans processes before other kinds, so that the budget cannot lose them", async () => {
    const reader = repository(400, 150);
    const read: string[] = [];
    const client = (reader as unknown as { client: TwoC8Client }).client;
    const request = client.request.bind(client);
    client.request = (async (options: { path: string; pathParams?: { modelId?: string } }) => {
      if (options.path.endsWith("/canvas")) read.push(options.pathParams?.modelId ?? "");
      return request(options as never);
    }) as TwoC8Client["request"];
    await search(reader);
    expect(read).toHaveLength(300);
    expect(read.filter((id) => Number(id.slice(1)) >= 400)).toHaveLength(150);

    read.length = 0;
    const handoff = await reader.findSymbolUsage({
      repositoryId: "r",
      symbolId: "s",
      processOnly: true,
    });
    expect(read).toHaveLength(150);
    expect(handoff).toMatchObject({ scannedModels: 150, truncated: false });
  });

  it("cuts a process-only listing after the other kinds are gone", async () => {
    const found = await repository(40, 5).findModels({
      repositoryId: "r",
      maxResults: "3",
      processOnly: true,
    });
    expect(found.models.map((m) => m.uuid)).toEqual(["m40", "m41", "m42"]);
  });

  it("is not complete when the listing ends before the server's total", async () => {
    const result = await search(repository(100, 30, 100));
    expect(result).toMatchObject({
      truncated: true,
      modelScanComplete: false,
      stoppedBy: "unreadModels",
    });
  });
});

describe("findSymbolUsage with a list query", () => {
  /** Models m0..m(n-1); the list query places symbol s in the given models. */
  function listed(
    n: number,
    placed: string[],
    options: { served?: number; fails?: boolean; noContexts?: boolean; home?: string } = {},
  ) {
    const models = Array.from({ length: n }, (_, i) => ({
      uuid: `m${i}`,
      modelType: i % 2 ? "PROCESS_MODEL" : "ORGANISATION_MODEL",
      titles: { sv: { title: `Modell ${i}` } },
    }));
    const read: string[] = [];
    const bodies: unknown[] = [];
    const client = {
      request: async (request: {
        path: string;
        body?: unknown;
        query?: Record<string, string>;
        pathParams?: { modelId?: string };
      }) => {
        if (request.path.endsWith("/lists/execute")) {
          bodies.push(request.body);
          if (options.fails) throw new Error("400");
          const context = (id: string) => ({
            type: "MODEL",
            uuid: id,
            title: `Listad ${id}`,
            icon: "icon:model/PROCESS_MODEL",
          });
          return {
            rows: [
              { uuid: "s", contexts: options.noContexts ? [] : placed.map(context) },
              { uuid: "other", contexts: options.noContexts ? [] : [context("m0")] },
            ],
          };
        }
        if (request.path.endsWith("/models")) {
          const start = Number(request.query?.startAt ?? 0);
          const size = Number(request.query?.maxResults ?? 100);
          const served = models.slice(0, options.served ?? n);
          return { total: n, data: served.slice(start, start + size) };
        }
        if (request.path.endsWith("/canvas")) {
          const id = request.pathParams?.modelId ?? "";
          read.push(id);
          return {
            vertices: placed.includes(id)
              ? [{ uuid: `v-${id}`, symbol: "s", owningDataObject: options.home === id }]
              : [],
            edges: [],
          };
        }
        return { total: 0, data: [] };
      },
    } as unknown as TwoC8Client;
    return { reader: new ProcessReader(client), read, bodies };
  }

  it("reads only the models the list query names", async () => {
    const { reader, read, bodies } = listed(50, ["m3", "m8"]);
    const result = await search(reader);
    expect(read.sort()).toEqual(["m3", "m8"]);
    expect(bodies[0]).toMatchObject({
      overrideResultContext: ["MODEL"],
      approvedVersions: false,
      columns: ["title"],
    });
    expect(result).toMatchObject({
      foundBy: "listQuery",
      usageCount: 2,
      scannedModels: 2,
      truncated: false,
      modelScanComplete: true,
    });
  });

  it("names the home model from owningDataObject", async () => {
    const { reader } = listed(10, ["m1", "m2"], { home: "m2" });
    const result = await search(reader);
    expect(result.homeModel).toEqual({ modelId: "m2", modelTitle: "Modell 2" });
    const usages = result.usages as Array<{ modelId: string; isHomeModel: boolean }>;
    expect(usages.find((u) => u.modelId === "m1")?.isHomeModel).toBe(false);
    expect(usages.find((u) => u.modelId === "m2")?.isHomeModel).toBe(true);
  });

  it("is complete even when the listing of models ends early", async () => {
    const { reader } = listed(30, ["m25"], { served: 10 });
    const result = await search(reader);
    expect(result).toMatchObject({ truncated: false, modelScanComplete: true, usageCount: 1 });
    expect(result.usages).toEqual([
      expect.objectContaining({
        modelId: "m25",
        modelTitle: "Listad m25",
        modelType: "PROCESS_MODEL",
      }),
    ]);
  });

  it("finds no usage without reading any model when the symbol is in none", async () => {
    const { reader, read } = listed(20, []);
    const result = await search(reader);
    expect(read).toEqual([]);
    expect(result).toMatchObject({ foundBy: "listQuery", usageCount: 0, modelScanComplete: true });
  });

  it("reads every model when the server refuses the list query", async () => {
    const { reader, read } = listed(12, ["m3"], { fails: true });
    const result = await search(reader);
    expect(read).toHaveLength(12);
    expect(result).toMatchObject({ foundBy: "modelScan", usageCount: 1, modelScanComplete: true });
  });

  it("reads every model when the server ignores overrideResultContext", async () => {
    const { reader, read } = listed(12, ["m3"], { noContexts: true });
    const result = await search(reader);
    expect(read).toHaveLength(12);
    expect(result).toMatchObject({ foundBy: "modelScan", usageCount: 1 });
  });
});

describe("findModels", () => {
  it("lists models of every type unless one type is asked for", async () => {
    const reader = repository(3, 2);
    const all = await reader.findModels({ repositoryId: "r" });
    expect(all).toMatchObject({ total: 5, complete: true });
    const processes = await reader.findModels({ repositoryId: "r", modelType: "PROCESS_MODEL" });
    expect(processes.models.map((m) => m.uuid)).toEqual(["m3", "m4"]);
    expect(processes.total).toBe(2);
  });
});

describe("describeRole", () => {
  it("does not call other kinds of model processes", async () => {
    const usage = {
      symbol: { title: "Ekonom", objectType: "ROLE" },
      usages: [
        { modelId: "p", modelTitle: "Fakturera", modelType: "PROCESS_MODEL" },
        { modelId: "o", modelTitle: "Organisation", modelType: "ORGANISATION_MODEL" },
      ],
    };
    const result = await repository(0, 0).describeRole({ repositoryId: "r", usage });
    expect(result.processes).toEqual([expect.objectContaining({ modelTitle: "Fakturera" })]);
    expect(result.otherModels).toEqual([expect.objectContaining({ modelTitle: "Organisation" })]);
    expect(result.summaryText).toContain("Förekommer i 1 processmodell(er).");
    expect(result.summaryText).toContain("Förekommer även i andra modeller: Organisation.");
  });
});
