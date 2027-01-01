import { symbols } from "../../api/resources.js";
import type { FlowStep } from "../../api/types.js";
import {
  extractQuickdrawDistance,
  loadRepoConfiguration,
  titleFormChecks,
} from "../../methodology/rules-engine.js";
import {
  ACTIVITY_TYPES,
  BUSINESS_OBJECT_TYPES,
  DECISION_TYPES,
  isFlowBusinessObject,
  PROCESS_OBJECT_TYPES,
  RESPONSIBILITY_TYPES,
} from "../../util/model-type-sets.js";
import { duplicateObjectFindings } from "../duplicate-findings.js";
import { reviewProcessCanvas } from "../process-review.js";
import { withCorrections } from "../review-corrections.js";
import { checkTranslations, translationFindings } from "../translation-check.js";
import { processWarning } from "./reader-base.js";
import { ReaderProcessMap } from "./reader-process-map.js";
import { isProcessLike, normType } from "./vertex-utils.js";

/**
 * Processes: description, review and roles and responsibilities.
 */
export abstract class ReaderProcess extends ReaderProcessMap {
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
  private async duplicateFindings(repositoryId: string, steps: FlowStep[]) {
    try {
      const objects = await symbols.list(this.client, repositoryId);
      return await duplicateObjectFindings(steps, objects, async (symbolId) => {
        const found = await this.findSymbolUsage({ repositoryId, symbolId, maxUsages: 1 });
        return ((found.usages as unknown[]) ?? []).length > 0;
      });
    } catch {
      // The rest of the review stands; only say that this part was not read.
      return [
        {
          id: "duplicate-check-unread",
          severity: "info" as const,
          category: "methodology" as const,
          message: "The repository's objects could not be read, so duplicates were not checked.",
        },
      ];
    }
  }

  async reviewProcessModel(args: {
    repositoryId: string;
    modelId: string;
    detailModelIds?: string[];
    layoutMode?: "linear" | "parallelTracks" | "peerRows" | "threeBand" | "handovers" | "auto";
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
    // A main process map is a general model. Its core flow hands over between areas, whose own
    // models are grouped: there is no detail scope to compare it with. Management and support
    // stand in their bands without FLOW.
    const mainMap = String((loaded.model as Record<string, unknown>)?.modelType ?? "")
      .toUpperCase()
      .startsWith("GENERAL");
    const layoutMode =
      grouping || (mainMap && args.overviewKind === "flow")
        ? "threeBand"
        : (args.layoutMode ?? "auto");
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
    if (args.overviewKind === "flow" && !args.detailModelIds?.length && !mainMap) {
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
        handovers: layoutMode === "handovers",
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
      ...(await this.duplicateFindings(args.repositoryId, flow.steps)).map((f) => ({ ...f })),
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
        "translations covers the model title, the symbols on the canvas, edge labels and the descriptions of activities in every repository language. Linked documents are not included.",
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
  protected titleFormFindings(translations: {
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
  protected async processLikeFindings(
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
}
