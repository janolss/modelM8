import { describe, expect, it, vi } from "vitest";
import { linkDocumentsToExclusiveModelSymbol } from "./scoped-document-link.js";

const args = { repositoryId: "repo", modelId: "pilot", symbolId: "symbol", documentIds: ["doc"] };

describe("linkDocumentsToExclusiveModelSymbol", () => {
  it("links when the complete scan proves the symbol belongs only to the target model", async () => {
    const reader = {
      findSymbolUsage: vi
        .fn()
        .mockResolvedValue({ modelScanComplete: true, usages: [{ modelId: "pilot" }] }),
    };
    const documents = { linkDocumentsToSymbol: vi.fn().mockResolvedValue({ ok: true }) };
    await expect(linkDocumentsToExclusiveModelSymbol(reader, documents, args)).resolves.toEqual({
      ok: true,
    });
    expect(documents.linkDocumentsToSymbol).toHaveBeenCalledOnce();
    expect(reader.findSymbolUsage).toHaveBeenCalledOnce();
  });

  it("links a process symbol that the maps also show", async () => {
    const as = (objectType: string) => ({ objectType });
    const reader = {
      findSymbolUsage: vi.fn().mockResolvedValue({
        modelScanComplete: true,
        usages: [
          { modelId: "pilot", placedAs: as("PROCESS") },
          { modelId: "map", placedAs: as("process") },
        ],
      }),
    };
    const documents = { linkDocumentsToSymbol: vi.fn().mockResolvedValue({ ok: true }) };
    await linkDocumentsToExclusiveModelSymbol(reader, documents, args);
    expect(documents.linkDocumentsToSymbol).toHaveBeenCalledOnce();
  });

  it("does not link an activity placed in another model too", async () => {
    const as = (objectType: string) => ({ objectType });
    const reader = {
      findSymbolUsage: vi.fn().mockResolvedValue({
        modelScanComplete: true,
        usages: [
          { modelId: "pilot", placedAs: as("ACTIVITY") },
          { modelId: "other", placedAs: as("ACTIVITY") },
        ],
      }),
    };
    const documents = { linkDocumentsToSymbol: vi.fn() };
    await expect(linkDocumentsToExclusiveModelSymbol(reader, documents, args)).rejects.toThrow();
  });

  it.each([
    { modelScanComplete: false, usages: [{ modelId: "pilot" }] },
    { modelScanComplete: true, usages: [{ modelId: "pilot" }, { modelId: "other" }] },
    { modelScanComplete: true, usages: [{ modelId: "other" }] },
    { modelScanComplete: true, usages: [] },
    { usages: [{ modelId: "pilot" }] },
  ])("does not write when exclusivity is not proven", async (usage) => {
    const reader = { findSymbolUsage: vi.fn().mockResolvedValue(usage) };
    const documents = { linkDocumentsToSymbol: vi.fn() };
    await expect(linkDocumentsToExclusiveModelSymbol(reader, documents, args)).rejects.toThrow();
    expect(documents.linkDocumentsToSymbol).not.toHaveBeenCalled();
  });
});
