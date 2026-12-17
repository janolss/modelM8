import { IncompleteListingError, pageBatches } from "../api/paginate.js";
import type { TwoC8Client } from "../api/twoc8-client.js";
import type {
  BreakdownView,
  CanvasDto,
  FlowStep,
  FlowStepRef,
  ModelView,
  Page,
  SymbolView,
} from "../api/types.js";
import { loadMethodologyPack } from "../methodology/loader.js";
import {
  extractQuickdrawDistance,
  loadRepoConfiguration,
  titleFormChecks,
} from "../methodology/rules-engine.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import {
  ACTIVITY_TYPES,
  BUSINESS_OBJECT_TYPES,
  DECISION_TYPES,
  isFlowBusinessObject,
  PROCESS_OBJECT_TYPES,
  RESPONSIBILITY_TYPES,
} from "../util/model-type-sets.js";
import {
  GATEWAY_SEARCH_HINT,
  isForbiddenJoinType,
  isGatewayAlias,
  matchesObjectTypeFilter,
} from "../util/object-types.js";
import { pickTitle, titleMatches } from "../util/titles.js";
import { reviewProcessCanvas } from "./process-review.js";
import { describeCanvas } from "./reader/describe-model.js";
import { buildFlowFromCanvas } from "./reader/flow-from-canvas.js";
import { scopeFromFlow } from "./reader/scope-from-flow.js";
import {
  documentIdOf,
  documentTitleOf,
  isProcessLike,
  normType,
  objectTypeOf,
  symbolIdOf,
  titleOf,
  toWildcardFilter,
} from "./reader/vertex-utils.js";
import { withCorrections } from "./review-corrections.js";
import { checkTranslations, translationFindings } from "./translation-check.js";

function processWarning(type: unknown) {
  return typeof type === "string" && type && !isProcessLike(type)
    ? { warning: `This is a ${type} model, not a process. Use describe_model.` }
    : {};
}

/** How many models a usage search scans, by default and at most. */
export const USAGE_SCAN_BUDGET = 300;
const USAGE_SCAN_CONCURRENCY = 6;
const HR_MODEL_QUERY_CONCURRENCY = 4;

export class ProcessReader {
  private methodologyPack?: ReturnType<typeof loadMethodologyPack>;

  constructor(private readonly client: TwoC8Client) {}

  /** Shared model+canvas fetch — avoids double GETs when overview and flow run together. */
  private async loadModelAndCanvas(args: {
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
    },
    preloaded?: { model: ModelView | null; canvas: CanvasDto },
  ): Promise<{
    steps: FlowStep[];
    edges: Array<Record<string, unknown>>;
    swimlaneSettings: unknown;
    modelTitle?: string;
  }> {
    const loaded = preloaded ?? (await this.loadModelAndCanvas(args));
    const built = buildFlowFromCanvas(loaded);
    if (args.includeDocuments !== false) {
      built.steps = await this.enrichDocuments(args.repositoryId, built.steps);
    }
    return built;
  }

