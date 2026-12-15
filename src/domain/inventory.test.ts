import { describe, expect, it, vi } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import type { DocumentsService } from "./documents.js";
import { InventoryService, readableValue, selectionFor, typesOf, wordStem } from "./inventory.js";

const REPO = "11111111-1111-4111-8111-111111111111";

const symbol = (uuid: string, objectType: string, title: string, documents: unknown[] = []) => ({
  uuid,
  objectType,
  titles: { sv: { title } },
  documents,
});

/** A backend that serves one row a page, so that paging is exercised. */
function service(
  options: { failDescriptions?: boolean; shortPages?: boolean; noTotal?: boolean } = {},
) {
  const symbols = [
    symbol("r1", "REQUIREMENT", "Spårbarhet", [{ id: "d1" }]),
    symbol("r2", "REQUIREMENT", "Loggning"),
    symbol("a1", "ACTIVITY", "Granska avvikelse"),
  ];
  const models = [
    { uuid: "m1", modelType: "PROCESS_MODEL", titles: { sv: { title: "Avvikelser" } } },
    { uuid: "m2", modelType: "ORGANISATION_MODEL", titles: { sv: { title: "Organisation" } } },
    { uuid: "m3", modelType: "SWIMLANE", titles: { sv: { title: "Banor" } } },
  ];
  const choice =
    "<option><key-column>33333333-3333-4333-8333-333333333333</key-column><value-column>Delvis</value-column></option>";
  const page = <T>(rows: T[], query: Record<string, string>) => {
    const start = Number(query.startAt);
    return {
      ...(options.noTotal ? {} : { total: rows.length }),
      data: options.shortPages && start ? [] : rows.slice(start, start + 1),
    };
  };
  const request = vi.fn(
    async (o: {
      path: string;
      pathParams: Record<string, string>;
      query?: Record<string, string>;
    }) => {
      const query = o.query ?? {};
      if (o.path.endsWith("/symbols")) return page(symbols, query);
      if (o.path.endsWith("/models")) return page(models, query);
      if (o.path.endsWith("/description-types")) {
        return page(
          [
            { uuid: "t1", titles: { sv: { title: "Standard" } } },
            { uuid: "t2", titles: { sv: { title: "Uppfylls?", refinement: choice } } },
          ],
          query,
        );
      }
      if (o.path.endsWith("/document-types")) {
        return page(
          ["Policy", "Mall", "Avtal"].map((title) => ({ titles: { sv: { title } } })),
          query,
        );
      }
      if (o.path.endsWith("/descriptions")) {
        if (options.failDescriptions) throw new Error("503");
        return page(
          o.pathParams.symbolId === "r1"
            ? [
                { descriptionType: "t1", content: { sv: { value: "<p>ISO 9001</p>" } } },
                {
                  descriptionType: "t2",
                  content: { sv: { value: "33333333-3333-4333-8333-333333333333" } },
                },
              ]
            : [],
          query,
        );
      }
      if (o.pathParams.modelId !== "m1") return {};
      return {
        vertices: [
          { uuid: "v1", symbol: "r1" },
          { uuid: "v2", symbol: "a1" },
        ],
        edges: [{ edgeType: "CONTROLS", fromVertex: "v1", toVertex: "v2" }],
      };
    },
  );
  const documents = {
    defaultLanguageId: async () => "sv",
    listDocumentKeys: async () => ({ keys: ["d1", "d2", "d3"] }),
    resolveDocuments: async () => ({
      documents: [
        { id: "d1", title: "Kvalitetspolicy", docType: "Policy", link: "https://x/1" },
        {
          id: "d2",
          title: "Mötesmall",
          docType: "Avtal, Mall",
          link: "https://x/2",
          metadata: [
            { id: "mt.group", data: "All users" },
            { id: "mt.docTypes", data: "Avtal, Mall" },
          ],
        },
      ],
    }),
  };
  return new InventoryService(
    { request } as unknown as TwoC8Client,
    documents as unknown as DocumentsService,
  );
}

