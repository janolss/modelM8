import { expect, it, vi } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { loadMethodologyPack } from "../methodology/loader.js";
import { jsonResult } from "../util/tool-result.js";
import { DocumentsService } from "./documents.js";
import { ProcessReader } from "./process-reader.js";
import { ProcessWriter } from "./process-writer.js";
import { QualityService } from "./quality.js";

const language = { repositoryId: "repo", languageId: "en" };
function services(request: (args: { path: string; method?: string }) => Promise<unknown>) {
  const client = { request } as unknown as TwoC8Client;
  const reader = new ProcessReader(client);
  return {
    reader,
    quality: new QualityService(client, reader, new DocumentsService(client)),
    duplicates: {} as never,
    writer: new ProcessWriter(client, loadMethodologyPack()),
  };
}

it("checks only the FLOW spine when threeBand has an independent core peer", async () => {
  const vertex = (uuid: string, objectType: string, x: number) => ({
    uuid,
    objectType,
    x,
    y: 180,
    width: 75,
    height: 50,
    symbol: uuid,
    labels: { sv: { title: uuid } },
  });
  const canvas = {
    vertices: [
      vertex("Input", "businessObject", 100),
      vertex("Order", "process", 240),
      vertex("Output", "businessObject", 380),
      vertex("Peer", "process", 520),
    ],
    edges: [
      { uuid: "in", edgeType: "flow", fromVertex: "Input", toVertex: "Order" },
      { uuid: "out", edgeType: "flow", fromVertex: "Order", toVertex: "Output" },
    ],
  };
  const { reader } = services(async ({ path }) =>
    path.endsWith("/canvas")
      ? canvas
      : path.endsWith("/{modelId}")
        ? { uuid: "map", modelType: "process", titles: { sv: { title: "Map" } } }
        : { data: [] },
  );
  const scope = vi.spyOn(reader, "getDetailProcessScope").mockResolvedValue({
    modelId: "detail",
    processTitle: "Order",
    inputs: [{ title: "Input", symbolId: "Input" }],
    outputs: [{ title: "Output", symbolId: "Output" }],
    secondaryOutputs: [],
    rule: "",
    methodologyNotes: [],
    nextSuggestedTools: [],
  });
  const options = {
    repositoryId: "repo",
    modelId: "map",
    detailModelIds: ["detail"],
    overviewKind: "flow" as const,
    layoutMode: "threeBand" as const,
  };
  expect(await reader.describeProcessMap(options)).toMatchObject({
    scopeChecked: true,
    scopeOk: true,
    scopeViolations: [],
  });
  expect(await reader.reviewProcessModel(options)).toMatchObject({ ok: true });
  expect(scope).toHaveBeenCalledWith({ repositoryId: "repo", modelId: "detail" });
  // A second connected process must still count, even if its output is missing.
  canvas.edges.push({ uuid: "peer-in", edgeType: "flow", fromVertex: "Output", toVertex: "Peer" });
  expect(await reader.describeProcessMap(options)).toMatchObject({ scopeOk: false });
});

it("honors Swedish proper names without hiding unconfirmed titles or other copies", async () => {
  const { quality } = services(async ({ path }) =>
    path.endsWith("/languages")
      ? { data: [{ uuid: "sv", defaultLanguage: true }] }
      : {
          total: 3,
          data: ["Örebro", "Åmål", "Malmö"].map((title, i) => ({
            uuid: String(i),
            titles: { sv: { title }, en: { title, translated: i !== 2 } },
          })),
        },
  );
  const { data } = await quality.listUntranslatedSymbols({
    ...language,
    unchangedTitles: ["örebro", "Malmö"],
  });
  expect(data.unchangedProperNames).toEqual([{ uuid: "0", title: "Örebro" }]);
  expect(data.byReason).toEqual({ "same-as-compare-with-swedish-chars": 1, "not-marked": 1 });
});

it("continues flag checks and confirmation when the optional language lookup fails", async () => {
  const request = vi.fn(async ({ path, method }: { path: string; method?: string }) => {
    if (path.endsWith("/languages")) throw new Error("offline");
    if (method === "PATCH") return {};
    if (path.endsWith("/symbols"))
      return {
        data: [{ uuid: "a", titles: { en: { title: "Order", translated: false } } }],
        total: 1,
      };
    return { data: [], total: 0 };
  });
  const { quality, writer } = services(request);
  expect((await quality.listUntranslatedSymbols(language)).data).toMatchObject({
    comparisonUnavailable: true,
    byReason: { "not-marked": 1 },
  });
  expect((await writer.confirmTranslations(language)).data).toMatchObject({
    comparisonUnavailable: true,
    confirmed: 1,
    identicalTitles: null,
  });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "PATCH" }));
  request.mockClear();
  await quality.listUntranslatedSymbols({ ...language, compareLanguageId: "sv" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("retains all exact and multilingual matches after exhausting the suggestion budget", async () => {
  const { quality } = services(async () => ({ data: [] }));
  vi.spyOn(quality, "listAllModels").mockResolvedValue([
    { uuid: "1", title: "Sale", titles: { en: { title: "Sale" }, sv: { title: "Sälj" } } },
    { uuid: "2", title: "SÄLJ" },
  ]);
  const expected = [
    ...Array.from({ length: 20 }, (_, i) => ({ title: `Missing ${i}` })),
    { title: "sälj" },
    { modelId: "1", title: "old" },
    { title: "other", code: "Sale" },
  ];
  const { data } = await quality.verifyProcessCoverage({ repositoryId: "repo", expected });
  expect(data.passCount).toBe(3);
  expect(data.rows[20].matches.map((m) => m.modelId)).toEqual(["1", "2"]);
  expect(data.rows.filter((r) => r.nearest?.length)).toHaveLength(10);
  expect(data.nearestOmitted).toBe(10);
});

it.each([900, 5000])("keeps coverage totals on the MCP wire for %i missing rows", async (count) => {
  const { quality } = services(async () => ({ data: [] }));
  vi.spyOn(quality, "listAllModels").mockResolvedValue(
    Array.from({ length: 10 }, (_, i) => ({
      uuid: crypto.randomUUID(),
      title: `Manage deliveries for enterprise area ${i}`,
      modelType: "PROCESS_MODEL",
    })),
  );
  const expected = Array.from({ length: count }, (_, i) => ({
    title: `Sales and distribution process ${i}`,
  }));
  const result = await quality.verifyProcessCoverage({ repositoryId: "repo", expected });
  const [block] = jsonResult(result).content;
  if (block.type !== "text") throw new Error("Expected text");
  const { data } = JSON.parse(block.text);
  expect(data).toMatchObject({ passCount: 0, total: count, allPass: false });
  expect(data.nearestOmitted).toBeGreaterThan(0);
  if (count === 900) expect(data.rows).toHaveLength(count);
  else expect(data.rows.length + data.rowsOmitted).toBe(count);
});