  private async enrichDocuments(repositoryId: string, steps: FlowStep[]): Promise<FlowStep[]> {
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

  async describeProcess(args: {
    repositoryId: string;
    modelId: string;
  }): Promise<Record<string, unknown>> {
    const loaded = await this.loadModelAndCanvas(args);
    const [overview, flow] = await Promise.all([
      this.getOverview(args, loaded),
      this.getFlow({ ...args, includeDocuments: true }, loaded),
    ]);

    const steps = flow.steps;
    const activities = steps.filter((s) => ACTIVITY_TYPES.has(normType(s.objectType)));
    const businessObjects = steps.filter((s) => isFlowBusinessObject(s));
    const decisions = steps.filter((s) => DECISION_TYPES.has(normType(s.objectType)));

    // Start inputs: business objects not produced by an in-model activity
    const processInputs = businessObjects.filter(
      (bo) => !(bo.inputs ?? []).some((i) => ACTIVITY_TYPES.has(normType(i.objectType))),
    );

    /** FLOW peer that continues the value stream (not a terminal leaf). */
    const continuesFlow = (o: { objectType?: string }) => {
      const t = normType(o.objectType);
      return (
        ACTIVITY_TYPES.has(t) ||
        DECISION_TYPES.has(t) ||
        BUSINESS_OBJECT_TYPES.has(t) ||
        PROCESS_OBJECT_TYPES.has(t)
      );
    };

    // Terminal leafs: produced by activity, no further FLOW to activity/decision/BO
    // (BOs that only feed a vägval must NOT count as process outputs).
    const terminalOutputs = businessObjects.filter((bo) => {
      const fromActivity = (bo.inputs ?? []).some((i) =>
        ACTIVITY_TYPES.has(normType(i.objectType)),
      );
      const noFurther = !(bo.outputs ?? []).some((o) => continuesFlow(o));
      return fromActivity && noFurther;
    });

    // Primary = rightmost terminal(s); branch/side terminals are secondary
    const sortedTerminals = terminalOutputs
      .slice()
      .sort((a, b) => (b.x ?? 0) - (a.x ?? 0) || (a.y ?? 0) - (b.y ?? 0));
    const primaryX = sortedTerminals[0]?.x ?? 0;
    const processOutputs = sortedTerminals.filter((bo) => Math.abs((bo.x ?? 0) - primaryX) < 40);
    const secondaryOutputs = sortedTerminals.filter((bo) => Math.abs((bo.x ?? 0) - primaryX) >= 40);

    const narrativeSteps = activities
      .slice()
      .sort((a, b) => (a.x ?? 0) - (b.x ?? 0))
      .map((a) => {
        const responsible = (a.responsible ?? [])
          .map((r) => r.title)
          .filter(Boolean)
          .join(", ");
        const apps = (a.applications ?? [])
          .map((r) => r.title)
          .filter(Boolean)
          .join(", ");
        const inputs = (a.inputs ?? [])
          .filter((i) => BUSINESS_OBJECT_TYPES.has(normType(i.objectType)))
          .map((i) => i.title)
          .filter(Boolean);
        const outputs = (a.outputs ?? [])
          .filter((o) => BUSINESS_OBJECT_TYPES.has(normType(o.objectType)))
          .map((o) => o.title)
          .filter(Boolean);
        return {
          title: a.title,
          responsible: responsible || undefined,
          applications: apps || undefined,
          inputs,
          outputs,
          documents: a.documents,
        };
      });

    const decisionNarrative = decisions
      .slice()
      .sort((a, b) => (a.x ?? 0) - (b.x ?? 0) || (a.y ?? 0) - (b.y ?? 0))
      .map((d) => {
        const branchOut = [
          ...(d.outputs ?? []),
          ...(d.otherRelations ?? []).filter((r) => r.direction === "out"),
        ]
          .map((o) => o.title)
          .filter(Boolean);
        return {
          title: d.title,
          objectType: d.objectType,
          symbolId: d.symbolId,
          vertexId: d.vertexId,
          branches: branchOut,
        };
      });

    const summaryLines: string[] = [];
    const modelTitle = flow.modelTitle ?? (overview.title as string) ?? "Process";
    summaryLines.push(`${modelTitle}:`);
    if (processInputs.length) {
      summaryLines.push(
        `Indata: ${processInputs
          .map((i) => i.title)
          .filter(Boolean)
          .join("; ")}.`,
      );
    }
    for (const step of narrativeSteps) {
      const parts = [step.title ?? "(utan titel)"];
      if (step.responsible) {
        parts.push(`(${step.responsible}`);
        if (step.applications) {
          parts[parts.length - 1] += `, via ${step.applications}`;
        }
        parts[parts.length - 1] += ")";
      } else if (step.applications) {
        parts.push(`(via ${step.applications})`);
      }
      if (step.outputs?.length) {
        parts.push(`→ ${step.outputs.join(", ")}`);
      }
      summaryLines.push(`- ${parts.join(" ")}`);
    }
    for (const d of decisionNarrative) {
      const branches = d.branches.length > 0 ? ` → ${d.branches.join(" | ")}` : "";
      summaryLines.push(`- Vägval: ${d.title ?? "(utan titel)"}${branches}`);
    }
    if (processOutputs.length) {
      summaryLines.push(
        `Slutresultat: ${processOutputs
          .map((o) => o.title)
          .filter(Boolean)
          .join("; ")}.`,
      );
    }
    if (secondaryOutputs.length) {
      summaryLines.push(
        `Sidogren-resultat: ${secondaryOutputs
          .map((o) => o.title)
          .filter(Boolean)
          .join("; ")}.`,
      );
    }

    return {
      ...processWarning(overview.modelType),
      overview: {
        uuid: overview.uuid,
        title: modelTitle,
        modelType: overview.modelType,
        version: overview.version,
        vertexCount: overview.vertexCount,
        edgeCount: overview.edgeCount,
      },
      inputs: processInputs.map((s) => ({
        title: s.title,
        objectType: s.objectType,
        symbolId: s.symbolId,
        vertexId: s.vertexId,
      })),
      activities: narrativeSteps,
      decisions: decisionNarrative,
      outputs: processOutputs.map((s) => ({
        title: s.title,
        objectType: s.objectType,
        symbolId: s.symbolId,
        vertexId: s.vertexId,
      })),
      secondaryOutputs: secondaryOutputs.map((s) => ({
        title: s.title,
        objectType: s.objectType,
        symbolId: s.symbolId,
        vertexId: s.vertexId,
      })),
      summaryText: summaryLines.join("\n"),
      steps,
      methodologyNotes: [
        "Prefer describe_process for human-readable process narratives.",
        "Edge types FLOW / RACI_RESPONSIBLE / IS_USED_BY are grouped into inputs, outputs, responsible, applications.",
        "Vägval/gateways (Regel Eller) appear under decisions; branch answers belong on FLOW edge labels. Join is never used.",
        "outputs = primary (rightmost) terminal BOs; secondaryOutputs = other branch/side terminals. Overview handoffs use primary only.",
      ],
      nextSuggestedTools: !isProcessLike(overview.modelType as string | undefined)
        ? ["describe_model"]
        : activities.length === 0 &&
            steps.some((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)))
          ? ["describe_process_map", "get_breakdowns"]
          : ["get_breakdowns", "get_object_documents"],
      kind:
        activities.length === 0 &&
        steps.some((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)))
          ? "process-map-candidate"
          : "activity-process",
    };
  }

  /**
   * Post-create QA: methodology + visual layout for end-user readability.
   * Call after apply_model_proposal / create_process_map before considering done.
   */
  async reviewProcessModel(args: {
    repositoryId: string;
    modelId: string;
    detailModelIds?: string[];
    layoutMode?: "linear" | "parallelTracks" | "peerRows" | "threeBand" | "auto";
    /** What the overview is (get_methodology overview-kinds): a flow map or a grouped overview. */
    overviewKind?: "flow" | "grouping";
    unchangedTitles?: string[];
  }): Promise<Record<string, unknown>> {
    const loaded = await this.loadModelAndCanvas(args);
    const [flow, repoConfig, translations] = await Promise.all([
      this.getFlow({ ...args, includeDocuments: true }, loaded),
      loadRepoConfiguration(this.client, args.repositoryId),
      checkTranslations(this.client, { ...args, ...loaded }),
    ]);
    const canvas = loaded.canvas;

    const activities = flow.steps.filter((s) => ACTIVITY_TYPES.has(normType(s.objectType)));
    const processes = flow.steps.filter((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)));
    const modelKind =
      activities.length === 0 && processes.length > 0
        ? "process-map"
        : activities.length > 0
          ? "process"
          : "unknown";

    const grouping = args.overviewKind === "grouping" && modelKind === "process-map";
    const layoutMode = grouping ? "threeBand" : (args.layoutMode ?? "auto");
    const base = reviewProcessCanvas({
      steps: flow.steps,
      canvas,
      distance: extractQuickdrawDistance(repoConfig),
      modelKind,
      layoutMode,
    });

    const scopeFindings: Array<Record<string, unknown>> = [];
    if (layoutMode === "threeBand" && !args.overviewKind) {
      scopeFindings.push({
        id: "overview-kind-missing",
        severity: "warning",
        category: "methodology",
        message:
          "Choose overviewKind flow with detailModelIds for handovers or grouping without BO and FLOW.",
      });
    }
    if (args.overviewKind === "flow" && !args.detailModelIds?.length) {
      scopeFindings.push({
        id: "flow-details-missing",
        severity: "error",
        category: "methodology",
        message: "A flow map requires ordered detailModelIds to verify its scope.",
      });
    }
    if (args.overviewKind && modelKind !== "process-map") {
      scopeFindings.push({
        id: "overview-kind-not-an-overview",
        severity: "error",
        category: "methodology",
        message: `The model was reviewed as a ${args.overviewKind === "flow" ? "flow map" : "grouped overview"}, but it holds activities or no processes: it is a detail flow or still empty.`,
        suggestion:
          "A flow map and a grouped overview hold processes and no activities. Review a detail flow without overviewKind.",
      });
    }
    if (grouping) {
      const withBo = flow.steps.filter(
        (s) =>
          isFlowBusinessObject(s) ||
          processes.some(
            (p) =>
              p.vertexId === s.vertexId &&
              ((p.inputs ?? []).length > 0 || (p.outputs ?? []).length > 0),
          ),
      );
      const titles = [
        ...new Set(flow.steps.filter((s) => isFlowBusinessObject(s)).map((s) => s.title ?? "?")),
      ];
      if (withBo.length > 0) {
        scopeFindings.push({
          id: "grouping-has-flow",
          severity: "error",
          category: "methodology",
          message: `A grouped overview has no business objects and no FLOW, but this model has ${titles.length > 0 ? `business objects (${titles.slice(0, 8).join(", ")})` : "FLOW on its processes"}.`,
          suggestion:
            "Remove the business objects and FLOW: the processes are grouped, not handed over to each other. If they do hand over a business object, it is a flow map: review with overviewKind flow.",
        });
      }
    } else if (args.detailModelIds?.length && modelKind === "process-map") {
      const map = await this.describeProcessMap({
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        detailModelIds: args.detailModelIds,
        peerRows:
          layoutMode === "peerRows" || layoutMode === "parallelTracks" || layoutMode === "auto",
      });
      const violations = (map.scopeViolations as string[]) ?? [];
      scopeFindings.push(
        ...violations.map((message) => ({
          id: "overview-scope-mismatch",
          severity: "error",
          category: "methodology",
          message,
          suggestion:
            layoutMode === "peerRows"
              ? "Each chevron must match its own detail scope — use create_process_map({ layout: { mode: 'peerRows' }, detailModelIds })."
              : "Fix detail I/O handoffs or rebuild with create_process_map(detailModelIds).",
        })),
      );
    }

    const { findings, correctionTools } = withCorrections<Record<string, unknown>>([
      ...base.findings.map((f) => ({ ...f })),
      ...scopeFindings,
      ...translationFindings(translations).map((f) => ({ ...f })),
      ...this.titleFormFindings(translations),
      ...(modelKind === "process"
        ? await this.processLikeFindings(args, [
            ...activities,
            // The same activities in every other language of the repository.
            ...(translations.forms ?? []).filter((f) => ACTIVITY_TYPES.has(normType(f.objectType))),
          ])
        : []),
    ]);
    const errorCount = findings.filter((f) => f.severity === "error").length;
    const warningCount = findings.filter((f) => f.severity === "warning").length;
    const infoCount = findings.filter((f) => f.severity === "info").length;
    const ok = errorCount === 0;

    const summaryLines = [
      `${flow.modelTitle ?? "Modell"} — granskning (${modelKind}):`,
      `${errorCount} error(s), ${warningCount} warning(s), ${infoCount} info.`,
      ...findings.slice(0, 50).map((f) => `- [${f.severity}/${f.category}] ${f.message}`),
    ];
    if (findings.length > 50) {
      summaryLines.push(`… och ${findings.length - 50} till.`);
    }

    return {
      modelId: args.modelId,
      modelTitle: flow.modelTitle,
      modelKind,
      overviewKind: args.overviewKind ?? null,
      ok,
      summary: { errorCount, warningCount, infoCount, ok },
      findings,
      correctionTools,
      translations,
      summaryText: summaryLines.join("\n"),
      methodologyNotes: [
        "translations covers the model title, the symbols on the canvas and edge labels in every repository language. Linked documents are not included.",
        "review_process_model checks methodology (BO in/out, performers, no join/gateway, no role fan-out, compound performer titles, orphan performers, role→CONTROLS) and layout (overlap, spine alignment, spacing, FLOW sides, crossings, multi-I/O stacking).",
        "Text-to-model / create flows should end with this review; fix errors before considering the model done.",
        "Visual goal: readable for end users — straight baselines, orthogonal FLOW, no spaghetti.",
      ],
      nextSuggestedTools: correctionTools.length
        ? correctionTools
        : ["describe_process", "describe_process_map"],
    };
  }

  /** Process and activity titles, in every repository language, that do not start with an infinitive verb. */
  private titleFormFindings(translations: {
    languages: Array<{ name: string; default: boolean }>;
    forms?: Array<{ language: string; title: string; objectType: string }>;
  }): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    const forms = translations.forms ?? [];
    const languages = translations.languages.length
      ? translations.languages.map((l) => l.name)
      : [];
    for (const language of languages) {
      const titles = forms
        .filter((f) => f.language === language)
        .map((f) => ({ title: f.title, objectType: normType(f.objectType) }));
      const checks = titleFormChecks(this.pack(), titles, language);
      const [first] = checks;
      if (!first) continue;
      out.push({
        id: "title-verb-form",
        severity: "warning",
        category: "naming",
        message: `${checks.length} process or activity title(s) in ${language} do not start with an infinitive verb (noun or imperative): ${checks.map((c) => `"${c.title}"`).join(", ")}.`,
        suggestion: first.hint.replace(/\s+/g, " "),
        titles: checks.map((c) => c.title),
      });
    }
    return out;
  }

  /**
   * Activities of a detail flow whose titles suggest a whole process: an umbrella verb, or the
   * title of another process model in the repository.
   */
  private async processLikeFindings(
    args: { repositoryId: string; modelId: string },
    activities: Array<{ title?: string }>,
  ): Promise<Array<Record<string, unknown>>> {
    const rule = this.pack().rules["process-or-activity"] as
      | { umbrellaVerbs?: string[] }
      | undefined;
    const verbs = new Set(rule?.umbrellaVerbs ?? []);
    const fold = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
    const titles = [...new Set(activities.map((a) => a.title?.trim() ?? "").filter(Boolean))];
    if (!titles.length) return [];

    const others = new Set<string>();
    let unread: Record<string, unknown> | undefined;
    try {
      const found = await this.findModels({
        repositoryId: args.repositoryId,
        processOnly: true,
        maxResults: "300",
      });
      const titlesOf = (model: Record<string, unknown>) =>
        Object.values((model.titles ?? {}) as Record<string, { title?: string }>)
          .map((t) => fold(t?.title ?? ""))
          .filter(Boolean);
      for (const model of found.models) {
        if (model.uuid !== args.modelId) for (const title of titlesOf(model)) others.add(title);
      }
      // A copy of this model says nothing about its own activities.
      for (const model of found.models) {
        if (model.uuid === args.modelId) for (const title of titlesOf(model)) others.delete(title);
      }
    } catch {
      unread = {
        id: "model-titles-unchecked",
        severity: "info",
        category: "methodology",
        message:
          "The repository's models could not be listed: activities were not compared with the titles of other processes.",
        suggestion: "Run the review again.",
      };
    }

    const suspects = titles.filter((title) => {
      const folded = fold(title);
      return verbs.has(folded.split(" ")[0]) || others.has(folded);
    });
    const findings = unread ? [unread] : [];
    if (suspects.length) {
      findings.push({
        id: "activity-looks-like-process",
        severity: "warning",
        category: "methodology",
        message: `${suspects.length} activity title(s) read as whole processes: ${suspects.map((t) => `"${t}"`).join(", ")}.`,
        suggestion:
          "Check the sources. If the part has its own steps, roles or result, it is a process of its own with a detail flow (get_methodology process-or-activity): say so to the user. Keep it as an activity only when the source describes it as one step.",
        titles: suspects,
      });
    }
    return findings;
  }

  private pack() {
    this.methodologyPack ??= loadMethodologyPack();
    return this.methodologyPack;
  }

  /**
   * Narrative for process maps / overviews (process chevrons + BO, not activities).
   */
  async describeProcessMap(args: {
    repositoryId: string;
    modelId: string;
    /** When true, treat multi-row processes with own I/O as peer tracks (not sideLoops). */
    peerRows?: boolean;
    /**
     * Optional detail model UUIDs (same order as main-chain processes left→right)
     * to verify overview I/O against detail scopes.
     */
    detailModelIds?: string[];
  }): Promise<Record<string, unknown>> {
    const loaded = await this.loadModelAndCanvas(args);
    const [overview, flow, breakdownsResult] = await Promise.all([
      this.getOverview(args, loaded),
      this.getFlow({ ...args, includeDocuments: true }, loaded),
      this.getBreakdowns(args).catch(() => ({ breakdowns: [] })),
    ]);

    const steps = flow.steps;
    const processes = steps
      .filter((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)))
      .slice()
      .sort((a, b) => (a.x ?? 0) - (b.x ?? 0) || (a.y ?? 0) - (b.y ?? 0));
    const businessObjects = steps.filter((s) => isFlowBusinessObject(s));

    // Spine midY from BOs (stable) — never average in side-loop processes
    const boMids = businessObjects.map((b) => (b.y ?? 0) + (b.height ?? 18) / 2);
    const spineMidY =
      boMids.length > 0
        ? boMids.reduce((s, m) => s + m, 0) / boMids.length
        : processes.length > 0
          ? Math.min(...processes.map((p) => (p.y ?? 0) + (p.height ?? 50) / 2))
          : 178;

    const isCornerIcon = (p: (typeof processes)[number]) =>
      (p.x ?? 0) < 80 && (p.y ?? 0) < 80 && processes.length > 1;

    const processHasIo = (p: (typeof processes)[number]) => {
      const inn = (p.inputs ?? []).some((i) => BUSINESS_OBJECT_TYPES.has(normType(i.objectType)));
      const out = (p.outputs ?? []).some((o) => BUSINESS_OBJECT_TYPES.has(normType(o.objectType)));
      return inn && out;
    };

    // Peer rows: multiple Y-bands where each process has its own I/O — not sideLoops
    const nonCorner = processes.filter((p) => !isCornerIcon(p));
    const yBands = new Map<number, typeof processes>();
    for (const p of nonCorner) {
      const band = Math.round(((p.y ?? 0) + (p.height ?? 50) / 2) / 80);
      const list = yBands.get(band) ?? [];
      list.push(p);
      yBands.set(band, list);
    }
    const inferPeerRows =
      args.peerRows === true ||
      (yBands.size >= 2 &&
        [...yBands.values()].filter((band) => band.some(processHasIo)).length >= 2);

    const mainProcesses = inferPeerRows
      ? nonCorner.filter(processHasIo)
      : processes.filter((p) => {
          if (isCornerIcon(p)) return false;
          return Math.abs((p.y ?? 0) + (p.height ?? 50) / 2 - spineMidY) < 55;
        });
    const sideLoops = processes.filter(
      (p) =>
        !mainProcesses.some((m) => m.vertexId === p.vertexId) &&
        !isCornerIcon(p) &&
        // Peer-row processes without full I/O stay as weak main, not sideLoop noise
        !(inferPeerRows && processHasIo(p)),
    );

    // Spine BOs: one primary per X-column (closest to midY). Stacked extras
    // share X below primary and must NOT become left/right neighbors in SCOPE.
    const boNearBand = businessObjects.filter((s) => {
      const mid = (s.y ?? 0) + (s.height ?? 18) / 2;
      return Math.abs(mid - spineMidY) < 120;
    });
    const primaryBosByColumn: typeof businessObjects = [];
    const byCol = new Map<number, typeof businessObjects>();
    for (const bo of boNearBand) {
      const col = Math.round((bo.x ?? 0) / 8) * 8;
      const list = byCol.get(col) ?? [];
      list.push(bo);
      byCol.set(col, list);
    }
    for (const list of byCol.values()) {
      list.sort(
        (a, b) =>
          Math.abs((a.y ?? 0) + (a.height ?? 18) / 2 - spineMidY) -
          Math.abs((b.y ?? 0) + (b.height ?? 18) / 2 - spineMidY),
      );
      const primary = list[0];
      if (primary) primaryBosByColumn.push(primary);
    }

    // Order main chain left-to-right mixing primary BO and process by x
    const spine = [...primaryBosByColumn, ...mainProcesses].toSorted(
      (a, b) => (a.x ?? 0) - (b.x ?? 0),
    );

    const chainNarrative = spine.map((s) => ({
      kind: PROCESS_OBJECT_TYPES.has(normType(s.objectType)) ? "process" : "businessObject",
      title: s.title,
      symbolId: s.symbolId,
      vertexId: s.vertexId,
      objectType: s.objectType,
    }));

    const sideLoopNarrative = sideLoops.map((p) => {
      const linkedBos = [...(p.inputs ?? []), ...(p.outputs ?? [])].filter((x) =>
        BUSINESS_OBJECT_TYPES.has(normType(x.objectType)),
      );
      const boTitles = [...new Set(linkedBos.map((b) => b.title).filter(Boolean))];
      return {
        title: p.title,
        symbolId: p.symbolId,
        vertexId: p.vertexId,
        linkedBusinessObjects: boTitles,
      };
    });

    // Breakdowns live on DETAIL models (POST broken-down-from). Resolve via detailModelIds.
    let breakdowns = breakdownsResult.breakdowns;
    if (
      args.detailModelIds?.length &&
      (!Array.isArray(breakdowns) || (breakdowns as unknown[]).length === 0)
    ) {
      const resolved: unknown[] = [];
      for (const detailId of args.detailModelIds) {
        try {
          const page = await this.getBreakdowns({
            repositoryId: args.repositoryId,
            modelId: detailId,
          });
          const list = Array.isArray(page.breakdowns) ? page.breakdowns : [];
          for (const b of list as unknown[]) {
            resolved.push({ detailModelId: detailId, breakdown: b });
          }
        } catch {
          /* ignore missing */
        }
      }
      breakdowns = resolved;
    }

    const modelTitle = flow.modelTitle ?? (overview.title as string) ?? "Processkarta";
    const summaryLines: string[] = [`${modelTitle} (processkarta):`];
    if (chainNarrative.length) {
      summaryLines.push(`Huvudkedja: ${chainNarrative.map((n) => n.title).join(" → ")}.`);
    }
    for (const p of mainProcesses) {
      const inputs = (p.inputs ?? [])
        .filter((i) => BUSINESS_OBJECT_TYPES.has(normType(i.objectType)))
        .map((i) => i.title)
        .filter(Boolean);
      const outputs = (p.outputs ?? [])
        .filter((o) => BUSINESS_OBJECT_TYPES.has(normType(o.objectType)))
        .map((o) => o.title)
        .filter(Boolean);
      summaryLines.push(
        `- ${p.title}${inputs.length ? ` ← ${inputs.join(", ")}` : ""}${outputs.length ? ` → ${outputs.join(", ")}` : ""}`,
      );
    }
    for (const s of sideLoopNarrative) {
      summaryLines.push(
        `- Sidoloop: ${s.title}${s.linkedBusinessObjects.length ? ` (kopplad till ${s.linkedBusinessObjects.join(", ")})` : ""}`,
      );
    }

    // Optional scope verification against detail models
    let scopeViolations: string[] = [];
    let scopeChecks: Array<Record<string, unknown>> = [];
    if (args.detailModelIds?.length) {
      const detailModelIds = args.detailModelIds;
      // threeBand can place independent core peers beside the FLOW spine.
      // Keep them in the description, but never consume a detail ID for them.
      // A one-sided FLOW connection still requires validation.
      const linked = mainProcesses.filter((p) => p.inputs?.length || p.outputs?.length);
      const scoped = linked.length && !inferPeerRows ? linked : mainProcesses;
      if (inferPeerRows) {
        // Match each chevron to its own detail (Y then X order) — not linear handoff chain
        const orderedPeers = mainProcesses.toSorted(
          (a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0),
        );
        const peerPairs = orderedPeers.map((p, i) => ({
          p,
          i,
          detailId: detailModelIds[i],
        }));
        const peerScopes = await mapWithConcurrency(
          peerPairs,
          USAGE_SCAN_CONCURRENCY,
          async (pair) => {
            if (!pair.detailId)
              return {
                ...pair,
                scope: null as Awaited<ReturnType<ProcessReader["getDetailProcessScope"]>> | null,
              };
            return {
              ...pair,
              scope: await this.getDetailProcessScope({
                repositoryId: args.repositoryId,
                modelId: pair.detailId,
              }),
            };
          },
        );
        for (const { p, i, detailId, scope } of peerScopes) {
          if (!detailId) {
            scopeViolations.push(
              `Peer process "${p.title}" has no detailModelIds[${i}] — pass one detail id per row.`,
            );
            continue;
          }
          if (!scope) continue;
          const inTitles = new Set(
            (p.inputs ?? [])
              .filter((x) => BUSINESS_OBJECT_TYPES.has(normType(x.objectType)))
              .map((x) => this.normTitle(x.title ?? "")),
          );
          const outTitles = new Set(
            (p.outputs ?? [])
              .filter((x) => BUSINESS_OBJECT_TYPES.has(normType(x.objectType)))
              .map((x) => this.normTitle(x.title ?? "")),
          );
          for (const inp of scope.inputs) {
            if (!inTitles.has(this.normTitle(inp.title))) {
              scopeViolations.push(
                `Peer "${p.title}" missing detail input "${inp.title}" (detail ${detailId}).`,
              );
            }
          }
          for (const out of scope.outputs) {
            if (!outTitles.has(this.normTitle(out.title))) {
              scopeViolations.push(
                `Peer "${p.title}" missing detail output "${out.title}" (detail ${detailId}).`,
              );
            }
          }
          scopeChecks.push({
            process: p.title,
            detailModelId: detailId,
            mode: "peerRows",
          });
        }
      } else {
        const orderedProcesses = scoped.toSorted((a, b) => (a.x ?? 0) - (b.x ?? 0));
        const chainForValidation: Array<{
          kind: "businessObject" | "process";
          title: string;
          symbolId?: string;
          detailModelId?: string;
        }> = [];
        for (const s of spine) {
          if (PROCESS_OBJECT_TYPES.has(normType(s.objectType))) {
            const idx = orderedProcesses.indexOf(s);
            if (idx < 0) continue;
            chainForValidation.push({
              kind: "process",
              title: s.title ?? "",
              symbolId: s.symbolId,
              detailModelId: detailModelIds[idx],
            });
          } else {
            chainForValidation.push({
              kind: "businessObject",
              title: s.title ?? "",
              symbolId: s.symbolId,
            });
          }
        }
        const validation = await this.validateProcessMapBoBridges({
          repositoryId: args.repositoryId,
          chain: chainForValidation,
        });
        scopeChecks = validation.checks;
        scopeViolations = validation.errors;
      }
      const compared = scopeChecks.filter((c) => c.detailModelId).length;
      if (!compared || compared !== detailModelIds.length || compared !== scoped.length)
        scopeViolations.push("Provide one detailModelId per process on FLOW.");
      if (scopeViolations.length) {
        summaryLines.push("SCOPE-AVVIKELSER:");
        for (const e of scopeViolations) {
          summaryLines.push(`- ${e}`);
        }
      } else {
        summaryLines.push(
          inferPeerRows
            ? "Scope OK: each peer row matches its detail model I/O."
            : "Scope OK: overview I/O matches provided detail models.",
        );
      }
    }

    return {
      ...processWarning(overview.modelType),
      kind: "process-map",
      overview: {
        uuid: overview.uuid,
        title: modelTitle,
        modelType: overview.modelType,
        version: overview.version,
        vertexCount: overview.vertexCount,
        edgeCount: overview.edgeCount,
      },
      chain: chainNarrative,
      processes: mainProcesses.map((p) => ({
        title: p.title,
        symbolId: p.symbolId,
        vertexId: p.vertexId,
        inputs: (p.inputs ?? [])
          .filter((i) => BUSINESS_OBJECT_TYPES.has(normType(i.objectType)))
          .map((i) => ({ title: i.title, symbolId: i.symbolId })),
        outputs: (p.outputs ?? [])
          .filter((o) => BUSINESS_OBJECT_TYPES.has(normType(o.objectType)))
          .map((o) => ({ title: o.title, symbolId: o.symbolId })),
      })),
      sideLoops: sideLoopNarrative,
      breakdowns,
      scopeChecks,
      scopeViolations,
      scopeChecked: scopeChecks.some((c) => c.detailModelId),
      scopeOk: scopeChecks.some((c) => c.detailModelId) ? scopeViolations.length === 0 : null,
      summaryText: summaryLines.join("\n"),
      steps,
      methodologyNotes: [
        "Flow maps have process chevrons and BOs on FLOW. Groupings have neither BOs nor FLOW.",
        "FLOW SCOPE: each process on the flow spine must have the same input/output BOs as its detail model.",
        "Pass detailModelIds (left→right) to verify scope; or use create_process_map(detailModelIds) to build correctly.",
        "Peer streams without shared BO: create_process_map({ layout: { mode: 'peerRows' }, detailModelIds }) — not sideLoops.",
        "Prefer describe_process_map for overviews; describe_process for activity-level models.",
      ],
      nextSuggestedTools: [
        "get_detail_process_scope",
        "validate_process_map_bridges",
        "get_breakdowns",
        "create_process_map",
      ],
    };
  }

  async getRolesAndResponsibilities(args: {
    repositoryId: string;
    modelId: string;
  }): Promise<Record<string, unknown>> {
    const flow = await this.getFlow(args);
    const steps = flow.steps;
    const performers = steps.filter((s) => RESPONSIBILITY_TYPES.has(normType(s.objectType)));
    const activities = steps
      .filter((s) => ACTIVITY_TYPES.has(normType(s.objectType)))
      .map((a) => ({
        title: a.title,
        vertexId: a.vertexId,
        symbolId: a.symbolId,
        objectType: a.objectType,
        responsible: a.responsible,
        applications: a.applications,
      }));

    return {
      performers: performers.map((p) => ({
        title: p.title,
        objectType: p.objectType,
        vertexId: p.vertexId,
        symbolId: p.symbolId,
      })),
      activities,
      assignments: activities.map((a) => ({
        activity: a.title,
        responsible: (a.responsible ?? []).map((r) => r.title).filter(Boolean),
        applications: (a.applications ?? []).map((r) => r.title).filter(Boolean),
      })),
      swimlaneSettings: flow.swimlaneSettings,
      methodologyNotes: [
        "Performers are roles, positions, organisations or stakeholders linked via RACI_RESPONSIBLE (or similar).",
        "Applications are linked via IS_USED_BY (or similar).",
      ],
    };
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

  private normTitle(s: string): string {
    return s
      .toLowerCase()
      .replace(/[\u00AC\u00AD]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /**
   * Canonical scope of a detail process model: its process chevron + FLOW inputs/outputs.
   * Overview maps must reuse these same BO symbols — never invent overview-only I/O.
   */
  async getDetailProcessScope(args: { repositoryId: string; modelId: string }): Promise<{
    modelId: string;
    processTitle: string;
    processSymbolId?: string;
    inputs: Array<{ title: string; symbolId?: string }>;
    /** Primary (main-path) outputs — use for overview spine / handoffs. */
    outputs: Array<{ title: string; symbolId?: string }>;
    /** Branch/side terminal BOs — optional stacked extras, not handoff spine. */
    secondaryOutputs: Array<{ title: string; symbolId?: string }>;
    rule: string;
    methodologyNotes: string[];
    nextSuggestedTools: string[];
  }> {
    // Scope only needs FLOW I/O — skip full describe_process narrative.
    const flow = await this.getFlow(args);
    const scoped = scopeFromFlow(args.modelId, flow);
    const { processTitle, inputs, outputs, secondaryOutputs } = scoped;

    return {
      ...scoped,
      rule:
        "On an overview, this process chevron MUST have the same primary input(s) and output(s) " +
        "as listed here (same symbol UUID). secondaryOutputs are branch terminals — stack, do not use as handoffs.",
      methodologyNotes: [
        "Detail scope defines overview scope — overview is composition, not a new value stream.",
        `Process "${processTitle}": inputs=[${inputs.map((i) => i.title).join(", ") || "—"}]; ` +
          `outputs(primary)=[${outputs.map((o) => o.title).join(", ") || "—"}]` +
          (secondaryOutputs.length
            ? `; secondaryOutputs=[${secondaryOutputs.map((o) => o.title).join(", ")}]`
            : "") +
          ".",
        "Prefer create_process_map(detailModelIds=…) so BO chain is derived from these scopes.",
      ],
      nextSuggestedTools: [
        "get_detail_process_scope",
        "propose_process_map_from_models",
        "create_process_map",
        "validate_process_map_bridges",
      ],
    };
  }

  private matchBo(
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

  /**
   * Build overview chain solely from detail scopes (process order + BO handoffs).
   * Prefer this over agents inventing business object titles.
   */
  async buildProcessMapChainFromDetails(args: {
    repositoryId: string;
    modelIds: string[];
    /** Keep this order; default = greedy by shared BO. */
    preserveOrder?: boolean;
  }): Promise<{
    chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
      confidence: "high" | "medium" | "low";
      note?: string;
      source?: string;
    }>;
    scopes: Array<Awaited<ReturnType<ProcessReader["getDetailProcessScope"]>>>;
    uncertainLinks: string[];
    readyForCreate: boolean;
  }> {
    const scopes = await mapWithConcurrency(args.modelIds, USAGE_SCAN_CONCURRENCY, (modelId) =>
      this.getDetailProcessScope({
        repositoryId: args.repositoryId,
        modelId,
      }),
    );

    let ordered = [...scopes];
    if (!args.preserveOrder) {
      const remaining = [...scopes];
      ordered = [];
      const produced = new Set<string>();
      while (remaining.length) {
        let idx = remaining.findIndex((m) =>
          m.inputs.every(
            (i) =>
              !remaining.some(
                (o) =>
                  o !== m &&
                  o.outputs.some((out) => this.normTitle(out.title) === this.normTitle(i.title)),
              ),
          ),
        );
        if (idx < 0) {
          idx = remaining.findIndex((m) =>
            m.inputs.some((i) => produced.has(this.normTitle(i.title))),
          );
        }
        if (idx < 0) idx = 0;
        const next = remaining.splice(idx, 1)[0];
        ordered.push(next);
        for (const o of next.outputs) produced.add(this.normTitle(o.title));
      }
    }

    const chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
      confidence: "high" | "medium" | "low";
      note?: string;
      source?: string;
    }> = [];
    const uncertainLinks: string[] = [];

    for (let i = 0; i < ordered.length; i++) {
      const m = ordered[i];
      const prev = ordered[i - 1];
      const next = ordered[i + 1];

      if (i === 0) {
        if (m.inputs.length === 0) {
          uncertainLinks.push(
            `BLOCKING: detail "${m.processTitle}" (${m.modelId}) has no process input BO — fix detail before overview.`,
          );
        }
        // All leading inputs as consecutive BOs — layout stacks extras below primary
        for (let ii = 0; ii < m.inputs.length; ii++) {
          const lead = m.inputs[ii];
          chain.push({
            kind: "businessObject",
            title: lead.title,
            symbolId: lead.symbolId,
            confidence: lead.symbolId ? "high" : "medium",
            note:
              ii === 0
                ? "Primary leading input (spine)"
                : "Extra input — stack below primary, FLOW to process left",
            source: `detail:${m.modelId}:input`,
          });
        }
      } else if (prev) {
        const shared = m.inputs.find((inp) =>
          prev.outputs.some(
            (out) =>
              (inp.symbolId && out.symbolId && inp.symbolId === out.symbolId) ||
              this.normTitle(out.title) === this.normTitle(inp.title),
          ),
        );
        if (shared) {
          const fromPrev = prev.outputs.find(
            (out) =>
              (shared.symbolId && out.symbolId && shared.symbolId === out.symbolId) ||
              this.normTitle(out.title) === this.normTitle(shared.title),
          );
          chain.push({
            kind: "businessObject",
            title: shared.title,
            symbolId: shared.symbolId ?? fromPrev?.symbolId,
            confidence: "high",
            note: "Handoff = previous detail OUTPUT ∩ next detail INPUT",
            source: `detail:${prev.modelId}:output∩${m.modelId}:input`,
          });
        } else {
          uncertainLinks.push(
            `BLOCKING: "${prev.processTitle}" outputs [${prev.outputs.map((o) => o.title).join(", ")}] ` +
              `do not share a BO with "${m.processTitle}" inputs [${m.inputs.map((i) => i.title).join(", ")}]. ` +
              `Align detail scopes before building the overview.`,
          );
          chain.push({
            kind: "businessObject",
            title: `MISSING_SHARED_BO (${prev.processTitle} → ${m.processTitle})`,
            confidence: "low",
            note: "Do not create_process_map until details share the same BO symbol",
            source: "invalid",
          });
        }
      }

      chain.push({
        kind: "process",
        title: m.processTitle,
        symbolId: m.processSymbolId,
        detailModelId: m.modelId,
        confidence: m.processSymbolId ? "high" : "medium",
        source: `detail:${m.modelId}:process`,
      });

      if (!next) {
        if (m.outputs.length === 0) {
          uncertainLinks.push(
            `BLOCKING: detail "${m.processTitle}" (${m.modelId}) has no process output BO — fix detail before overview.`,
          );
        }
        for (let oi = 0; oi < m.outputs.length; oi++) {
          const trail = m.outputs[oi];
          chain.push({
            kind: "businessObject",
            title: trail.title,
            symbolId: trail.symbolId,
            confidence: trail.symbolId ? "high" : "medium",
            note:
              oi === 0
                ? "Primary trailing output (spine)"
                : "Extra output — stack below primary, FLOW from process right",
            source: `detail:${m.modelId}:output`,
          });
        }
      }
    }

    return {
      chain,
      scopes: ordered,
      uncertainLinks,
      readyForCreate: uncertainLinks.filter((u) => u.startsWith("BLOCKING:")).length === 0,
    };
  }

  /**
   * Lock overview chain BOs to detail scopes: keep process order/ids, replace all BO nodes.
   */
  async lockProcessMapChainToDetailScopes(args: {
    repositoryId: string;
    chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
    }>;
  }): Promise<{
    chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
      confidence?: string;
      note?: string;
      source?: string;
    }>;
    rewrote: boolean;
    uncertainLinks: string[];
    readyForCreate: boolean;
  }> {
    const processes = args.chain.filter(
      (n): n is typeof n & { detailModelId: string } =>
        n.kind === "process" && Boolean(n.detailModelId),
    );
    if (processes.length === 0) {
      return {
        chain: args.chain,
        rewrote: false,
        uncertainLinks: [],
        readyForCreate: true,
      };
    }
    const built = await this.buildProcessMapChainFromDetails({
      repositoryId: args.repositoryId,
      modelIds: processes.map((p) => p.detailModelId),
      preserveOrder: true,
    });
    // Prefer agent process titles/symbolIds when provided
    const locked = built.chain.map((node) => {
      if (node.kind !== "process" || !node.detailModelId) return node;
      const agent = processes.find((p) => p.detailModelId === node.detailModelId);
      if (!agent) return node;
      return {
        ...node,
        title: agent.title || node.title,
        symbolId: agent.symbolId ?? node.symbolId,
      };
    });
    return {
      chain: locked,
      rewrote: true,
      uncertainLinks: built.uncertainLinks,
      readyForCreate: built.readyForCreate,
    };
  }

  /**
   * Overview BO / per-process neighbors must match detail scopes (same symbols).
   */
  async validateProcessMapBoBridges(args: {
    repositoryId: string;
    chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
    }>;
  }): Promise<{
    ok: boolean;
    checks: Array<Record<string, unknown>>;
    errors: string[];
    methodologyNotes: string[];
  }> {
    const detailIds = [
      ...new Set(
        args.chain
          .filter(
            (n): n is typeof n & { detailModelId: string } =>
              n.kind === "process" && Boolean(n.detailModelId),
          )
          .map((n) => n.detailModelId),
      ),
    ];
    const cache = new Map(
      (
        await mapWithConcurrency(detailIds, USAGE_SCAN_CONCURRENCY, async (modelId) => {
          const scope = await this.getDetailProcessScope({
            repositoryId: args.repositoryId,
            modelId,
          });
          return [modelId, scope] as const;
        })
      ).map((pair) => pair),
    );
    const loadScope = async (modelId: string) => {
      const hit = cache.get(modelId);
      if (hit) return hit;
      const scope = await this.getDetailProcessScope({
        repositoryId: args.repositoryId,
        modelId,
      });
      cache.set(modelId, scope);
      return scope;
    };

    const checks: Array<Record<string, unknown>> = [];
    const errors: string[] = [];
    const chain = args.chain;

    // Per-process scope: left neighbor = detail input, right neighbor = detail output
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      if (node?.kind !== "process" || !node.detailModelId) continue;
      const scope = await loadScope(node.detailModelId);
      const left = chain[i - 1];
      const right = chain[i + 1];
      const leftBo =
        left?.kind === "businessObject"
          ? { title: left.title, symbolId: left.symbolId }
          : undefined;
      const rightBo =
        right?.kind === "businessObject"
          ? { title: right.title, symbolId: right.symbolId }
          : undefined;

      const inputOk = leftBo
        ? this.matchBo(leftBo, scope.inputs)
        : { hit: scope.inputs.length === 0, by: null as null };
      const outputOk = rightBo
        ? this.matchBo(rightBo, scope.outputs)
        : { hit: scope.outputs.length === 0, by: null as null };

      const ok = Boolean((!leftBo || inputOk.hit) && (!rightBo || outputOk.hit));
      checks.push({
        kind: "process-scope",
        processTitle: node.title,
        detailModelId: node.detailModelId,
        overviewInput: leftBo,
        overviewOutput: rightBo,
        detailInputs: scope.inputs,
        detailOutputs: scope.outputs,
        inputMatch: inputOk,
        outputMatch: outputOk,
        ok,
      });
      if (leftBo && !inputOk.hit) {
        errors.push(
          `SCOPE: overview input "${leftBo.title}" of process "${node.title}" ` +
            `is not an INPUT of detail ${node.detailModelId}. ` +
            `Detail inputs=[${scope.inputs.map((x) => x.title).join(", ")}]. ` +
            `Use get_detail_process_scope / create_process_map(detailModelIds).`,
        );
      }
      if (rightBo && !outputOk.hit) {
        errors.push(
          `SCOPE: overview output "${rightBo.title}" of process "${node.title}" ` +
            `is not an OUTPUT of detail ${node.detailModelId}. ` +
            `Detail outputs=[${scope.outputs.map((x) => x.title).join(", ")}]. ` +
            `Use get_detail_process_scope / create_process_map(detailModelIds).`,
        );
      }
      if (!leftBo && scope.inputs.length > 0) {
        errors.push(
          `SCOPE: process "${node.title}" has detail inputs [${scope.inputs.map((x) => x.title).join(", ")}] ` +
            `but no business object on its left on the overview.`,
        );
      }
      if (!rightBo && scope.outputs.length > 0) {
        errors.push(
          `SCOPE: process "${node.title}" has detail outputs [${scope.outputs.map((x) => x.title).join(", ")}] ` +
            `but no business object on its right on the overview.`,
        );
      }
    }

    // Handoff between two detailed processes
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      if (node?.kind !== "businessObject") continue;
      const prev = chain[i - 1];
      const next = chain[i + 1];
      const prevDetail = prev?.kind === "process" ? prev.detailModelId : undefined;
      const nextDetail = next?.kind === "process" ? next.detailModelId : undefined;

      if (prevDetail && nextDetail) {
        const prevIo = await loadScope(prevDetail);
        const nextIo = await loadScope(nextDetail);
        const matchSymbolId = (candidates: Array<{ symbolId?: string }>) =>
          node.symbolId && candidates.some((candidate) => candidate.symbolId === node.symbolId)
            ? { hit: true, by: "symbolId" as const }
            : { hit: false, by: null };
        const inPrevAsOutput = matchSymbolId(prevIo.outputs);
        const inNextAsInput = matchSymbolId(nextIo.inputs);
        const strictOk = inPrevAsOutput.hit && inNextAsInput.hit;
        checks.push({
          kind: "handoff",
          bridgeTitle: node.title,
          symbolId: node.symbolId,
          previousProcess: prev?.title,
          previousDetailModelId: prevDetail,
          nextProcess: next?.title,
          nextDetailModelId: nextDetail,
          inPreviousOutputs: inPrevAsOutput,
          inNextInputs: inNextAsInput,
          ok: strictOk,
        });
        if (!strictOk) {
          errors.push(
            `HANDOFF: cannot verify overview BO "${node.title}" between "${prev?.title}" and "${next?.title}" ` +
              `as OUTPUT of detail ${prevDetail} AND INPUT of detail ${nextDetail} with the same symbol UUID. ` +
              `Overview symbolId=${node.symbolId ?? "missing"}; ` +
              `prevOutputs=[${prevIo.outputs.map((o) => `${o.title} (${o.symbolId ?? "missing UUID"})`).join(", ")}]; ` +
              `nextInputs=[${nextIo.inputs.map((o) => `${o.title} (${o.symbolId ?? "missing UUID"})`).join(", ")}].`,
          );
        }
      }
    }

    return {
      ok: errors.length === 0,
      checks,
      errors,
      methodologyNotes: [
        "SCOPE RULE: each overview process has the same primary input(s)/output(s) as its breakdown detail model.",
        "HANDOFF RULE: BO between A and B = A's detail primary OUTPUT ∩ B's detail INPUT (same symbol UUID).",
        "secondaryOutputs (branch terminals) may be stacked under the process — they are not spine handoffs.",
        "Never invent overview-only business objects. Call get_detail_process_scope first, or create_process_map(detailModelIds).",
      ],
    };
  }

  /**
   * Propose a process-map chain from existing detail models by matching
   * shared business objects (output of A ≈ input of B). Review before create_process_map.
   */
  async proposeProcessMapFromModels(args: {
    repositoryId: string;
    modelIds: string[];
    title?: string;
  }): Promise<Record<string, unknown>> {
    const built = await this.buildProcessMapChainFromDetails({
      repositoryId: args.repositoryId,
      modelIds: args.modelIds,
      preserveOrder: false,
    });

    return {
      title: args.title ?? "Processöversikt",
      chain: built.chain,
      scopes: built.scopes.map((s) => ({
        modelId: s.modelId,
        processTitle: s.processTitle,
        processSymbolId: s.processSymbolId,
        inputs: s.inputs,
        outputs: s.outputs,
      })),
      models: built.scopes.map((s) => ({
        modelId: s.modelId,
        processTitle: s.processTitle,
        processSymbolId: s.processSymbolId,
        inputs: s.inputs.map((i) => i.title),
        outputs: s.outputs.map((o) => o.title),
      })),
      uncertainLinks: built.uncertainLinks,
      readyForCreate: built.readyForCreate,
      methodologyNotes: [
        "Chain BOs are derived from detail scopes — do not rename them on the overview.",
        "Prefer create_process_map with detailModelIds (same list) so the server locks BOs to these scopes.",
        "SCOPE: each process on the map must show the same inputs/outputs as get_detail_process_scope for its detail.",
        "Side loops are not inferred — add via sideLoops on create_process_map.",
      ],
      nextSuggestedTools: [
        "get_detail_process_scope",
        "validate_process_map_bridges",
        "create_process_map",
        "describe_process_map",
      ],
    };
  }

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
    for (let i = 0; i < unique.length; i += concurrency) {
      const chunk = unique.slice(i, i + concurrency);
      await Promise.all(
        chunk.map(async (symbolId) => {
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
        }),
      );
    }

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
    const page = await this.client.request<Page<SymbolView>>({
      path: "/api/v1/repositories/{repositoryId}/symbols",
      pathParams: { repositoryId: args.repositoryId },
      query: {
        startAt: args.startAt,
        maxResults: args.maxResults ?? (objectType && isGatewayAlias(objectType) ? "500" : "100"),
        projection: "ALL",
        ...(useTitleFilter && query
          ? { filter: toWildcardFilter(query), filterFields: "titles" }
          : {}),
      },
    });

    let symbols = page.data ?? [];
    if (objectType) {
      symbols = symbols.filter((s) => matchesObjectTypeFilter(s.objectType, objectType));
    }
    if (query && useTitleFilter) {
      symbols = symbols.filter((s) => titleMatches(s.titles, query));
    } else if (query) {
      symbols = symbols.filter((s) => titleMatches(s.titles, query));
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

    const usages: Array<Record<string, unknown>> = [];
    // Processes first, so that other kinds of model cannot push them out of the budget.
    const isProcess = (m: Record<string, unknown>) =>
      isProcessLike(m.modelType as string | undefined);
    const wanted = args.processOnly
      ? models.models.filter(isProcess)
      : [...models.models].sort((a, b) => Number(isProcess(b)) - Number(isProcess(a)));
    const modelList = wanted.slice(0, maxModels);
    const overBudget = modelList.length < wanted.length;
    let stoppedEarly = false;

    for (let i = 0; i < modelList.length; i += USAGE_SCAN_CONCURRENCY) {
      if (maxUsages !== undefined && usages.length >= maxUsages) {
        stoppedEarly = true;
        break;
      }
      const chunk = modelList.slice(i, i + USAGE_SCAN_CONCURRENCY);
      await Promise.all(
        chunk.map(async (model) => {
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
            responsibleForActivities: responsibleFor,
          });
        }),
      );
    }
    if (maxUsages !== undefined && usages.length > maxUsages) {
      usages.length = maxUsages;
      stoppedEarly = true;
    }

    const unread = models.totalKnown && !models.complete;
    const truncated = overBudget || stoppedEarly || unread;

    return {
      symbol: symbolMeta,
      usageCount: usages.length,
      enrich,
      scannedModels: modelList.length,
      modelsInRepository: models.models.length,
      // Only when it mattered: beside a smaller count it reads as models that were left out.
      ...(truncated ? { maxModels } : {}),
      truncated,
      ...(truncated
        ? { stoppedBy: stoppedEarly ? "maxUsages" : overBudget ? "budget" : "unreadModels" }
        : {}),
      modelScanComplete: models.complete && !truncated,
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
          : `All ${modelList.length} models were scanned.`,
      ],
      nextSuggestedTools: ["describe_model", "describe_role", "describe_process"],
    };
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
