import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { collectModelTitles, modelMatchesExpected, QualityService } from "./quality.js";

/** Mirrors verify_handoffs title resolution (exact match only; no first-hit fallback). */
function resolveHandoffSymbolId(
  title: string,
  symbols: Array<{ uuid?: string; title?: string }>,
): { symbolId?: string; error?: string } {
  const needle = title.trim().toLowerCase();
  const exact = symbols.find((s) => (s.title ?? "").toLowerCase() === needle);
  if (exact?.uuid) return { symbolId: exact.uuid };
  return {
    error: `No exact businessObject title match for "${title}" (refusing first-search-hit fallback)`,
  };
}

describe("verify_handoffs exact title resolve", () => {
  it("uses exact title match only", () => {
    const r = resolveHandoffSymbolId("Order", [
      { uuid: "u1", title: "Order draft" },
      { uuid: "u2", title: "Order" },
    ]);
    expect(r.symbolId).toBe("u2");
    expect(r.error).toBeUndefined();
  });

  it("refuses symbols[0] when no exact match", () => {
    const r = resolveHandoffSymbolId("Order", [
      { uuid: "u1", title: "Order draft" },
      { uuid: "u2", title: "Customer order" },
    ]);
    expect(r.symbolId).toBeUndefined();
    expect(r.error).toMatch(/exact businessObject title match/i);
  });
});

describe("verify_process_coverage multi-lang matching", () => {
  const svId = "lang-sv";
  const enId = "lang-en";
  const model = {
    title: "Handle incident",
    titles: {
      [svId]: { title: "Hantera incident" },
      [enId]: { title: "Handle incident" },
    },
  };

  it("matches SV titleContains when default title is EN", () => {
    expect(modelMatchesExpected(model, { titleContains: "Hantera incident" })).toBe(true);
    expect(modelMatchesExpected(model, { title: "Hantera incident" })).toBe(true);
  });

  it("matches EN default / titleContains", () => {
    expect(modelMatchesExpected(model, { titleContains: "Handle" })).toBe(true);
    expect(modelMatchesExpected(model, { title: "Handle incident" })).toBe(true);
  });

  it("languageId pins to that language only", () => {
    expect(modelMatchesExpected(model, { titleContains: "Hantera" }, { languageId: svId })).toBe(
      true,
    );
    expect(modelMatchesExpected(model, { titleContains: "Hantera" }, { languageId: enId })).toBe(
      false,
    );
    expect(modelMatchesExpected(model, { titleContains: "Handle" }, { languageId: enId })).toBe(
      true,
    );
  });

  it("collectModelTitles includes all langs by default", () => {
    const titles = collectModelTitles(model);
    expect(titles).toContain("Handle incident");
    expect(titles).toContain("Hantera incident");
  });

  it("does not match unrelated strings", () => {
    expect(modelMatchesExpected(model, { titleContains: "Problemhantering" })).toBe(false);
  });
});

describe("list_untranslated_symbols unchangedTitles", () => {
  const sv = "sv-id";
  const en = "en-id";
  const symbols = [
    {
      uuid: "a",
      objectType: "application",
      titles: {
        [sv]: { title: "Cinode CRM", translated: true },
        [en]: { title: "Cinode CRM", translated: true },
      },
    },
    {
      uuid: "b",
      objectType: "activity",
      titles: {
        [sv]: { title: "Skicka offert", translated: true },
        [en]: { title: "Skicka offert", translated: true },
      },
    },
    {
      uuid: "c",
      objectType: "activity",
      titles: {
        [sv]: { title: "Ta emot order", translated: true },
        [en]: { title: "Receive order", translated: true },
      },
    },
  ];
  const service = new QualityService({
    request: async () => ({ data: symbols, total: symbols.length }),
  } as unknown as TwoC8Client);

  it("lists an identical product name as untranslated unless the caller says it is unchanged", async () => {
    const before = await service.listUntranslatedSymbols({
      repositoryId: "r",
      languageId: en,
      compareLanguageId: sv,
    });
    expect(before.data.symbols.map((s) => s.uuid).sort()).toEqual(["a", "b"]);
    const after = await service.listUntranslatedSymbols({
      repositoryId: "r",
      languageId: en,
      compareLanguageId: sv,
      unchangedTitles: ["cinode crm"],
    });
    expect(after.data.symbols.map((s) => s.uuid)).toEqual(["b"]);
    expect(after.data.unchangedProperNames).toEqual([{ uuid: "a", title: "Cinode CRM" }]);
    expect(after.data.total).toBe(1);
  });
});

