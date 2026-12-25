import { IncompleteListingError, pageBatches } from "../../api/paginate.js";
import type { BreakdownView, CanvasDto, FlowStep, ModelView, Page } from "../../api/types.js";
import { pickTitle, titleMatches } from "../../util/titles.js";
import { describeCanvas } from "./describe-model.js";
import { buildFlowFromCanvas } from "./flow-from-canvas.js";
import { ReaderBase } from "./reader-base.js";
import {
  documentIdOf,
  documentTitleOf,
  isProcessLike,
  symbolIdOf,
  toWildcardFilter,
} from "./vertex-utils.js";

/**
 * Finding models and reading one: overview, description, flow and breakdowns.
 */
export abstract class ReaderModels extends ReaderBase {
  async findModels(args: {
    repositoryId: string;
    query?: string;
    modelType?: string;
    startAt?: string;
    maxResults?: string;
    /** Only process and swimlane models, filtered before the results are cut. */
    processOnly?: boolean;
  }): Promise<{
    models: Array<Record<string, unknown>>;
    total?: number;
    totalKnown: boolean;
    /** Every matching model is here: the server's total was reached and none were cut. */
    complete: boolean;
  }> {
    const pageSize = Number.parseInt(args.maxResults ?? "100", 10) || 100;
    const startAt = Number.parseInt(args.startAt ?? "0", 10) || 0;
    const collected: ModelView[] = [];
    let apiTotal: number | undefined;
    let exhausted = true;
    let cursor = startAt;

    // Read on until enough models of the wanted kind are found: they may come after other kinds.
    try {
      for await (const { rows: batch, total, next } of pageBatches<ModelView>(this.client, {
        path: "/api/v1/repositories/{repositoryId}/models",
        pathParams: { repositoryId: args.repositoryId },
        query: {
          projection: "ALL",
          ...(args.query ? { filter: toWildcardFilter(args.query), filterFields: "titles" } : {}),
        },
        pageSize: Math.min(100, pageSize),
        startAt,
      })) {
        apiTotal = total;
        cursor = next;

        let filtered = batch;
        if (args.modelType) {
          const mt = args.modelType.toLowerCase();
          filtered = filtered.filter((m) => (m.modelType ?? "").toLowerCase().includes(mt));
        }
        if (args.processOnly) {
          filtered = filtered.filter((m) => isProcessLike(m.modelType));
        }
        // Extra client safety if API filter is broad
        if (args.query) {
          const query = args.query;
          filtered = filtered.filter((m) => titleMatches(m.titles, query));
        }

        collected.push(...filtered);
        const lastPage = total !== undefined && next >= total;
        if (!lastPage && collected.length >= pageSize) {
          exhausted = false;
          break;
        }
      }
    } catch (error) {
      // An empty page before the total ends the listing; complete below then reports false.
      if (!(error instanceof IncompleteListingError && error.stoppedBy === "total-not-reached")) {
        throw error;
      }
    }

    const models = collected.slice(0, pageSize).map((m) => ({
      uuid: m.uuid,
      modelType: m.modelType,
      version: m.version,
      title: pickTitle(m.titles),
      titles: m.titles,
    }));

    return {
      // The server counts models of every kind; report that only when the matches were not counted.
      total:
        args.query || (exhausted && startAt === 0) ? collected.length : (apiTotal ?? models.length),
      totalKnown: apiTotal !== undefined,
      // An empty page before the total leaves models unread.
      complete: apiTotal !== undefined && cursor >= apiTotal && collected.length === models.length,
      models,
    };
  }

  async getOverview(
    args: {
      repositoryId: string;
      modelId: string;
    },
    preloaded?: { model: ModelView | null; canvas: CanvasDto },
  ): Promise<Record<string, unknown>> {
    const loaded = preloaded ?? (await this.loadModelAndCanvas(args));
    const model = loaded.model;
    const canvas = loaded.canvas;
    if (!model) {
      throw new Error(`Model ${args.modelId} not found`);
    }
    const layers = await this.client
      .request({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/layers",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
      })
      .catch(() => null);

    return {
      uuid: model.uuid,
      modelType: model.modelType,
      version: model.version,
      title: pickTitle(model.titles),
      titles: model.titles,
      vertexCount: canvas.vertices?.length ?? 0,
      edgeCount: canvas.edges?.length ?? 0,
      hasSwimlanes: Boolean(canvas.swimlaneSettings),
      layers,
      workflowState: canvas.workflowState,
    };
  }