describe("a list is complete or it fails", () => {
  it("lists every object with its fields and connections", async () => {
    const result = await service().list({ repositoryId: REPO, kind: "Krav" });
    expect(result.total).toBe(2);
    expect(result.items.map((i) => i.title)).toEqual(["Loggning", "Spårbarhet"]);
    expect(result.items[1]).toMatchObject({
      fields: { Standard: "ISO 9001", "Uppfylls?": "Delvis" },
      models: ["Avvikelser"],
      connections: [{ relation: "CONTROLS", direction: "to", title: "Granska avvikelse" }],
    });
    expect(result.fields).toContainEqual(
      expect.objectContaining({
        field: "Standard",
        rowsWithValue: 1,
        rowsWithout: 1,
        values: { "ISO 9001": 1 },
      }),
    );
    expect(result.objectTypesInRepository).toEqual({ REQUIREMENT: 2, ACTIVITY: 1 });
  });

  it("fails rather than returning what it could read", async () => {
    await expect(
      service({ failDescriptions: true }).list({ repositoryId: REPO, kind: "krav" }),
    ).rejects.toThrow("503");
    await expect(
      service({ shortPages: true }).list({ repositoryId: REPO, kind: "krav" }),
    ).rejects.toThrow("Incomplete listing");
  });

  it("names the kinds there are when the word is unknown", async () => {
    await expect(service().list({ repositoryId: REPO, kind: "enhörningar" })).rejects.toThrow(
      '"REQUIREMENT":2',
    );
  });

  it("keeps a document that cannot be resolved, and filters by type whatever its form", async () => {
    const all = await service().list({ repositoryId: REPO, kind: "dokument" });
    expect(all.total).toBe(3);
    expect(all.items).toContainEqual(expect.objectContaining({ id: "d3", unresolved: true }));
    expect(all.items).toContainEqual(
      expect.objectContaining({ id: "d1", linkedFrom: ["Spårbarhet"] }),
    );
    const policies = await service().list({
      repositoryId: REPO,
      kind: "dokument",
      documentType: "policys",
    });
    expect(policies.items.map((i) => i.id)).toEqual(["d1"]);
    const none = await service().list({
      repositoryId: REPO,
      kind: "dokument",
      documentType: "instruktioner",
    });
    expect(none).toMatchObject({
      verifiedTotal: 0,
      documentTypes: { Policy: 1, Avtal: 1, Mall: 1 },
    });
  });

  it("takes a blank document type as none", async () => {
    const all = await service().list({ repositoryId: REPO, kind: "dokument", documentType: " " });
    expect(all.total).toBe(3);
    expect(all).not.toHaveProperty("documentType");
  });

  it("finds a document by any of its types, also when the type is the kind asked for", async () => {
    const result = await service().list({ repositoryId: REPO, kind: "mallar" });
    expect(result).toMatchObject({ kind: "documents", status: "partial", verifiedTotal: 1 });
    expect(result.items[0]).toMatchObject({
      documentTypes: ["Avtal", "Mall"],
      fields: { group: "All users" },
    });
  });

  it("gives processes as process models and says what other models there are", async () => {
    const processes = await service().list({ repositoryId: REPO, kind: "processer" });
    // A swimlane model is a process model, as it is for find_models.
    expect(processes.items.map((i) => i.title)).toEqual(["Avvikelser", "Banor"]);
    expect(processes.modelTypesInRepository).toEqual({
      PROCESS_MODEL: 1,
      ORGANISATION_MODEL: 1,
      SWIMLANE: 1,
    });
    expect((await service().list({ repositoryId: REPO, kind: "modeller" })).total).toBe(3);
  });

  it("reads to an empty page when the server gives no total", async () => {
    const result = await service({ noTotal: true }).list({ repositoryId: REPO, kind: "krav" });
    expect(result.total).toBe(2);
  });

  it("does not call a type missing while a document could not be read", async () => {
    const none = await service().list({
      repositoryId: REPO,
      kind: "dokument",
      documentType: "instruktioner",
    });
    expect(none).toMatchObject({ verifiedTotal: 0, complete: false, unreadDocuments: 1 });
    expect(none).not.toHaveProperty("total");
    expect(none).toMatchObject({
      status: "partial",
      note: "Inga verifierade träffar. Ett dokument kunde inte läsas och kan tillhöra typen.",
    });
    expect(none.matchedType).toBeUndefined();
    const all = await service().list({ repositoryId: REPO, kind: "dokument" });
    expect(all).toMatchObject({ complete: true, documentTypes: { "(unknown type)": 1 } });
  });
});

describe("words and values", () => {
  it("understands the words people use", () => {
    expect(selectionFor("Roller")).toEqual({ of: "objects", objectType: "ROLE" });
    expect(selectionFor("role")).toEqual({ of: "objects", objectType: "ROLE" });
    expect(selectionFor("processer")).toEqual({ of: "models", processesOnly: true });
    expect(selectionFor("dokument")).toEqual({ of: "documents" });
    for (const forms of [
      ["policy", "Policys", "policies"],
      ["mall", "Mallar"],
      ["Instruktion", "instruktioner"],
      ["Checklista", "checklistor"],
    ]) {
      expect(new Set(forms.map(wordStem)).size).toBe(1);
    }
  });

  it("reads rich text, JSON and references", () => {
    const names = new Map([["22222222-2222-4222-8222-222222222222", "Kvalitet"]]);
    expect(readableValue("<p>A &amp; B</p><p>C</p>", names)).toBe("A & B\nC");
    expect(readableValue('["22222222-2222-4222-8222-222222222222"]', names)).toBe("Kvalitet");
    expect(readableValue("<p>&ouml;verenskommet&nbsp;f&ouml;r &Aring;sa</p>", names)).toBe(
      "överenskommet för Åsa",
    );
    const two = "22222222-2222-4222-8222-222222222222|22222222-2222-4222-8222-222222222222";
    expect(readableValue(two, names)).toBe("Kvalitet, Kvalitet");
  });

  it("splits the types of a document, keeping a name that has a comma", () => {
    expect(typesOf("Avtal, Mall", ["Avtal", "Mall"])).toEqual(["Avtal", "Mall"]);
    expect(typesOf("Larm, jour, Mall", ["Larm, jour", "Mall"])).toEqual(["Larm, jour", "Mall"]);
  });
});