describe("verify_document_links missing resolutions", () => {
  it("reports a document absent in one language instead of passing", async () => {
    const documents = {
      listRoots: async () => ({ roots: [{ key: "docs", value: "file:///docs/" }] }),
      listLanguageIds: async () => ["sv", "en"],
      resolveDocuments: async ({ languageId }: { languageId: string }) => ({
        documents: languageId === "sv" ? [{ id: "doc", link: "file:///docs/a.pdf" }] : [],
      }),
    };
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService({} as any, {} as any, documents as any);
    const result = await service.verifyDocumentLinks({
      repositoryId: "repo",
      documentIds: ["doc"],
    });
    expect(result.data.allPass).toBe(false);
    expect(result.data.checkedCount).toBe(1);
    expect(result.data.findings).toContainEqual(
      expect.objectContaining({ code: "unresolved-document", documentId: "doc", languageId: "en" }),
    );
  });
});

describe("verify_handoffs IO failures", () => {
  it("does not pass when auto-discovery cannot read every requested scope", async () => {
    const reader = {
      findSymbolUsage: async () => ({ usages: [{ modelId: "from" }, { modelId: "to" }] }),
      getDetailProcessScope: async () => {
        throw new Error("scope unavailable");
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService({} as any, reader as any, {} as any);
    const result = await service.verifyHandoffs({
      repositoryId: "repo",
      contract: [
        { producerModelId: "from", consumerModelId: "to", symbolId: "shared", checkIo: false },
      ],
      autoDiscover: { modelIds: ["from", "to"] },
    });
    expect(result.data.allPass).toBe(false);
    expect(result.data.autoDiscover?.incomplete).toBe(true);
  });
  it("fails when the producer or consumer cannot be checked", async () => {
    const reader = {
      findSymbolUsage: async () => ({ usages: [{ modelId: "from" }, { modelId: "to" }] }),
      getDetailProcessScope: async () => {
        throw new Error("scope unavailable");
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService({} as any, reader as any, {} as any);
    const result = await service.verifyHandoffs({
      repositoryId: "repo",
      contract: [{ producerModelId: "from", consumerModelId: "to", symbolId: "shared" }],
    });
    expect(result.data.allPass).toBe(false);
    expect(result.data.results[0]).toMatchObject({
      pass: false,
      ioCheckError: "scope unavailable",
    });
  });
});

describe("verify_document_links checkFileExists", () => {
  it("checks files only under the read roots and lists the rest unchecked", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "modelm8-roots-"));
    writeFileSync(path.join(root, "present.pdf"), "x");
    const rootUrl = pathToFileURL(`${root}/`).href;
    const links: Record<string, string> = {
      present: `${rootUrl}present.pdf`,
      missing: `${rootUrl}missing.pdf`,
      outside: "file:///etc/hosts",
      climb: `${rootUrl}../outside.pdf`,
    };
    const documents = {
      listRoots: async () => ({ roots: [{ key: "docs", value: rootUrl }] }),
      listLanguageIds: async () => ["sv"],
      resolveDocuments: async ({ documentKeys }: { documentKeys: string[] }) => ({
        documents: documentKeys.map((id) => ({ id, link: links[id] })),
      }),
    };
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService({} as any, {} as any, documents as any);
    const result = await service.verifyDocumentLinks({
      repositoryId: "repo",
      documentIds: Object.keys(links),
      checkFileExists: true,
    });
    expect(result.data.findings).toEqual([
      expect.objectContaining({ documentId: "missing", code: "file-not-found" }),
    ]);
    expect(result.data.outsideAllowedRoots?.map((o) => o.documentId)).toEqual(["outside", "climb"]);
    expect(result.methodologyNotes.join(" ")).toContain("2 outside them");

    const unchecked = await service.verifyDocumentLinks({
      repositoryId: "repo",
      documentIds: ["outside"],
    });
    expect(unchecked.data).not.toHaveProperty("outsideAllowedRoots");
  });
});
