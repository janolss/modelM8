import type { CanvasDto, FlowStepRef, Page, SymbolView } from "../../api/types.js";
import { mapWithConcurrency } from "../../util/concurrency.js";
import { ACTIVITY_TYPES } from "../../util/model-type-sets.js";
import {
  GATEWAY_SEARCH_HINT,
  isForbiddenJoinType,
  isGatewayAlias,
  matchesObjectTypeFilter,
} from "../../util/object-types.js";
import { pickTitle, titleMatches } from "../../util/titles.js";
import {
  HR_MODEL_QUERY_CONCURRENCY,
  USAGE_SCAN_BUDGET,
  USAGE_SCAN_CONCURRENCY,
} from "./reader-base.js";
import { ReaderModels } from "./reader-models.js";
import {
  isProcessLike,
  normType,
  objectTypeOf,
  symbolIdOf,
  titleOf,
  toWildcardFilter,
} from "./vertex-utils.js";

const SYMBOL_SCAN_PAGE = 200;
const SYMBOL_SCAN_LIMIT = 10_000;

interface ListResult {
  rows?: Array<{
    uuid?: string;
    contexts?: Array<{ type?: string; uuid?: string; title?: string; icon?: string }>;
  }>;
}

/** Every symbol in the repository, the ones in no model included. */
const ALL_SYMBOLS_QUERY =
  '<?xml version="1.0" encoding="UTF-8"?><query><sub-query query-type="se.conciliate.mt.store.MTSymbolQueryImpl" result-type="se.conciliate.extensions.store.MTSymbol"><contexts/><select-all>true</select-all><select-unused>true</select-unused><only-locked-revisions>false</only-locked-revisions><include-initial-revisions>false</include-initial-revisions></sub-query></query>';

/**
 * Symbols and roles: search, usage across models, documents and role descriptions.
 */
export abstract class ReaderSymbols extends ReaderModels {
  async getObjectDocuments(args: {
    repositoryId: string;
    symbolId?: string;
    modelId?: string;
  }): Promise<Record<string, unknown>> {
    if (args.symbolId) {
      const symbols = await this.resolveSymbols({
        repositoryId: args.repositoryId,
        symbolIds: [args.symbolId],
      });
      const symbol = symbols.symbols[0];
      return {
        symbolId: symbol?.uuid,
        title: symbol?.title,
        objectType: symbol?.objectType,
        documents: symbol?.documents ?? [],
      };
    }

    if (args.modelId) {
      const model = await this.client.request<Record<string, unknown>>({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
        query: { projection: "ALL" },
      });
      return {
        modelId: model.uuid,
        documents: model.documents ?? [],
        model,
      };
    }

    throw new Error("Provide symbolId and/or modelId");
  }

