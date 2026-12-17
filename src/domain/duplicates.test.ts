import { expect, it, vi } from "vitest";
import { DuplicateService, groupByName, normalizeName } from "./duplicates.js";

const sv = "sv";
const en = "en";
const t = (a: string, b: string) => ({ [sv]: { title: a }, [en]: { title: b } });

it("ignores case, spacing and a trailing full stop in a name", () => {
  expect(normalizeName("  Order   Desk. ")).toBe(normalizeName("order desk"));
  expect(normalizeName("Kund")).not.toBe(normalizeName("Kunder"));
});

it("joins pairs that share a name in different languages into one group", () => {
  const groups = groupByName([
    { id: "a", titles: { sv: "Kund", en: "Customer" } },
    { id: "b", titles: { sv: "Kund", en: "Client" } },
    { id: "c", titles: { sv: "Köpare", en: "Client" } },
    { id: "d", titles: { sv: "Säljare", en: "Seller" } },
  ]);
  expect(groups).toHaveLength(1);
  expect([...groups[0].ids].sort()).toEqual(["a", "b", "c"]);
});

function fake(opts: { vertexBreakdowns?: boolean } = {}) {
  const symbols = [
    { uuid: "r1", objectType: "role", titles: t("Kund", "Customer"), documents: [{ id: "d1" }] },
    { uuid: "r2", objectType: "role", titles: t("Kund", "Client"), documents: [] },
    { uuid: "r3", objectType: "role", titles: t("Säljare", "Seller"), documents: [] },
    { uuid: "a1", objectType: "application", titles: t("Kund", "Customer"), documents: [] },
  ];
  const canvases: Record<string, unknown> = {
    m1: {
      vertices: [
        { uuid: "v1", symbol: "r1" },
        { uuid: "v2", symbol: "r2", breakdowns: opts.vertexBreakdowns ? [{}] : [] },
      ],
    },
    m2: { vertices: [{ uuid: "v3", symbol: { uuid: "r2" } }] },
  };
  const request = vi.fn(async (a: { path: string; method?: string; body?: unknown }) => {
    if (a.path.endsWith("/symbols")) return { data: symbols, total: symbols.length };
    if (a.path.endsWith("/canvas")) return canvases.m1;
    return {};
  });
  const client = { request } as never;
  const quality = {
    listAllModels: async () => [
      { uuid: "m1", title: "One" },
      { uuid: "m2", title: "Two" },
    ],
  };
  request.mockImplementation(async (a: { path: string; pathParams?: Record<string, string> }) => {
    if (a.path.endsWith("/symbols")) return { data: symbols, total: symbols.length };
    if (a.path.endsWith("/canvas")) return canvases[a.pathParams?.modelId as string];
    return {};
  });
  const documents = {
    listLanguageIds: async () => [sv, en],
    listDocumentKeys: async () => ({ keys: ["d1", "d2"] }),
    resolveDocuments: async ({ languageId }: { languageId: string }) => ({
      documents: [
        { id: "d1", title: "Policy", link: `https://x/${languageId}/1` },
        { id: "d2", title: "policy", link: `https://x/${languageId}/2` },
      ],
    }),
    linkDocumentsToSymbol: vi.fn(async () => ({})),
    unlinkDocumentsFromSymbol: vi.fn(async () => ({})),
    deleteMtDocuments: vi.fn(async () => ({ data: { deleted: ["d2"] } })),
  };
  const service = new DuplicateService(client, quality as never, documents as never);
  return { service, documents, request };
}

it("reports objects and document links with the same name, with where they are placed", async () => {
  const { service } = fake();
  const result = await service.findDuplicateObjects({ repositoryId: "repo" });
  expect(result.ok).toBe(false);
  expect(result.objectGroups).toHaveLength(1);
  const group = result.objectGroups[0] as {
    members: Array<{ symbolId: string; placements: number }>;
    suggestedKeepSymbolId: string;
  };
  expect(group.members.map((m) => m.symbolId).sort()).toEqual(["r1", "r2"]);
  expect(group.suggestedKeepSymbolId).toBe("r2");
  expect(result.documentGroups).toHaveLength(1);
  expect(result.documentGroups[0]).toMatchObject({ linksDiffer: true });
});

