import type { TwoC8Client } from "../../api/twoc8-client.js";
import type { CanvasDto, FlowStep, ModelView, SymbolView } from "../../api/types.js";
import { loadMethodologyPack } from "../../methodology/loader.js";
import { mapWithConcurrency } from "../../util/concurrency.js";
import { pickTitle } from "../../util/titles.js";
import { documentIdOf, documentTitleOf, isProcessLike } from "./vertex-utils.js";

export function processWarning(type: unknown) {
  return typeof type === "string" && type && !isProcessLike(type)
    ? { warning: `This is a ${type} model, not a process. Use describe_model.` }
    : {};
}

/** How many models a usage search scans, by default and at most. */
export const USAGE_SCAN_BUDGET = 300;
export const USAGE_SCAN_CONCURRENCY = 6;
export const HR_MODEL_QUERY_CONCURRENCY = 4;

/**
 * Shared primitives of ProcessReader: loading a model with its canvas, enriching documents,
 * resolving symbols and comparing titles.
 */
export abstract class ReaderBase {
  protected methodologyPack?: ReturnType<typeof loadMethodologyPack>;

  constructor(protected readonly client: TwoC8Client) {}

  /** Shared model+canvas fetch — avoids double GETs when overview and flow run together. */
  protected async loadModelAndCanvas(args: {
    repositoryId: string;
    modelId: string;
  }): Promise<{ model: ModelView | null; canvas: CanvasDto }> {
    const [model, canvas] = await Promise.all([
      this.client
        .request<ModelView>({
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
          pathParams: {
            repositoryId: args.repositoryId,
            modelId: args.modelId,
          },
          query: { projection: "ALL" },
        })
        .catch(() => null),
      this.client.request<CanvasDto>({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
      }),
    ]);
    return { model, canvas };
  }

  protected async enrichDocuments(repositoryId: string, steps: FlowStep[]): Promise<FlowStep[]> {
    const needDocs = steps.filter((s) => s.hasDocument && s.symbolId);
    if (needDocs.length === 0) {
      return steps;
    }

    const symbols = await this.resolveSymbols({
      repositoryId,
      symbolIds: [
        ...new Set(needDocs.map((s) => s.symbolId).filter((id): id is string => Boolean(id))),
      ],
    });
    const byId = new Map(symbols.symbols.map((s) => [s.uuid as string, s] as const));

    return steps.map((step) => {
      if (!step.hasDocument || !step.symbolId) {
        return step;
      }
      const sym = byId.get(step.symbolId);
      const docs = (sym?.documents as unknown[] | undefined) ?? [];
      const resolvedDocs: Array<{ id: string; title?: string }> = [];
      for (const d of docs) {
        const id = documentIdOf(d);
        if (id) {
          resolvedDocs.push({ id, title: documentTitleOf(d) });
        }
      }
      return { ...step, documents: resolvedDocs };
    });
  }

  async resolveSymbols(args: { repositoryId: string; symbolIds: string[] }): Promise<{
    symbols: Array<Record<string, unknown>>;
    missing: string[];
  }> {
    const unique = [...new Set(args.symbolIds.filter(Boolean))];
    const missing: string[] = [];
    const symbols: Array<Record<string, unknown>> = [];

    // Fetched for this call only: the reader lives as long as the server, and a symbol's
    // titles and documents change between calls.
    const fetched = new Map<string, SymbolView>();

    // Parallel fetch with modest concurrency
    const concurrency = 8;
    await mapWithConcurrency(unique, concurrency, async (symbolId) => {
      try {
        const symbol = await this.client.request<SymbolView>({
          path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
          pathParams: {
            repositoryId: args.repositoryId,
            symbolId,
          },
          query: { projection: "ALL" },
        });
        fetched.set(symbolId, symbol);
      } catch {
        missing.push(symbolId);
      }
    });

    for (const id of unique) {
      const cached = fetched.get(id);
      if (!cached) {
        if (!missing.includes(id)) {
          missing.push(id);
        }
        continue;
      }
      const docs = (cached.documents ?? []).map((d) => ({
        id: documentIdOf(d),
        title: documentTitleOf(d),
        raw: d,
      }));
      symbols.push({
        uuid: cached.uuid ?? id,
        title: pickTitle(cached.titles),
        objectType: cached.objectType,
        titles: cached.titles,
        documents: docs,
      });
    }

    return { symbols, missing };
  }

  protected pack() {
    this.methodologyPack ??= loadMethodologyPack();
    return this.methodologyPack;
  }

  protected normTitle(s: string): string {
    return s
      .toLowerCase()
      .replace(/[\u00AC\u00AD]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  protected matchBo(
    bo: { title: string; symbolId?: string },
    candidates: Array<{ title?: string; symbolId?: string }>,
  ): { hit: boolean; by: "symbolId" | "title" | null } {
    if (bo.symbolId) {
      const byId = candidates.find((c) => c.symbolId === bo.symbolId);
      if (byId) return { hit: true, by: "symbolId" };
    }
    const byTitle = candidates.find(
      (c) => c.title && this.normTitle(c.title) === this.normTitle(bo.title),
    );
    if (byTitle) return { hit: true, by: "title" };
    return { hit: false, by: null };
  }
}
