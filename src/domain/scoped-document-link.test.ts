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
    expect(reader.findSymbolUsage).toHaveBeenCalledWith(
      expect.objectContaining({ allModelTypes: true }),
    );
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