  async searchSymbols(args: {
    repositoryId: string;
    query?: string;
    objectType?: string;
    modelId?: string;
    startAt?: string;
    maxResults?: string;
  }): Promise<Record<string, unknown>> {
    // Agents often search query="vägval"/"gateway" as if it were a title —
    // reinterpret as objectType so they hit DECISION + gateway diamonds.
    let query = args.query?.trim();
    let objectType = args.objectType?.trim();
    if (query && !objectType && (isGatewayAlias(query) || isForbiddenJoinType(query))) {
      objectType = query;
      query = undefined;
    }
    if (objectType && isForbiddenJoinType(objectType)) {
      return {
        total: 0,
        symbols: [],
        items: [],
        methodologyNotes: [
          "Join/förbinda is forbidden — do not search or create it. Use objectType=gateway (vägval) for exclusive choice.",
          GATEWAY_SEARCH_HINT,
        ],
        nextSuggestedTools: ["get_methodology", "search_symbols"],
      };
    }

    const gatewayNotes = objectType && isGatewayAlias(objectType) ? [GATEWAY_SEARCH_HINT] : [];

    // Scope to symbols placed on a model canvas when modelId is set
    if (args.modelId) {
      const canvas = await this.client.request<CanvasDto>({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
      });
      const ids = [
        ...new Set(
          (canvas.vertices ?? [])
            .map((v) => symbolIdOf(v))
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const resolved = await this.resolveSymbols({
        repositoryId: args.repositoryId,
        symbolIds: ids,
      });
      let symbols = resolved.symbols;
      if (objectType) {
        symbols = symbols.filter((s) =>
          matchesObjectTypeFilter(String(s.objectType ?? ""), objectType),
        );
      }
      if (query) {
        const q = query.toLowerCase();
        symbols = symbols.filter((s) =>
          String(s.title ?? "")
            .toLowerCase()
            .includes(q),
        );
      }
      return {
        total: symbols.length,
        symbols,
        items: symbols, // alias — agents often expect items
        scopedToModelId: args.modelId,
        methodologyNotes: [
          "Results limited to symbols placed on the given model canvas.",
          "Response: symbols (also as items). Search param: query (title alias OK).",
          ...gatewayNotes,
        ],
        nextSuggestedTools: ["resolve_symbols", "reuse_symbol"],
      };
    }

    // For gateway-type filters without a title query: fetch a wider page and
    // filter client-side (API title filter would miss DECISION diamonds).
    const useTitleFilter = Boolean(query) && !isGatewayAlias(query ?? "");
    const wanted = Number(
      args.maxResults ?? (objectType && isGatewayAlias(objectType) ? "500" : "100"),
    );
    const read = async (startAt: string | undefined, maxResults: string) => {
      const page = await this.client.request<Page<SymbolView>>({
        path: "/api/v1/repositories/{repositoryId}/symbols",
        pathParams: { repositoryId: args.repositoryId },
        query: {
          startAt,
          maxResults,
          projection: "ALL",
          ...(useTitleFilter && query
            ? { filter: toWildcardFilter(query), filterFields: "titles" }
            : {}),
        },
      });
      return page.data ?? [];
    };
    const matches = (found: SymbolView[]) =>
      found.filter(
        (s) =>
          (!objectType || matchesObjectTypeFilter(s.objectType, objectType)) &&
          (!query || titleMatches(s.titles, query)),
      );

    let symbols: SymbolView[];
    if (objectType) {
      // 2c8 cannot filter symbols by type, so one page of all types would hide the rest:
      // read on until the asked number of this type is found or there are no more.
      const skip = Number(args.startAt ?? "0");
      symbols = [];
      for (let at = 0; symbols.length < skip + wanted && at < SYMBOL_SCAN_LIMIT; ) {
        const found = await read(String(at), String(SYMBOL_SCAN_PAGE));
        symbols.push(...matches(found));
        at += found.length;
        if (found.length < SYMBOL_SCAN_PAGE) break;
      }
      symbols = symbols.slice(skip, skip + wanted);
    } else {
      symbols = matches(await read(args.startAt, String(wanted)));
    }

    const mapped = symbols.map((s) => ({
      uuid: s.uuid,
      objectType: s.objectType,
      title: pickTitle(s.titles),
      titles: s.titles,
      documents: s.documents,
    }));
    return {
      total: mapped.length,
      symbols: mapped,
      items: mapped, // alias — agents often expect items
      methodologyNotes: [
        "Prefer reusing an existing symbol UUID over creating a duplicate with the same title.",
        "Pass modelId to search only symbols used on a specific model.",
        "Response: symbols (also as items). Search param: query (title alias OK).",
        ...gatewayNotes,
      ],
      nextSuggestedTools: ["reuse_symbol", "add_process_step", "find_symbol_usage"],
    };
  }

  /**
   * Find where a symbol (role/object) is used across process models.
   * enrich=basic (default): RACI titles + apps/controlledBy titles.
   * enrich=full: also inputs/outputs/applications/controlledBy as structured refs (same model only).
   */
  async findSymbolUsage(args: {
    repositoryId: string;
    symbolId?: string;
    titleQuery?: string;
    enrich?: "basic" | "full";
    /** Max models to scan for canvas placement (default and hard max USAGE_SCAN_BUDGET). */
    maxModels?: number;
    /** Stop after this many usages (default: no early exit beyond maxModels). */
    maxUsages?: number;
    /** Scan only process and swimlane models. */
    processOnly?: boolean;
  }): Promise<Record<string, unknown>> {
    const enrich = args.enrich ?? "basic";
    let symbolId = args.symbolId;
    let symbolMeta: Record<string, unknown> | undefined;
    const maxModels = Math.min(USAGE_SCAN_BUDGET, Math.max(1, args.maxModels ?? USAGE_SCAN_BUDGET));
    const maxUsages = args.maxUsages !== undefined ? Math.max(1, args.maxUsages) : undefined;

    if (!symbolId && args.titleQuery) {
      const titleQuery = args.titleQuery;
      const found = await this.searchSymbols({
        repositoryId: args.repositoryId,
        query: args.titleQuery,
        maxResults: "20",
      });
      const exact = (found.symbols as Array<Record<string, unknown>>).find(
        (s) => String(s.title ?? "").toLowerCase() === titleQuery.trim().toLowerCase(),
      );
      const pick = exact ?? (found.symbols as Array<Record<string, unknown>>)[0];
      if (!pick?.uuid) {
        return {
          symbol: null,
          usages: [],
          candidates: found.symbols,
          enrich,
          methodologyNotes: ["No symbol matched titleQuery. Refine search_symbols first."],
        };
      }
      symbolId = String(pick.uuid);
      symbolMeta = pick;
    }

    if (!symbolId) {
      throw new Error("Provide symbolId or titleQuery");
    }

    if (!symbolMeta) {
      const resolved = await this.resolveSymbols({
        repositoryId: args.repositoryId,
        symbolIds: [symbolId],
      });
      symbolMeta = resolved.symbols[0];
    }

    // Every such model is listed, so that the budget can be compared with how many there are.
    const models = await this.findModels({
      repositoryId: args.repositoryId,
      maxResults: String(Number.MAX_SAFE_INTEGER),
    });
    // One list query names the models the symbol is in; without it every model is read.
    const listed = await this.modelsUsingSymbol(args.repositoryId, symbolId);
    const candidates = listed
      ? listed.map((found) => {
          const known = models.models.find((m) => String(m.uuid) === found.uuid);
          return {
            ...known,
            uuid: found.uuid,
            title: known?.title ?? found.title,
            modelType: known?.modelType ?? found.modelType,
          };
        })
      : models.models;

    const usages: Array<Record<string, unknown>> = [];
    // Processes first, so that other kinds of model cannot push them out of the budget.
    const isProcess = (m: Record<string, unknown>) =>
      isProcessLike(m.modelType as string | undefined);
    const wanted = args.processOnly
      ? candidates.filter(isProcess)
      : [...candidates].sort((a, b) => Number(isProcess(b)) - Number(isProcess(a)));
    const modelList = wanted.slice(0, maxModels);
    const overBudget = modelList.length < wanted.length;
    let stoppedEarly = false;

    await mapWithConcurrency(modelList, USAGE_SCAN_CONCURRENCY, async (model) => {
      if (maxUsages !== undefined && usages.length >= maxUsages) {
        stoppedEarly = true;
        return;
      }
      const canvas = await this.client.request<CanvasDto>({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: String(model.uuid),
        },
      });
      const vertices = canvas.vertices ?? [];
      const match = vertices.find((v) => symbolIdOf(v) === symbolId);
      if (!match) {
        return;
      }

      // Reuse already-fetched canvas — avoids a second canvas GET inside getFlow.
      const flow = await this.getFlow(
        {
          repositoryId: args.repositoryId,
          modelId: String(model.uuid),
          includeDocuments: enrich === "full",
        },
        { model: null, canvas },
      );
      const roleStep = flow.steps.find((s) => s.symbolId === symbolId);
      const responsibleFor = flow.steps
        .filter((s) => (s.responsible ?? []).some((r) => r.symbolId === symbolId))
        .map((s) => {
          const base: Record<string, unknown> = {
            title: s.title,
            objectType: s.objectType,
            vertexId: s.vertexId,
            symbolId: s.symbolId,
            applications: (s.applications ?? []).map((a) => a.title),
            controlledBy: (s.controlledBy ?? []).map((c) => c.title),
          };
          if (enrich === "full") {
            base.inputs = (s.inputs ?? []).map((r) => ({
              title: r.title,
              objectType: r.objectType,
              symbolId: r.symbolId,
            }));
            base.outputs = (s.outputs ?? []).map((r) => ({
              title: r.title,
              objectType: r.objectType,
              symbolId: r.symbolId,
            }));
            base.applicationRefs = s.applications ?? [];
            base.controlledByRefs = s.controlledBy ?? [];
            base.documents = s.documents;
          }
          return base;
        });

      if (maxUsages !== undefined && usages.length >= maxUsages) {
        stoppedEarly = true;
        return;
      }
      usages.push({
        modelId: model.uuid,
        modelTitle: model.title,
        modelType: model.modelType,
        placedAs: {
          title: roleStep?.title ?? titleOf(match),
          objectType: roleStep?.objectType ?? objectTypeOf(match),
          vertexId: match.uuid,
        },
        isHomeModel: vertices.some(
          (v) => symbolIdOf(v) === symbolId && v.owningDataObject === true,
        ),
        responsibleForActivities: responsibleFor,
      });
    });
    if (maxUsages !== undefined && usages.length > maxUsages) {
      usages.length = maxUsages;
      stoppedEarly = true;
    }

    // The list query names every model, so a short listing of models leaves nothing out.
    const unread = !listed && models.totalKnown && !models.complete;
    const truncated = overBudget || stoppedEarly || unread;
    const home = usages.find((u) => u.isHomeModel === true);

    return {
      symbol: symbolMeta,
      usageCount: usages.length,
      enrich,
      foundBy: listed ? "listQuery" : "modelScan",
      scannedModels: modelList.length,
      modelsInRepository: models.models.length,
      ...(home ? { homeModel: { modelId: home.modelId, modelTitle: home.modelTitle } } : {}),
      // Only when it mattered: beside a smaller count it reads as models that were left out.
      ...(truncated ? { maxModels } : {}),
      truncated,
      ...(truncated
        ? { stoppedBy: stoppedEarly ? "maxUsages" : overBudget ? "budget" : "unreadModels" }
        : {}),
      modelScanComplete: (listed !== undefined || models.complete) && !truncated,
      usages,
      methodologyNotes: [
        "Usages are models of every type where the symbol is placed on the canvas; modelType says which kind.",
        "responsibleForActivities lists activities linked via RACI_RESPONSIBLE to this symbol.",
        enrich === "full"
          ? "enrich=full adds inputs/outputs/controlledBy refs from the same model only (no cross-model chain inference)."
          : "Pass enrich=full for per-activity inputs/outputs in the same model.",
        truncated
          ? `Scan truncated: ${
              stoppedEarly
                ? `stopped at maxUsages=${maxUsages}`
                : overBudget
                  ? `${modelList.length} of ${models.models.length} models were scanned (maxModels=${maxModels}, hard max ${USAGE_SCAN_BUDGET})`
                  : "the list of models could not be read to its end"
            }.`
          : listed
            ? `The symbol is in ${listed.length} model(s), found with one list query; ${modelList.length} of them were read.`
            : `All ${modelList.length} models were scanned.`,
        "isHomeModel marks the model that owns the symbol (owningDataObject on its vertex); a symbol can have none.",
      ],
      nextSuggestedTools: ["describe_model", "describe_role", "describe_process"],
    };
  }

  /**
   * The models a symbol is placed in, from one list query over all symbols with
   * `overrideResultContext: ["MODEL"]`. Undefined when the server cannot answer
   * that way: then the caller reads every model instead.
   */
  private async modelsUsingSymbol(
    repositoryId: string,
    symbolId: string,
  ): Promise<Array<{ uuid: string; title?: string; modelType?: string }> | undefined> {
    let result: ListResult;
    try {
      result = await this.client.request<ListResult>({
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/lists/execute",
        pathParams: { repositoryId },
        // Without columns the server answers 500.
        body: {
          queryXML: ALL_SYMBOLS_QUERY,
          columns: ["title"],
          overrideResultContext: ["MODEL"],
          approvedVersions: false,
        },
      });
    } catch {
      return undefined;
    }
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    const row = rows.find((r) => r.uuid === symbolId);
    // A server that ignores overrideResultContext gives no contexts on any row.
    if (!row || !Array.isArray(row.contexts) || !rows.some((r) => r.contexts?.length)) {
      return undefined;
    }
    return row.contexts
      .filter((c) => c.type === "MODEL" && typeof c.uuid === "string")
      .map((c) => ({
        uuid: c.uuid as string,
        title: c.title,
        modelType: c.icon?.match(/^icon:model\/(.+)$/)?.[1],
      }));
  }

  async describeRole(args: {
    repositoryId: string;
    symbolId?: string;
    titleQuery?: string;
    /** Reuse a prior findSymbolUsage result (avoids a second full repo scan). */
    usage?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const usage = args.usage ?? (await this.findSymbolUsage(args));
    const symbol = usage.symbol as Record<string, unknown> | null;
    const usages = (usage.usages as Array<Record<string, unknown>>) ?? [];

    if (!symbol) {
      return usage;
    }

    const activities: Array<Record<string, unknown>> = [];
    const applications = new Set<string>();
    const controllingDocs = new Set<string>();
    const processLines: string[] = [];
    const processUsages = usages.filter((u) => isProcessLike(u.modelType as string | undefined));
    const otherModels = usages
      .filter((u) => !isProcessLike(u.modelType as string | undefined))
      .map((u) => ({
        modelId: u.modelId,
        modelTitle: u.modelTitle,
        modelType: u.modelType,
        responsibleForActivities: u.responsibleForActivities,
      }));

    for (const u of processUsages) {
      const acts = (u.responsibleForActivities as Array<Record<string, unknown>>) ?? [];
      processLines.push(
        `${u.modelTitle}: ${
          acts
            .map((a) => a.title)
            .filter(Boolean)
            .join("; ") || "(placerad, ej RACI-ägare)"
        }`,
      );
      for (const a of acts) {
        activities.push({
          process: u.modelTitle,
          modelId: u.modelId,
          activity: a.title,
          applications: a.applications,
          controlledBy: a.controlledBy,
        });
        for (const app of (a.applications as string[]) ?? []) {
          if (app) {
            applications.add(app);
          }
        }
        for (const doc of (a.controlledBy as string[]) ?? []) {
          if (doc) {
            controllingDocs.add(doc);
          }
        }
      }
    }

    const roleTitle = String(symbol.title ?? args.titleQuery ?? "Roll");
    const incomplete = usage.truncated === true;
    const summaryText = [
      `${roleTitle} (${symbol.objectType ?? "ROLE"}):`,
      processUsages.length
        ? `Förekommer i ${processUsages.length} processmodell(er).`
        : "Förekommer inte på någon processmodell-canvas.",
      ...processLines.map((l) => `- ${l}`),
      otherModels.length
        ? `Förekommer även i andra modeller: ${otherModels
            .map((m) => {
              const acts = ((m.responsibleForActivities as Array<{ title?: string }>) ?? [])
                .map((a) => a.title)
                .filter(Boolean);
              return acts.length
                ? `${m.modelTitle} (ansvarig för ${acts.join("; ")})`
                : m.modelTitle;
            })
            .join(", ")}.`
        : undefined,
      incomplete ? "Alla modeller har inte genomsökts; listan kan vara ofullständig." : undefined,
      applications.size ? `IT-stöd: ${[...applications].join(", ")}.` : undefined,
      controllingDocs.size
        ? `Styrdokument kopplade till aktiviteter: ${[...controllingDocs].join(", ")}.`
        : undefined,
    ]
      .filter(Boolean)
      .join("\n");

    return {
      symbol,
      processes: processUsages.map((u) => ({
        modelId: u.modelId,
        modelTitle: u.modelTitle,
        activities: u.responsibleForActivities,
      })),
      otherModels,
      activities,
      applications: [...applications],
      controllingDocuments: [...controllingDocs],
      summaryText,
      ...(incomplete ? { truncated: true } : {}),
      methodologyNotes: [
        "Role ownership is based on RACI_RESPONSIBLE links, not just canvas placement.",
        "For onboarding: combine describe_role with get_controlling_documents on HR activities like 'Genomföra introduktion'.",
      ],
      nextSuggestedTools: ["get_controlling_documents", "describe_process", "search_documents"],
    };
  }

  async getControllingDocuments(args: {
    repositoryId: string;
    modelId: string;
    activityTitle?: string;
    activityVertexId?: string;
    activitySymbolId?: string;
  }): Promise<Record<string, unknown>> {
    const flow = await this.getFlow({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      includeDocuments: true,
    });

    let activities = flow.steps.filter((s) => ACTIVITY_TYPES.has(normType(s.objectType)));
    if (args.activityVertexId) {
      activities = activities.filter((s) => s.vertexId === args.activityVertexId);
    } else if (args.activitySymbolId) {
      activities = activities.filter((s) => s.symbolId === args.activitySymbolId);
    } else if (args.activityTitle) {
      const q = args.activityTitle.toLowerCase();
      activities = activities.filter((s) =>
        String(s.title ?? "")
          .toLowerCase()
          .includes(q),
      );
    }

    const results = activities.map((a) => ({
      activity: {
        title: a.title,
        vertexId: a.vertexId,
        symbolId: a.symbolId,
        objectType: a.objectType,
      },
      controllingDocuments: a.controlledBy ?? [],
      responsible: a.responsible ?? [],
      applications: a.applications ?? [],
    }));

    return {
      modelTitle: flow.modelTitle,
      modelId: args.modelId,
      results,
      methodologyNotes: [
        "CONTROLS edges link steering documents (e.g. CORE_DOCUMENT checklists) to activities.",
        "Use resolve_documents / get_document_content with document ids from the document symbol or search_documents by title.",
      ],
      nextSuggestedTools: ["search_documents", "resolve_documents", "get_document_content"],
    };
  }

  /**
   * Methodology-layered introduction path for a role:
   * - operationalCompetence: RACI ownership (role performs)
   * - formalIntroduction: HR intro process + CONTROLS docs (role is subject, often not RACI owner)
   * - supportContext: adjacent processes (e.g. time reporting as Medarbetare) — hints only
   */
  async describeRoleIntroduction(args: {
    repositoryId: string;
    symbolId?: string;
    titleQuery?: string;
    enrichOperational?: boolean;
  }): Promise<Record<string, unknown>> {
    const usage = await this.findSymbolUsage({
      repositoryId: args.repositoryId,
      symbolId: args.symbolId,
      titleQuery: args.titleQuery,
      enrich: args.enrichOperational === false ? "basic" : "full",
    });
    const symbol = usage.symbol as Record<string, unknown> | null;
    if (!symbol) {
      return {
        ...usage,
        methodologyNotes: [
          ...(Array.isArray(usage.methodologyNotes) ? usage.methodologyNotes : []),
          "describe_role_introduction requires a resolvable role symbol.",
        ],
      };
    }

    const roleTitle = String(symbol.title ?? args.titleQuery ?? "Roll");
    // Single usage pass — do not re-scan via describeRole.
    const operational = await this.describeRole({
      repositoryId: args.repositoryId,
      symbolId: String(symbol.uuid),
      usage,
    });
    operational.processes = (usage.usages as Array<Record<string, unknown>>)
      .filter((u) => isProcessLike(u.modelType as string | undefined))
      .map((u) => ({
        modelId: u.modelId,
        modelTitle: u.modelTitle,
        source: "fromRaci",
        activities: u.responsibleForActivities,
      }));

    const hrQueries = ["rekrytera", "anställa", "introduktion", "onboarding", "personal"];
    const hrModelsMap = new Map<string, Record<string, unknown>>();
    const hrFinds = await mapWithConcurrency(hrQueries, HR_MODEL_QUERY_CONCURRENCY, async (q) =>
      this.findModels({
        repositoryId: args.repositoryId,
        query: q,
        maxResults: "20",
        processOnly: true,
      }),
    );
    for (const found of hrFinds) {
      for (const m of found.models) {
        if (m.uuid) {
          hrModelsMap.set(String(m.uuid), m);
        }
      }
    }

    const formalProcesses: Array<Record<string, unknown>> = [];
    const formalDocs: Array<Record<string, unknown>> = [];
    const seenDoc = new Set<string>();

    for (const model of hrModelsMap.values()) {
      const modelId = String(model.uuid);
      const roleIsRaciOwnerHere = (usage.usages as Array<Record<string, unknown>>).some(
        (u) =>
          u.modelId === modelId && ((u.responsibleForActivities as unknown[]) ?? []).length > 0,
      );

      const ctrl = await this.getControllingDocuments({
        repositoryId: args.repositoryId,
        modelId,
      });
      const isStrongHrTitle = /rekrytera|anställ|introduktion|onboarding/i.test(
        String(model.title ?? ""),
      );
      const introNamed = ((ctrl.results as Array<Record<string, unknown>>) ?? []).filter((r) => {
        const title = String(
          (r.activity as { title?: string } | undefined)?.title ?? "",
        ).toLowerCase();
        return title.includes("introduktion") || title.includes("onboarding");
      });
      // For rekrytera/anställ models: also keep activities that already have CONTROLS docs
      const introResults =
        introNamed.length > 0
          ? introNamed
          : isStrongHrTitle
            ? ((ctrl.results as Array<Record<string, unknown>>) ?? []).filter(
                (r) => ((r.controllingDocuments as unknown[]) ?? []).length > 0,
              )
            : [];

      if (introResults.length === 0 && !isStrongHrTitle) {
        continue;
      }

      const flow = await this.getFlow({
        repositoryId: args.repositoryId,
        modelId,
        includeDocuments: false,
      });
      const roleOnCanvas = flow.steps.some((s) => s.symbolId === String(symbol.uuid));

      const introductionActivities =
        introResults.length > 0
          ? introResults
          : flow.steps
              .filter(
                (s) =>
                  ACTIVITY_TYPES.has(normType(s.objectType)) &&
                  /introduktion|onboarding/i.test(s.title ?? ""),
              )
              .map((s) => ({
                activity: {
                  title: s.title,
                  vertexId: s.vertexId,
                  symbolId: s.symbolId,
                },
                controllingDocuments: s.controlledBy ?? [],
                responsible: s.responsible ?? [],
              }));

      // A title alone says little about a model that is not a process.
      if (
        introductionActivities.length === 0 &&
        !(isStrongHrTitle && isProcessLike(model.modelType as string | undefined))
      ) {
        continue;
      }

      formalProcesses.push({
        modelId,
        modelTitle: model.title,
        source: "fromHrProcess",
        roleIsRaciOwnerHere,
        rolePlacedOnCanvas: roleOnCanvas,
        methodologyNote: roleOnCanvas
          ? "Role appears on this HR canvas; check RACI before treating as operational ownership."
          : "Role is typically the subject of introduction here, not the RACI performer of intro activities.",
        introductionActivities,
      });

      for (const r of introductionActivities as Array<Record<string, unknown>>) {
        for (const d of (r.controllingDocuments as FlowStepRef[]) ?? []) {
          const key = d.symbolId ?? d.title ?? "";
          if (key && !seenDoc.has(key)) {
            seenDoc.add(key);
            formalDocs.push({
              ...d,
              source: "fromHrProcess",
              viaActivity: (r.activity as { title?: string })?.title,
              viaModel: model.title,
            });
          }
        }
      }
    }

    // Support: time reporting / employee generic — title hints only, not claimed as role RACI
    const supportHints: Array<Record<string, unknown>> = [];
    const seenSupport = new Set<string>();
    for (const q of ["tid", "rapportera"]) {
      const found = await this.findModels({
        repositoryId: args.repositoryId,
        query: q,
        maxResults: "10",
        processOnly: true,
      });
      for (const m of found.models) {
        const mid = String(m.uuid ?? "");
        if (!mid || seenSupport.has(mid)) {
          continue;
        }
        if (
          !(usage.usages as Array<Record<string, unknown>>).some((u) => u.modelId === mid) &&
          !hrModelsMap.has(mid)
        ) {
          seenSupport.add(mid);
          supportHints.push({
            modelId: mid,
            modelTitle: m.title,
            modelType: m.modelType,
            source: "inferredSupport",
            note: "Possible support process for a new employee (e.g. Medarbetare). Verify with find_symbol_usage / get_roles_and_responsibilities — not attributed to the target role via RACI.",
          });
        }
      }
    }

    const summaryText = [
      `Introduktionsväg för ${roleTitle} (2c8-lager):`,
      "",
      "1) Operativ kompetens (RACI — rollen utför):",
      ...(operational.summaryText as string).split("\n").map((l) => `   ${l}`),
      "",
      "2) Formell introduktion (HR — rollen är ofta subjekt, inte utförare):",
      formalProcesses.length
        ? formalProcesses
            .map((p) => {
              const acts = ((p.introductionActivities as Array<Record<string, unknown>>) ?? [])
                .map(
                  (r) =>
                    (r.activity as { title?: string } | undefined)?.title ??
                    (r as { title?: string }).title,
                )
                .filter(Boolean)
                .join("; ");
              return `   - ${p.modelTitle}: ${acts || "(se processflöde)"}${
                p.rolePlacedOnCanvas ? "" : " [rollen ej på canvas]"
              }`;
            })
            .join("\n")
        : "   - Ingen tydlig HR-/introduktionsmodell hittades via titel (rekrytera/introduktion/…).",
      formalDocs.length
        ? `   Styrdokument: ${formalDocs.map((d) => d.title).join(", ")}.`
        : undefined,
      "",
      "3) Stödkontext (ej RACI för målrollen om inte bevisat):",
      supportHints.length
        ? supportHints.map((h) => `   - ${h.modelTitle}`).join("\n")
        : "   - Inga extra titelträffar.",
    ]
      .filter((l) => l !== undefined)
      .join("\n");

    return {
      symbol,
      layers: {
        operationalCompetence: {
          source: "fromRaci",
          ...operational,
          enrichedUsages: usage.usages,
        },
        formalIntroduction: {
          source: "fromHrProcess",
          processes: formalProcesses,
          controllingDocuments: formalDocs,
          methodologyNote:
            "CONTROLS documents govern introduction activities. The role being introduced is usually not the RACI owner of those HR activities.",
        },
        supportContext: {
          source: "inferredSupport",
          hints: supportHints,
          methodologyNote:
            "Support hints are title-based suggestions only. Do not treat as role ownership without RACI proof.",
        },
      },
      summaryText,
      methodologyNotes: [
        "2c8 separates operational RACI competence from formal HR introduction — this tool keeps those layers explicit.",
        "Do not invent a direct role→checklist CONTROLS link unless it exists on the canvas.",
        "Use get_document_content on formalIntroduction.controllingDocuments after resolving document ids via search_documents if needed.",
      ],
      nextSuggestedTools: [
        "get_document_content",
        "search_documents",
        "describe_process",
        "find_symbol_usage",
      ],
    };
  }
}
