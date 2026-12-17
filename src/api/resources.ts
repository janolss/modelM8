/**
 * Typed reads of the 2c8 resources the domain services scan: models, their canvases and
 * breakdowns, and symbols. Each helper names its endpoint once and goes through TwoC8Client, so
 * timeouts, retries, the per-call canvas cache and response checks apply, and through the shared
 * paginator, so a listing that cannot be read to the end throws IncompleteListingError instead of
 * returning part of it.
 *
 * Documents have their own layer in DocumentsService (src/domain/documents.ts).
 */
import { type PageBatch, pageBatches, readAllPages } from "./paginate.js";
import type { TwoC8Client } from "./twoc8-client.js";
import type { BreakdownView, CanvasDto, ModelView, Page, SymbolView } from "./types.js";

/** Listing options; projection ALL returns titles in every language. */
export interface ListOptions {
  projection?: "ALL" | "SIMPLE" | "DEFAULT";
  pageSize?: number;
}

const MODELS = "/api/v1/repositories/{repositoryId}/models";
const CANVAS = "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas";
const BREAKDOWNS = "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from";
const SYMBOLS = "/api/v1/repositories/{repositoryId}/symbols";
const SYMBOL = "/api/v1/repositories/{repositoryId}/symbols/{symbolId}";

function listing(path: string, repositoryId: string, options: ListOptions) {
  return {
    path,
    pathParams: { repositoryId },
    query: { projection: options.projection ?? "ALL" },
    ...(options.pageSize ? { pageSize: options.pageSize } : {}),
  };
}

export const models = {
  /** Every model of the repository. */
  list(client: TwoC8Client, repositoryId: string, options: ListOptions = {}): Promise<ModelView[]> {
    return readAllPages<ModelView>(client, listing(MODELS, repositoryId, options));
  },

  /** The canvas of one model; a model without a canvas answers 404 (TwoC8ApiError). */
  canvas(client: TwoC8Client, repositoryId: string, modelId: string): Promise<CanvasDto> {
    return client.request<CanvasDto>({ path: CANVAS, pathParams: { repositoryId, modelId } });
  },

  /** The overview symbols a detail model is broken down from; 404 when it has none. */
  breakdowns(
    client: TwoC8Client,
    repositoryId: string,
    modelId: string,
  ): Promise<Page<BreakdownView>> {
    return client.request<Page<BreakdownView>>({
      path: BREAKDOWNS,
      pathParams: { repositoryId, modelId },
    });
  },
};

export const symbols = {
  /** Every symbol of the repository. */
  list(
    client: TwoC8Client,
    repositoryId: string,
    options: ListOptions = {},
  ): Promise<SymbolView[]> {
    return readAllPages<SymbolView>(client, listing(SYMBOLS, repositoryId, options));
  },

  /** The symbols page by page, for scans that may stop early. */
  pages(
    client: TwoC8Client,
    repositoryId: string,
    options: ListOptions = {},
  ): AsyncGenerator<PageBatch<SymbolView>> {
    return pageBatches<SymbolView>(client, listing(SYMBOLS, repositoryId, options));
  },

  /** One symbol. */
  get(
    client: TwoC8Client,
    repositoryId: string,
    symbolId: string,
    projection: ListOptions["projection"] = "ALL",
  ): Promise<SymbolView> {
    return client.request<SymbolView>({
      path: SYMBOL,
      pathParams: { repositoryId, symbolId },
      query: { projection },
    });
  },
};
