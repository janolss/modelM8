import { USAGE_SCAN_BUDGET } from "./process-reader.js";
/**
 * Attach existing documents only when a symbol belongs exclusively to the approved model, or
 * is a process symbol placed in it (process symbols also appear in the maps that lead to them).
 */
export async function linkDocumentsToExclusiveModelSymbol(
  reader: {
    findSymbolUsage(args: {
      repositoryId: string;
      symbolId: string;
      maxModels: number;
    }): Promise<Record<string, unknown>>;
  },
  documents: {
    linkDocumentsToSymbol(args: {
      repositoryId: string;
      symbolId: string;
      documentIds: string[];
    }): Promise<unknown>;
  },
  args: { repositoryId: string; modelId: string; symbolId: string; documentIds: string[] },
): Promise<unknown> {
  // A link on the symbol shows in every model that uses it, whatever the model's type.
  const usage = await reader.findSymbolUsage({
    repositoryId: args.repositoryId,
    symbolId: args.symbolId,
    maxModels: USAGE_SCAN_BUDGET,
  });
  if (usage.modelScanComplete !== true || !Array.isArray(usage.usages)) {
    throw new Error(
      "Cannot establish all model usages of the symbol. No document link was changed.",
    );
  }
  const usages = usage.usages as Array<{ modelId?: string; placedAs?: { objectType?: string } }>;
  // A process symbol is also placed in the maps that lead to it, so it is never exclusive;
  // it is the approved model's own when it is placed there and everywhere as a process.
  const navigation =
    usages.some((u) => u.modelId === args.modelId) &&
    usages.every((u) => String(u.placedAs?.objectType).toUpperCase() === "PROCESS");
  const exclusive = usages.length === 1 && usages[0]?.modelId === args.modelId;
  if (!navigation && !exclusive) {
    throw new Error(
      "The symbol is not exclusive to the approved model. No document link was changed.",
    );
  }
  return documents.linkDocumentsToSymbol({
    repositoryId: args.repositoryId,
    symbolId: args.symbolId,
    documentIds: args.documentIds,
  });
}