it("replaces every vertex of the duplicates and moves their documents to the kept object", async () => {
  const { service, documents } = fake();
  const writer = {
    retargetVertexSymbol: vi.fn(async () => ({ data: { newVertexId: "nv" } })),
    deleteSymbols: vi.fn(async () => ({ data: { deleted: ["r1"] } })),
  };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r2",
      duplicateSymbolIds: ["r1"],
      languageId: sv,
      deleteDuplicates: true,
    },
    writer as never,
  );
  expect(writer.retargetVertexSymbol).toHaveBeenCalledWith(
    expect.objectContaining({ modelId: "m1", vertexId: "v1", newSymbolId: "r2" }),
  );
  expect(result.data).toMatchObject({
    ok: true,
    verticesReplaced: 1,
    documentsAttachedToKept: ["d1"],
  });
  expect(documents.linkDocumentsToSymbol).toHaveBeenCalledWith(
    expect.objectContaining({ symbolId: "r2", documentIds: ["d1"] }),
  );
  expect(writer.deleteSymbols).toHaveBeenCalled();
});

it("refuses a merge of different types and a vertex whose breakdowns would be lost", async () => {
  const { service } = fake();
  const writer = { retargetVertexSymbol: vi.fn(), deleteSymbols: vi.fn() };
  await expect(
    service.mergeDuplicateObjects(
      { repositoryId: "repo", keepSymbolId: "a1", duplicateSymbolIds: ["r1"], languageId: sv },
      writer as never,
    ),
  ).rejects.toThrow(/Only objects of one type/);
  const withBreakdowns = fake({ vertexBreakdowns: true }).service;
  await expect(
    withBreakdowns.mergeDuplicateObjects(
      { repositoryId: "repo", keepSymbolId: "r1", duplicateSymbolIds: ["r2"], languageId: sv },
      writer as never,
    ),
  ).rejects.toThrow(/breakdowns/);
  expect(writer.retargetVertexSymbol).not.toHaveBeenCalled();
});

it("does not delete the duplicates when a vertex could not be replaced", async () => {
  const { service } = fake();
  const writer = {
    retargetVertexSymbol: vi.fn(async () => {
      throw new Error("locked");
    }),
    deleteSymbols: vi.fn(),
  };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r1",
      duplicateSymbolIds: ["r2"],
      languageId: sv,
      deleteDuplicates: true,
    },
    writer as never,
  );
  expect(result.data.ok).toBe(false);
  expect(result.data.failed).toHaveLength(2);
  expect(writer.deleteSymbols).not.toHaveBeenCalled();
});

it("swaps a duplicate document for the kept one on the symbols that have it", async () => {
  const { service, documents } = fake();
  const result = await service.mergeDuplicateDocuments(
    { repositoryId: "repo", keepDocumentId: "d2", duplicateDocumentIds: ["d1"] },
    {} as never,
  );
  expect(result.data).toMatchObject({ ok: true, symbolsUpdated: 1 });
  expect(documents.linkDocumentsToSymbol).toHaveBeenCalledWith(
    expect.objectContaining({ symbolId: "r1", documentIds: ["d2"] }),
  );
  expect(documents.unlinkDocumentsFromSymbol).toHaveBeenCalledWith(
    expect.objectContaining({ symbolId: "r1", documentIds: ["d1"] }),
  );
});