  /** Any model, whatever its type: what is drawn in it and how it is connected. */
  async describeModel(args: {
    repositoryId: string;
    modelId: string;
  }): Promise<Record<string, unknown>> {
    const { model, canvas } = await this.loadModelAndCanvas(args);
    if (!model) {
      throw new Error(`Model ${args.modelId} not found`);
    }
    const layered = (canvas.vertices ?? []).some((v) => v.layer);
    const layers = layered
      ? await this.client
          .request<Page<{ layerType?: string; titles?: ModelView["titles"] }>>({
            path: "/api/v1/repositories/{repositoryId}/models/{modelId}/layers",
            pathParams: { repositoryId: args.repositoryId, modelId: args.modelId },
            query: { maxResults: "100" },
          })
          .catch(() => null)
      : null;
    const { symbols, connections } = describeCanvas(
      canvas,
      // A vertex names its layer by the layer's type.
      new Map((layers?.data ?? []).map((l) => [l.layerType ?? "", pickTitle(l.titles) ?? ""])),
    );

    // What could not be read is said, so that nothing reads as absent.
    const unread = layered && !layers ? ["Layer names could not be read."] : [];
    const documented = (canvas.vertices ?? []).filter((v) => v.hasDocument);
    const symbolIds = documented.map(symbolIdOf).filter((id): id is string => Boolean(id));
    if (symbolIds.length > 0) {
      const resolved = await this.resolveSymbols({ repositoryId: args.repositoryId, symbolIds });
      const byId = new Map(resolved.symbols.map((s) => [s.uuid as string, s]));
      if (resolved.missing.length > 0) {
        unread.push(
          `Documents could not be read for ${resolved.missing.length} symbol(s) that have them.`,
        );
      }
      for (const symbol of symbols) {
        const found = byId.get(symbol.symbolId ?? "");
        const documents = ((found?.documents as unknown[] | undefined) ?? []).flatMap((d) => {
          const id = documentIdOf(d);
          return id ? [{ id, title: documentTitleOf(d) }] : [];
        });
        if (documents.length > 0) Object.assign(symbol, { documents });
      }
    }

    return {
      model: { uuid: model.uuid, title: pickTitle(model.titles), modelType: model.modelType },
      symbols,
      connections,
      ...(canvas.swimlaneSettings ? { swimlanes: canvas.swimlaneSettings } : {}),
      methodologyNotes: [
        "connections use the names in symbols. inside is read from the positions: the box drawn around a symbol.",
        "INTERRELATES_WITH is a plain association: read no direction into it.",
        ...unread,
      ],
      nextSuggestedTools: ["find_symbol_usage", "get_object_documents"],
    };
  }

  async getFlow(
    args: {
      repositoryId: string;
      modelId: string;
      includeDocuments?: boolean;
      allTitles?: boolean;
    },
    preloaded?: { model: ModelView | null; canvas: CanvasDto },
  ): Promise<{
    steps: FlowStep[];
    edges: Array<Record<string, unknown>>;
    swimlaneSettings: unknown;
    modelTitle?: string;
  }> {
    const loaded = preloaded ?? (await this.loadModelAndCanvas(args));
    const built = buildFlowFromCanvas({ ...loaded, allTitles: args.allTitles });
    if (args.includeDocuments !== false) {
      built.steps = await this.enrichDocuments(args.repositoryId, built.steps);
    }
    return built;
  }

  async getBreakdowns(args: {
    repositoryId: string;
    modelId: string;
  }): Promise<Record<string, unknown>> {
    try {
      const page = await this.client.request<Page<BreakdownView>>({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
      });
      return {
        breakdowns: page.data ?? page,
        methodologyNotes: [
          "Breakdowns are stored on DETAIL models (broken-down-from → overview symbol).",
          "For full L0→… tree and missing links, prefer get_navigation_tree.",
        ],
        nextSuggestedTools: ["get_navigation_tree", "link_breakdown"],
      };
    } catch (err) {
      const status =
        err && typeof err === "object" && "status" in err
          ? Number((err as { status: number }).status)
          : undefined;
      if (status === 404) {
        return {
          breakdowns: [],
          methodologyNotes: [
            "404 on broken-down-from — typical for overview/root models. Use get_navigation_tree.",
          ],
          nextSuggestedTools: ["get_navigation_tree"],
        };
      }
      throw err;
    }
  }
}
