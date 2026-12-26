import { mapWithConcurrency } from "../../util/concurrency.js";
import {
  BUSINESS_OBJECT_TYPES,
  isFlowBusinessObject,
  PROCESS_OBJECT_TYPES,
} from "../../util/model-type-sets.js";
import { processWarning, USAGE_SCAN_CONCURRENCY } from "./reader-base.js";
import { ReaderSymbols } from "./reader-symbols.js";
import { scopeFromFlow } from "./scope-from-flow.js";
import { normType } from "./vertex-utils.js";

/**
 * Process maps: description, detail scopes, chains and business-object bridges.
 */
export abstract class ReaderProcessMap extends ReaderSymbols {
  /**
   * Narrative for process maps / overviews (process chevrons + BO, not activities).
   */
  async describeProcessMap(args: {
    repositoryId: string;
    modelId: string;
    /** When true, treat multi-row processes with own I/O as peer tracks (not sideLoops). */
    peerRows?: boolean;
    /** A flow map drawn from handovers: compare each process with its own detail by title. */
    handovers?: boolean;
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
    const unreadBreakdownModels: string[] = [];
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
          // getBreakdowns already answers a 404 with an empty list; this is any other failure.
          unreadBreakdownModels.push(detailId);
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
      if (args.handovers) {
        const details = await mapWithConcurrency(
          detailModelIds,
          USAGE_SCAN_CONCURRENCY,
          async (modelId) => ({
            modelId,
            scope: await this.getDetailProcessScope({
              repositoryId: args.repositoryId,
              modelId,
            }),
          }),
        );
        for (const p of processes) {
          if (isCornerIcon(p)) continue;
          const detail = details.find(
            (d) =>
              (p.symbolId && d.scope.processSymbolId === p.symbolId) ||
              this.normTitle(d.scope.processTitle) === this.normTitle(p.title ?? ""),
          );
          if (!detail) {
            scopeViolations.push(`"${p.title}" has no detail model among detailModelIds.`);
            continue;
          }
          const titles = (items: typeof p.inputs) =>
            (items ?? [])
              .filter((x) => BUSINESS_OBJECT_TYPES.has(normType(x.objectType)))
              .map((x) => x.title ?? "");
          const inputs = titles(p.inputs);
          const outputs = titles(p.outputs);
          if (inputs.length || outputs.length) {
            if (!inputs.length || !outputs.length) {
              scopeViolations.push(`"${p.title}" takes part in the flow on one side only.`);
            }
            const takes = new Set(detail.scope.inputs.map((x) => this.normTitle(x.title)));
            const gives = new Set(
              [
                ...detail.scope.outputs,
                ...detail.scope.secondaryOutputs,
                ...detail.scope.passedOn,
              ].map((x) => this.normTitle(x.title)),
            );
            for (const title of inputs.filter((x) => !takes.has(this.normTitle(x)))) {
              scopeViolations.push(`"${title}" into "${p.title}" is not an input of its detail.`);
            }
            for (const title of outputs.filter((x) => !gives.has(this.normTitle(x)))) {
              scopeViolations.push(
                `"${title}" out of "${p.title}" is not an output of its detail.`,
              );
            }
          }
          scopeChecks.push({
            process: p.title,
            detailModelId: detail.modelId,
            mode: "handovers",
          });
        }
      } else if (inferPeerRows) {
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
                scope: null as Awaited<
                  ReturnType<ReaderProcessMap["getDetailProcessScope"]>
                > | null,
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
      if (
        !args.handovers &&
        (!compared || compared !== detailModelIds.length || compared !== scoped.length)
      )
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
      ...(unreadBreakdownModels.length > 0 ? { unreadBreakdownModels } : {}),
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

  /**
   * Canonical scope of a detail process model: its process chevron + FLOW inputs/outputs.
   * Overview maps must reuse these same BO symbols — never invent overview-only I/O.
   */
  async getDetailProcessScope(args: { repositoryId: string; modelId: string }): Promise<{
    modelId: string;
    processTitle: string;
    processSymbolId?: string;
    inputs: Array<{ title: string; titles?: string[]; symbolId?: string }>;
    /** Primary (main-path) outputs — use for overview spine / handoffs. */
    outputs: Array<{ title: string; titles?: string[]; symbolId?: string }>;
    /** Branch/side terminal BOs — optional stacked extras, not handoff spine. */
    secondaryOutputs: Array<{ title: string; titles?: string[]; symbolId?: string }>;
    /** Made inside the flow and used further on. */
    passedOn: Array<{ title: string; titles?: string[]; symbolId?: string }>;
    rule: string;
    methodologyNotes: string[];
    nextSuggestedTools: string[];
  }> {
    // Scope only needs FLOW I/O — skip full describe_process narrative.
    const flow = await this.getFlow({ ...args, includeDocuments: false, allTitles: true });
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
    scopes: Array<Awaited<ReturnType<ReaderProcessMap["getDetailProcessScope"]>>>;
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
}