it("reports replaced vertices when attaching documents fails afterwards", async () => {
  const { service, documents } = fake();
  documents.linkDocumentsToSymbol.mockRejectedValueOnce(new Error("2c8 503"));
  const writer = {
    retargetVertexSymbol: vi.fn(async () => ({ data: { newVertexId: "nv" } })),
    deleteSymbols: vi.fn(),
  };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r2",
      duplicateSymbolIds: ["r1"],
      languageId: sv,
      deleteDuplicates: true,
    },
    writer as never,
  );
  expect(result.data).toMatchObject({
    ok: false,
    verticesReplaced: 1,
    replaced: [{ modelId: "m1", oldVertexId: "v1", newVertexId: "nv" }],
    documentsAttachedToKept: [],
    failed: [{ step: "attach-documents", documentIds: ["d1"] }],
  });
  expect(writer.deleteSymbols).not.toHaveBeenCalled();
});

it("reports the replacements when deleting the duplicates fails", async () => {
  const { service } = fake();
  const writer = {
    retargetVertexSymbol: vi.fn(async () => ({ data: { newVertexId: "nv" } })),
    deleteSymbols: vi.fn(async () => {
      throw new Error("2c8 500");
    }),
  };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r2",
      duplicateSymbolIds: ["r1"],
      languageId: sv,
      deleteDuplicates: true,
    },
    writer as never,
  );
  expect(result.data).toMatchObject({
    ok: false,
    verticesReplaced: 1,
    failed: [{ step: "delete-duplicates" }],
  });
});

it("changes nothing on a dry run and lists what would change", async () => {
  const { service, documents } = fake();
  const writer = { retargetVertexSymbol: vi.fn(), deleteSymbols: vi.fn() };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r1",
      duplicateSymbolIds: ["r2"],
      languageId: sv,
      dryRun: true,
    },
    writer as never,
  );
  expect(result.data).toMatchObject({
    dryRun: true,
    verticesToReplace: expect.arrayContaining([
      expect.objectContaining({ oldSymbolId: "r2", modelId: "m1", vertexId: "v2" }),
      expect.objectContaining({ oldSymbolId: "r2", modelId: "m2", vertexId: "v3" }),
    ]),
  });
  expect(writer.retargetVertexSymbol).not.toHaveBeenCalled();
  expect(documents.linkDocumentsToSymbol).not.toHaveBeenCalled();

  const docs = await service.mergeDuplicateDocuments(
    { repositoryId: "repo", keepDocumentId: "d2", duplicateDocumentIds: ["d1"], dryRun: true },
    {} as never,
  );
  expect(docs.data).toMatchObject({
    dryRun: true,
    symbolsToUpdate: [{ symbolId: "r1", replacedDocumentIds: ["d1"] }],
  });
  expect(documents.linkDocumentsToSymbol).not.toHaveBeenCalled();
  expect(documents.unlinkDocumentsFromSymbol).not.toHaveBeenCalled();
});

it("skips a vertex that changed since the scan and asks for the scanned symbol", async () => {
  const { service } = fake();
  const { VertexChangedError } = await import("./writer/process-writer.js");
  const writer = {
    retargetVertexSymbol: vi
      .fn()
      .mockRejectedValueOnce(
        new VertexChangedError("gone", "The vertex is no longer on the canvas."),
      )
      .mockResolvedValue({ data: { newVertexId: "nv" } }),
    deleteSymbols: vi.fn(async () => ({ data: { deleted: ["r2"] } })),
  };
  const result = await service.mergeDuplicateObjects(
    {
      repositoryId: "repo",
      keepSymbolId: "r1",
      duplicateSymbolIds: ["r2"],
      languageId: sv,
      deleteDuplicates: true,
    },
    writer as never,
  );
  expect(writer.retargetVertexSymbol).toHaveBeenCalledWith(
    expect.objectContaining({ expectSymbolId: "r2" }),
  );
  expect(result.data).toMatchObject({
    ok: true,
    verticesReplaced: 1,
    skipped: [{ oldSymbolId: "r2" }],
  });
  expect(writer.deleteSymbols).toHaveBeenCalled();
});
