import { mapWithConcurrency } from "../../util/concurrency.js";
import { coreBandStartX } from "./band-layout.js";
import { groupSpineNodes } from "./canvas-geometry.js";
import {
  MAP_LEFT_MARGIN,
  MIN_VERTEX_Y,
  PARALLEL_TRACK_GAP,
  SPINE_MID_Y,
  SPINE_START_X,
  THREE_BAND_GAP,
  WRITE_IO_CONCURRENCY,
} from "./constants.js";
import { layoutHandovers } from "./handover-layout.js";
import { WriterSatellites } from "./writer-satellites.js";

/**
 * Process maps: create_process_map with its peer-row and three-band layouts.
 */
/** Whether two names differ by one letter only. Short names are told apart. */
function oneLetterApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 12 || long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at++;
  return short.slice(long.length === short.length ? at + 1 : at) === long.slice(at + 1);
}

/** The object a stated name means: in any language, or else the only one a letter away. */
function statedObject<T extends { title: string; titles?: string[] }>(
  objects: T[],
  stated: string,
): T | undefined {
  const plain = (title: string) => title.trim().toLowerCase();
  const names = (o: T) => [o.title, ...(o.titles ?? [])].map(plain);
  const exact = objects.find((o) => names(o).includes(plain(stated)));
  if (exact) return exact;
  const near = objects.filter((o) => names(o).some((n) => oneLetterApart(n, plain(stated))));
  return near.length === 1 ? near[0] : undefined;
}

export abstract class WriterProcessMap extends WriterSatellites {
  /**
   * Create a process map / overview: BO ↔ process chevrons on FLOW,
   * optional side loops, optional breakdowns to detail models.
   */
  async createProcessMap(args: {
    repositoryId: string;
    languageId: string;
    title: string;
    /**
     * Preferred: ordered detail model UUIDs. Server builds the overview chain
     * (BO↔process) from each detail's inputs/outputs — agents must not invent BOs.
     */
    detailModelIds?: string[];
    /** Who hands what to whom. Draws every handover; other details stand beside without FLOW. */
    handovers?: Array<{
      fromDetailModelId: string;
      toDetailModelId: string;
      businessObject: string;
    }>;
    chain?: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
    }>;
    /**
     * When chain has detailModelId on processes, rewrite BO nodes from detail scopes
     * (default true). Prevents overview-only invented inputs/outputs.
     */
    lockBosToDetailScope?: boolean;
    sideLoops?: Array<{
      fromBoTitle: string;
      processTitle: string;
      symbolId?: string;
      detailModelId?: string;
      placement?: "below";
    }>;
    /**
     * Parallel variant tracks sharing a state BO (e.g. sales/delivery types).
     * Laid out as columns to the RIGHT of fromBo — not fan-out side loops.
     */
    parallelTracks?: Array<{
      fromBoTitle: string;
      label?: string;
      processes: Array<{
        processTitle: string;
        symbolId?: string;
        detailModelId?: string;
        outputBoTitle?: string;
        outputSymbolId?: string;
      }>;
    }>;
    /**
     * Layout mode. threeBand = L0-style: management (top, no FLOW) /
     * core spine (middle) / support (bottom, no FLOW).
     * coreProcessIds = peer L1 chevrons on the core band without FLOW (no shared BO).
     */
    layout?: {
      mode?: "linear" | "parallelTracks" | "threeBand" | "peerRows";
      managementProcessIds?: string[];
      coreDetailModelIds?: string[];
      coreProcessIds?: string[];
      supportProcessIds?: string[];
    };
    permissionGroup?: string;
    owner?: string;
    group?: string;
    modelId?: string;
  }) {
    let chain = args.chain ?? [];
    const lockNotes: string[] = [];

    const layoutMode = args.layout?.mode ?? "linear";
    let detailModelIds = args.detailModelIds;
    if (
      layoutMode === "threeBand" &&
      !detailModelIds?.length &&
      args.layout?.coreDetailModelIds?.length
    ) {
      detailModelIds = args.layout.coreDetailModelIds;
      lockNotes.push("threeBand: coreDetailModelIds used as detailModelIds for FLOW spine.");
    }

    if (args.handovers?.length) {
      if (!detailModelIds?.length) {
        throw new Error(
          "create_process_map with handovers requires detailModelIds (every process of the map).",
        );
      }
      return this.createHandoverMap({
        ...args,
        detailModelIds,
        handovers: args.handovers,
      });
    }

    const managementProcessIds = args.layout?.managementProcessIds ?? [];
    const supportProcessIds = args.layout?.supportProcessIds ?? [];
    const coreProcessIds = args.layout?.coreProcessIds ?? [];
    const bandOnlyIds = [...managementProcessIds, ...supportProcessIds, ...coreProcessIds];
    /**
     * L0 band append: place management/support/core-peer chevrons without FLOW and without
     * requiring a linear handoff chain between peers (Inera G-014 / loop3 friction).
     * Trigger: threeBand + existing modelId + band ids + no new core detailModelIds.
     * Accidental process-only `chain` is ignored (agents often pass support as chain).
     */
    if (
      layoutMode === "threeBand" &&
      args.modelId &&
      bandOnlyIds.length > 0 &&
      !detailModelIds?.length
    ) {
      const processOnlyChain =
        chain.length > 0 && chain.every((n) => n.kind === "process" || n.kind === "businessObject")
          ? chain.every((n) => n.kind === "process")
          : chain.length === 0;
      if (chain.length > 0 && !processOnlyChain) {
        throw new Error(
          "create_process_map threeBand band-append: omit chain (or pass only process stubs). " +
            "Place ledning/stöd via layout.managementProcessIds / supportProcessIds; peer L1 on core via coreProcessIds — no FLOW, no shared BO required. " +
            "Linear FLOW spine uses coreDetailModelIds / detailModelIds on create (not on band-only append).",
        );
      }
      if (chain.length > 0 && processOnlyChain) {
        lockNotes.push(
          "threeBand band-append: ignored process-only chain; using management/support/coreProcessIds only (no FLOW).",
        );
      }
      return this.appendThreeBandBands({
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        languageId: args.languageId,
        owner: args.owner,
        group: args.group,
        managementProcessIds,
        supportProcessIds,
        coreProcessIds,
        lockNotes,
      });
    }

    /**
     * threeBand create with only peer coreProcessIds (no linear handoff spine):
     * place core-band chevrons without FLOW + optional management/support bands.
     */
    if (
      layoutMode === "threeBand" &&
      !args.modelId &&
      coreProcessIds.length > 0 &&
      !detailModelIds?.length &&
      chain.length === 0
    ) {
      const created = await this.createProcessModel({
        repositoryId: args.repositoryId,
        title: args.title,
        languageId: args.languageId,
        modelType: "process",
        permissionGroup: args.permissionGroup,
        owner: args.owner,
        group: args.group,
      });
      const modelId =
        (created.data as { uuid?: string })?.uuid ??
        (created.data as { model?: { uuid?: string } })?.model?.uuid;
      if (!modelId) {
        throw new Error(
          "create_process_map: could not resolve modelId for threeBand coreProcessIds.",
        );
      }
      try {
        return await this.appendThreeBandBands({
          repositoryId: args.repositoryId,
          modelId,
          languageId: args.languageId,
          owner: args.owner,
          group: args.group,
          managementProcessIds,
          supportProcessIds,
          coreProcessIds,
          lockNotes: [
            ...lockNotes,
            "threeBand: created with coreProcessIds only (peer chevrons without FLOW; no linear handoff spine).",
          ],
        });
      } catch (err) {
        return this.rollbackCreatedModel(args.repositoryId, modelId, err);
      }
    }

    // peerRows: independent rows from each detail scope — no shared BO between peers
    if (layoutMode === "peerRows") {
      if (!detailModelIds?.length) {
        throw new Error(
          "create_process_map layout.mode=peerRows requires detailModelIds (one detail per row).",
        );
      }
      let modelId = args.modelId;
      const appending = Boolean(args.modelId);
      let createdThisCall = false;
      if (!modelId) {
        const created = await this.createProcessModel({
          repositoryId: args.repositoryId,
          title: args.title,
          languageId: args.languageId,
          modelType: "process",
          permissionGroup: args.permissionGroup,
          owner: args.owner,
          group: args.group,
        });
        modelId =
          (created.data as { uuid?: string })?.uuid ??
          (created.data as { model?: { uuid?: string } })?.model?.uuid;
        if (!modelId) {
          throw new Error(
            "create_process_map: could not resolve modelId; pass modelId explicitly.",
          );
        }
        createdThisCall = true;
      }
      try {
        return await this.populatePeerRowsProcessMap({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          modelId,
          title: args.title,
          detailModelIds,
          appending,
          owner: args.owner,
          group: args.group,
        });
      } catch (err) {
        if (createdThisCall) {
          return this.rollbackCreatedModel(args.repositoryId, modelId, err);
        }
        throw err;
      }
    }

    if (detailModelIds?.length) {
      const built = await this.reader.buildProcessMapChainFromDetails({
        repositoryId: args.repositoryId,
        modelIds: detailModelIds,
        preserveOrder: true,
      });
      if (!built.readyForCreate) {
        throw new Error(
          `create_process_map blocked — cannot derive overview from detail scopes:\n` +
            built.uncertainLinks.join("\n") +
            `\nIf peers have distinct inputs (no shared BO), use layout: { mode: "peerRows" } with the same detailModelIds.` +
            (layoutMode === "threeBand"
              ? `\nL0 tip: put only a linear core on coreDetailModelIds (shared BO handoffs); place peer L1/areas on layout.coreProcessIds (core-band chevrons without FLOW); ledning/stöd via managementProcessIds/supportProcessIds (which band: get_methodology main-process-map).`
              : ""),
        );
      }
      chain = built.chain.map((n) => ({
        kind: n.kind,
        title: n.title,
        symbolId: n.symbolId,
        detailModelId: n.detailModelId,
      }));
      lockNotes.push(
        "Chain derived from detailModelIds (BO titles/symbolIds locked to detail scopes).",
      );
    } else if (
      chain.some((n) => n.kind === "process" && n.detailModelId) &&
      args.lockBosToDetailScope !== false
    ) {
      const locked = await this.reader.lockProcessMapChainToDetailScopes({
        repositoryId: args.repositoryId,
        chain,
      });
      if (!locked.readyForCreate) {
        throw new Error(
          `create_process_map blocked — detail scopes do not form a valid handoff chain:\n` +
            locked.uncertainLinks.join("\n"),
        );
      }
      if (locked.rewrote) {
        chain = locked.chain.map((n) => ({
          kind: n.kind,
          title: n.title,
          symbolId: n.symbolId,
          detailModelId: n.detailModelId,
        }));
        lockNotes.push(
          "Business objects on the chain were replaced with detail-scope inputs/outputs (lockBosToDetailScope).",
        );
      }
    }

    if (chain.length === 0) {
      throw new Error("create_process_map requires detailModelIds or a non-empty chain.");
    }

    const hasDetailLinks = chain.some((n) => n.kind === "process" && n.detailModelId);
    const bridgeValidation = hasDetailLinks
      ? await this.reader.validateProcessMapBoBridges({
          repositoryId: args.repositoryId,
          chain,
        })
      : { ok: true, checks: [], errors: [] as string[] };
    if (!bridgeValidation.ok) {
      throw new Error(
        `create_process_map blocked — overview process scope must match detail I/O:\n` +
          bridgeValidation.errors.join("\n"),
      );
    }

    let modelId = args.modelId;
    const appending = Boolean(args.modelId);
    let createdThisCall = false;
    if (!modelId) {
      const created = await this.createProcessModel({
        repositoryId: args.repositoryId,
        title: args.title,
        languageId: args.languageId,
        modelType: "process",
        permissionGroup: args.permissionGroup,
        owner: args.owner,
        group: args.group,
      });
      modelId =
        (created.data as { uuid?: string })?.uuid ??
        (created.data as { model?: { uuid?: string } })?.model?.uuid;
      if (!modelId) {
        throw new Error("create_process_map: could not resolve modelId; pass modelId explicitly.");
      }
      createdThisCall = true;
    }

    try {
      return await this.populateProcessMapCanvas({
        ...args,
        modelId,
        appending,
        chain,
        bridgeValidation,
        lockNotes,
        layout: args.layout,
      });
    } catch (err) {
      if (createdThisCall) {
        return this.rollbackCreatedModel(args.repositoryId, modelId, err);
      }
      throw err;
    }
  }

  /**
   * A flow map from stated handovers. Each business object must be what the sending detail model
   * gives out and what the receiving one takes in: the same symbol in both.
   */
  protected async createHandoverMap(args: {
    repositoryId: string;
    languageId: string;
    title: string;
    detailModelIds: string[];
    handovers: Array<{
      fromDetailModelId: string;
      toDetailModelId: string;
      businessObject: string;
    }>;
    permissionGroup?: string;
    owner?: string;
    group?: string;
    /** An empty model to draw in; without it one is created. */
    modelId?: string;
  }) {
    if (args.modelId) {
      const canvas = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: { repositoryId: args.repositoryId, modelId: args.modelId },
      })) as { vertices?: unknown[] };
      if (canvas.vertices?.length) {
        throw new Error(
          `create_process_map with handovers draws in an empty model, and ${args.modelId} already has symbols. Nothing was written to 2c8. Correct the map with the tools for existing models.`,
        );
      }
    }
    const ids = [...new Set(args.detailModelIds)];
    const scopes = new Map(
      await mapWithConcurrency(ids, WRITE_IO_CONCURRENCY, async (modelId) => {
        const scope = await this.reader.getDetailProcessScope({
          repositoryId: args.repositoryId,
          modelId,
        });
        return [modelId, scope] as const;
      }),
    );
    const symbols = new Map<string, { title: string; symbolId?: string }>();
    // The models are what exists: a stated handover they do not hold is left out and reported.
    const leftOut: string[] = [];
    const handovers = args.handovers.flatMap((h) => {
      const sender = scopes.get(h.fromDetailModelId);
      const receiver = scopes.get(h.toDetailModelId);
      if (!sender || !receiver) {
        throw new Error(
          `create_process_map: "${h.businessObject}" — both ends of a handover must be among detailModelIds. Nothing was written to 2c8.`,
        );
      }
      const given = statedObject(
        [...sender.outputs, ...sender.secondaryOutputs, ...sender.passedOn],
        h.businessObject,
      );
      const taken = statedObject(receiver.inputs, h.businessObject);
      const why = !given
        ? `is not an output of "${sender.processTitle}"`
        : !taken
          ? `is not an input of "${receiver.processTitle}"`
          : given.symbolId && taken.symbolId && given.symbolId !== taken.symbolId
            ? `is one symbol in "${sender.processTitle}" and another in "${receiver.processTitle}"`
            : undefined;
      if (!given || why) {
        leftOut.push(`"${h.businessObject}" ${why}.`);
        return [];
      }
      symbols.set(given.title, { title: given.title, symbolId: given.symbolId ?? taken?.symbolId });
      return [{ from: h.fromDetailModelId, to: h.toDetailModelId, object: given.title }];
    });

    // The first input and output of a process that hands over nothing on that side.
    const end = (found?: { title: string; symbolId?: string }) => {
      if (!found) return undefined;
      if (!symbols.has(found.title)) symbols.set(found.title, found);
      return found.title;
    };
    const layout = layoutHandovers(
      ids.map((id) => {
        const scope = scopes.get(id)!;
        const receives = handovers.some((h) => h.to === id);
        const sends = handovers.some((h) => h.from === id);
        const takesPart = receives || sends;
        return {
          id,
          input: takesPart && !receives ? end(scope.inputs[0]) : undefined,
          output: takesPart && !sends ? end(scope.outputs[0]) : undefined,
        };
      }),
      handovers,
    );

    let modelId = args.modelId;
    if (!modelId) {
      const created = await this.createProcessModel({
        repositoryId: args.repositoryId,
        title: args.title,
        languageId: args.languageId,
        modelType: "process",
        permissionGroup: args.permissionGroup,
        owner: args.owner,
        group: args.group,
      });
      modelId =
        (created.data as { uuid?: string })?.uuid ??
        (created.data as { model?: { uuid?: string } })?.model?.uuid;
      if (!modelId) {
        throw new Error("create_process_map: could not resolve modelId; pass modelId explicitly.");
      }
    }

    try {
      const repoConfig = await this.getRepoConfig(args.repositoryId);
      const { distance } = this.layoutGaps(repoConfig);
      const boSize = this.sizeFor(repoConfig, "businessObject");
      const procSize = this.sizeFor(repoConfig, "process");
      const gap = Math.max(distance.right, distance.left, 40);
      const rowStep = Math.max(boSize.height, procSize.height) + Math.max(distance.bottom, 50);
      const firstColumn = Math.min(...layout.nodes.map((n) => n.column));
      const symbolCache = new Map<string, string>();
      const reserved: Array<{
        x: number;
        y: number;
        width: number;
        height: number;
      }> = [];
      const vertices = new Map<string, string>();
      const placed: Array<Record<string, unknown>> = [];

      // Columns alternate between business objects (even) and processes (odd), each as wide
      // as what it holds.
      const left = (column: number) => {
        let x = SPINE_START_X;
        for (let at = firstColumn; at < column; at++) {
          x += (at % 2 ? procSize.width : boSize.width) + gap;
        }
        return Math.round(x);
      };

      for (const node of layout.nodes) {
        const scope = node.kind === "process" ? scopes.get(node.ref)! : undefined;
        const title = scope?.processTitle ?? node.ref;
        const size = scope ? procSize : boSize;
        const symbolId =
          (scope ? scope.processSymbolId : symbols.get(node.ref)?.symbolId) ??
          (await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title,
            objectType: node.kind,
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          }));
        const x = left(node.column);
        const y = Math.round(SPINE_MID_Y + node.row * rowStep - size.height / 2);
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId,
          symbolId,
          languageId: args.languageId,
          title,
          objectType: node.kind,
          x,
          y,
          width: size.width,
          height: size.height,
          reserved,
        });
        vertices.set(node.key, String(vertex.uuid));
        placed.push({
          title,
          kind: node.kind,
          symbolId,
          vertexId: String(vertex.uuid),
          x,
          y,
        });
      }
      for (const edge of layout.edges) {
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId,
          fromVertexId: vertices.get(edge.from)!,
          toVertexId: vertices.get(edge.to)!,
          edgeType: "flow",
          languageId: args.languageId,
        });
      }
      const breakdowns: unknown[] = [];
      for (const detailModelId of ids) {
        const node = placed.find(
          (p) => p.kind === "process" && p.title === scopes.get(detailModelId)!.processTitle,
        );
        if (!node) continue;
        const linked = await this.linkBreakdown({
          repositoryId: args.repositoryId,
          detailModelId,
          overviewSymbolId: String(node.symbolId),
        });
        breakdowns.push({
          detailModelId,
          overviewSymbolId: node.symbolId,
          result: linked.data,
        });
      }

      return {
        data: {
          modelId,
          title: args.title,
          layoutMode: "handovers",
          handoverCount: handovers.length,
          leftOut,
          beside: layout.beside.map((id) => scopes.get(id)!.processTitle),
          placed,
          edgeCount: layout.edges.length,
          breakdowns,
        },
        methodologyNotes: [
          "Each handover is one business object with FLOW out of the process that creates it and into the one that receives it. Processes in no handover stand beside the map without FLOW.",
          "Call review_process_model with overviewKind flow, layoutMode handovers and detailModelIds.",
          ...(leftOut.length
            ? [
                `Left out, as the detail models do not hold them: ${leftOut.join(" ")} The map is right as drawn: report these in the delivery, do not ask the user and do not change the models.`,
              ]
            : []),
        ],
        nextSuggestedTools: ["review_process_model", "describe_process_map"],
      };
    } catch (err) {
      // A model that was given is the caller's and is left.
      if (args.modelId) throw err;
      return this.rollbackCreatedModel(args.repositoryId, modelId, err);
    }
  }

  /**
   * Peer multi-row overview: one independent FLOW row per detail (own I/O).
   * No shared BO required between rows — solves MISSING_SHARED_BO for SAL/FIN/PEO/IT peers.
   * Gold spacing: BO x≈50 / process x≈100 / out ≈220 when gapX≈32 (TechSeed Sales template).
   */
  protected async populatePeerRowsProcessMap(args: {
    repositoryId: string;
    languageId: string;
    modelId: string;
    title: string;
    detailModelIds: string[];
    appending: boolean;
    owner?: string;
    group?: string;
  }) {
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const { distance } = this.layoutGaps(repoConfig);
    const gapX = Math.max(distance.right, distance.left, 32);
    const rowGap = 140;
    const symbolCache = new Map<string, string>();
    const reserved: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    const placed: Array<Record<string, unknown>> = [];
    const breakdowns: unknown[] = [];

    let spineMidY = SPINE_MID_Y;
    if (args.appending) {
      const canvas = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: { repositoryId: args.repositoryId, modelId: args.modelId },
      })) as { vertices?: Array<{ y?: number; height?: number }> };
      let maxBottom = 0;
      for (const v of canvas.vertices ?? []) {
        maxBottom = Math.max(maxBottom, (v.y ?? 0) + (v.height ?? 0));
      }
      if ((canvas.vertices?.length ?? 0) > 0) {
        spineMidY = Math.round(maxBottom + rowGap);
      }
    }

    const boSize = this.sizeFor(repoConfig, "businessObject");
    const procSize = this.sizeFor(repoConfig, "process");

    const peerScopes = await mapWithConcurrency(
      args.detailModelIds,
      WRITE_IO_CONCURRENCY,
      async (detailModelId) => ({
        detailModelId,
        scope: await this.reader.getDetailProcessScope({
          repositoryId: args.repositoryId,
          modelId: detailModelId,
        }),
      }),
    );
    for (let ri = 0; ri < peerScopes.length; ri++) {
      const { detailModelId, scope } = peerScopes[ri];
      const rowMidY = spineMidY + ri * rowGap;
      let cursorX = SPINE_START_X;
      let prevVertexId: string | null = null;

      const placeBo = async (title: string, symbolId?: string) => {
        const sid =
          symbolId ??
          (await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title,
            objectType: "businessObject",
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          }));
        const y = Math.round(rowMidY - boSize.height / 2);
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          symbolId: sid,
          languageId: args.languageId,
          title,
          objectType: "businessObject",
          x: cursorX,
          y,
          width: boSize.width,
          height: boSize.height,
          reserved,
          spineAlign: true,
        });
        const vid = String(vertex.uuid);
        if (prevVertexId) {
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId: args.modelId,
            fromVertexId: prevVertexId,
            toVertexId: vid,
            edgeType: "flow",
            languageId: args.languageId,
          });
        }
        placed.push({
          title,
          kind: "businessObject",
          symbolId: sid,
          vertexId: vid,
          x: vertex.x ?? cursorX,
          y: vertex.y ?? y,
          detailModelId,
          row: ri,
        });
        cursorX = Math.round((vertex.x ?? cursorX) + boSize.width + gapX);
        prevVertexId = vid;
        return vid;
      };

      if (!scope.inputs.length || !scope.outputs.length) {
        throw new Error(
          `peerRows: detail ${detailModelId} ("${scope.processTitle}") missing primary input or output — fix the detail model first.`,
        );
      }
      const inputs = scope.inputs;
      // Primary input on spine; extras stacked below same X after primary placed
      const primaryIn = inputs[0];
      await placeBo(primaryIn.title, primaryIn.symbolId);
      const primaryInX = cursorX - gapX - boSize.width;
      for (let ii = 1; ii < inputs.length; ii++) {
        const extra = inputs[ii];
        const sid =
          extra.symbolId ??
          (await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title: extra.title,
            objectType: "businessObject",
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          }));
        const y = Math.round(
          rowMidY + boSize.height / 2 + distance.bottom + (ii - 1) * (boSize.height + 12),
        );
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          symbolId: sid,
          languageId: args.languageId,
          title: extra.title,
          objectType: "businessObject",
          x: primaryInX,
          y,
          width: boSize.width,
          height: boSize.height,
          reserved,
        });
        const vid = String(vertex.uuid);
        // Extra inputs FLOW into process left — edge added after process placed
        placed.push({
          title: extra.title,
          kind: "businessObject",
          symbolId: sid,
          vertexId: vid,
          stackedInput: true,
          row: ri,
          _pendingInputEdge: vid,
        });
      }

      const procSymbol =
        scope.processSymbolId ??
        (await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: scope.processTitle,
          objectType: "process",
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        }));
      const procY = Math.round(rowMidY - procSize.height / 2);
      const procVertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        symbolId: procSymbol,
        languageId: args.languageId,
        title: scope.processTitle,
        objectType: "process",
        x: cursorX,
        y: procY,
        width: procSize.width,
        height: procSize.height,
        reserved,
        spineAlign: true,
      });
      const procVid = String(procVertex.uuid);
      if (prevVertexId) {
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          fromVertexId: prevVertexId,
          toVertexId: procVid,
          edgeType: "flow",
          languageId: args.languageId,
        });
      }
      for (const p of placed) {
        const pending = (p as { _pendingInputEdge?: string })._pendingInputEdge;
        if (pending && (p as { row?: number }).row === ri) {
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId: args.modelId,
            fromVertexId: pending,
            toVertexId: procVid,
            edgeType: "flow",
            languageId: args.languageId,
          });
          delete (p as { _pendingInputEdge?: string })._pendingInputEdge;
        }
      }
      placed.push({
        title: scope.processTitle,
        kind: "process",
        symbolId: procSymbol,
        vertexId: procVid,
        detailModelId,
        row: ri,
      });
      const bd = await this.linkBreakdown({
        repositoryId: args.repositoryId,
        detailModelId,
        overviewSymbolId: procSymbol,
      });
      breakdowns.push({
        detailModelId,
        overviewSymbolId: procSymbol,
        result: bd.data,
      });
      cursorX = Math.round((procVertex.x ?? cursorX) + procSize.width + gapX);
      prevVertexId = procVid;

      const outputs = scope.outputs;
      const primaryOut = outputs[0];
      await placeBo(primaryOut.title, primaryOut.symbolId);
      for (let oi = 1; oi < outputs.length; oi++) {
        const extra = outputs[oi];
        const sid =
          extra.symbolId ??
          (await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title: extra.title,
            objectType: "businessObject",
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          }));
        const outX = cursorX - gapX - boSize.width;
        const y = Math.round(
          rowMidY + boSize.height / 2 + distance.bottom + (oi - 1) * (boSize.height + 12),
        );
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          symbolId: sid,
          languageId: args.languageId,
          title: extra.title,
          objectType: "businessObject",
          x: outX,
          y,
          width: boSize.width,
          height: boSize.height,
          reserved,
        });
        const vid = String(vertex.uuid);
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          fromVertexId: procVid,
          toVertexId: vid,
          edgeType: "flow",
          languageId: args.languageId,
        });
        placed.push({
          title: extra.title,
          kind: "businessObject",
          symbolId: sid,
          vertexId: vid,
          stackedOutput: true,
          row: ri,
        });
      }
    }

    return {
      data: {
        modelId: args.modelId,
        title: args.title,
        layoutMode: "peerRows",
        rowCount: args.detailModelIds.length,
        placedCount: placed.length,
        breakdownCount: breakdowns.length,
        placed,
        breakdowns,
      },
      methodologyNotes: [
        "peerRows: each detail gets its own FLOW row (input BO → process → output BO) without requiring a shared handoff BO between peers.",
        "Prefer this over inventing overview-only bridge BOs when peers have distinct inputs (Sales MSP/CV, Finance streams, …).",
        "Call review_process_model with layoutMode=peerRows and detailModelIds.",
      ],
      nextSuggestedTools: [
        "describe_process_map",
        "review_process_model",
        "get_navigation_tree",
        "verify_handoffs",
      ],
    };
  }

  protected async populateProcessMapCanvas(args: {
    repositoryId: string;
    title: string;
    languageId: string;
    modelId: string;
    appending: boolean;
    permissionGroup?: string;
    owner?: string;
    group?: string;
    chain: Array<{
      kind: "businessObject" | "process";
      title: string;
      symbolId?: string;
      detailModelId?: string;
      objectType?: string;
    }>;
    bridgeValidation: {
      ok: boolean;
      checks: Array<Record<string, unknown>>;
      errors: string[];
    };
    lockNotes: string[];
    sideLoops?: Array<{
      fromBoTitle: string;
      processTitle: string;
      symbolId?: string;
      detailModelId?: string;
    }>;
    parallelTracks?: Array<{
      fromBoTitle: string;
      label?: string;
      processes: Array<{
        processTitle: string;
        symbolId?: string;
        detailModelId?: string;
        outputBoTitle?: string;
        outputSymbolId?: string;
      }>;
    }>;
    layout?: {
      mode?: "linear" | "parallelTracks" | "threeBand" | "peerRows";
      managementProcessIds?: string[];
      coreDetailModelIds?: string[];
      coreProcessIds?: string[];
      supportProcessIds?: string[];
    };
  }) {
    const modelId = args.modelId;
    const chain = args.chain;
    const bridgeValidation = args.bridgeValidation;
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const { distance } = this.layoutGaps(repoConfig);
    const gapX = Math.max(distance.right, distance.left, 40);
    const gapY = Math.max(distance.bottom, 30);
    const rowGap = 140;
    const symbolCache = new Map<string, string>();
    const reserved: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];

    // Keep BO + process on one midline; when appending, start a new row below
    // existing content instead of colliding with the first spine.
    let spineMidY = SPINE_MID_Y;
    if (args.appending) {
      const canvas = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId,
        },
      })) as {
        vertices?: Array<{
          x?: number;
          y?: number;
          width?: number;
          height?: number;
        }>;
      };
      let maxBottom = 0;
      for (const v of canvas.vertices ?? []) {
        const bottom = (v.y ?? 0) + (v.height ?? 0);
        if (bottom > maxBottom) maxBottom = bottom;
      }
      if ((canvas.vertices?.length ?? 0) > 0) {
        spineMidY = Math.round(maxBottom + rowGap);
      }
    }
    // threeBand places management above the spine; raise midline so y >= MIN_VERTEX_Y.
    if (args.layout?.mode === "threeBand") {
      const procH = this.sizeFor(repoConfig, "process").height;
      const minSpineMidY = MIN_VERTEX_Y + THREE_BAND_GAP + Math.ceil(procH / 2);
      if (spineMidY < minSpineMidY) {
        spineMidY = minSpineMidY;
      }
    }

    const placed: Array<{
      title: string;
      kind: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      detailModelId?: string;
    }> = [];
    const breakdowns: unknown[] = [];

    type SpineNode = {
      vertexId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      kind: string;
      title: string;
      symbolId?: string;
      detailModelId?: string;
    };

    let prevSpine: SpineNode | null = null;
    /** primary BO vertexId → stacked extra BO vertexIds */
    const stackedUnder = new Map<string, string[]>();
    const spineGroups = groupSpineNodes(chain);

    const placeOneBo = async (
      node: (typeof chain)[number],
      x: number,
      y: number,
      onSpine: boolean,
    ): Promise<SpineNode> => {
      const size = this.sizeFor(repoConfig, "businessObject");
      const symbolId =
        node.symbolId ??
        (await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: node.title,
          objectType: "businessObject",
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        }));
      const vertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId,
        symbolId,
        languageId: args.languageId,
        title: node.title,
        objectType: "businessObject",
        x,
        y,
        width: size.width,
        height: size.height,
        reserved,
        spineAlign: onSpine,
      });
      const usedX = vertex.x ?? x;
      const usedY = vertex.y ?? y;
      const entry: SpineNode = {
        title: node.title,
        kind: "businessObject",
        symbolId,
        vertexId: String(vertex.uuid),
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
      };
      placed.push({
        title: entry.title,
        kind: entry.kind,
        objectType: "businessObject",
        symbolId,
        vertexId: entry.vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        detailModelId: node.detailModelId,
      });
      return entry;
    };

    for (let gi = 0; gi < spineGroups.length; gi++) {
      const group = spineGroups[gi];
      const prevIsProcess = prevSpine?.kind === "process";

      if (group.type === "bo-group") {
        const primaryNode = group.items[0];
        const boSize = this.sizeFor(repoConfig, "businessObject");
        const placeX = prevSpine ? Math.round(prevSpine.x + prevSpine.width + gapX) : SPINE_START_X;
        const placeY = Math.round(spineMidY - boSize.height / 2);
        const primary = await placeOneBo(primaryNode, placeX, placeY, true);

        if (prevIsProcess && prevSpine) {
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: prevSpine.vertexId,
            toVertexId: primary.vertexId,
            edgeType: "flow",
            languageId: args.languageId,
          });
        }

        const stackedIds: string[] = [];
        for (let si = 1; si < group.items.length; si++) {
          const extra = group.items[si];
          const sx = primary.x;
          const sy = Math.round(
            primary.y + primary.height + gapY + (si - 1) * (boSize.height + gapY),
          );
          const stackedBo = await placeOneBo(extra, sx, sy, false);
          stackedIds.push(stackedBo.vertexId);
          if (prevIsProcess && prevSpine) {
            // Extra outputs: leave process RIGHT → stacked BO
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId,
              fromVertexId: prevSpine.vertexId,
              toVertexId: stackedBo.vertexId,
              edgeType: "flow",
              languageId: args.languageId,
            });
          }
        }
        stackedUnder.set(primary.vertexId, stackedIds);
        prevSpine = primary;
        continue;
      }

      const node = group.item;
      const objectType = node.kind === "process" ? "process" : "businessObject";
      const size = this.sizeFor(repoConfig, objectType);
      const symbolId =
        node.symbolId ??
        (await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: node.title,
          objectType,
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        }));
      const placeX: number = prevSpine
        ? Math.round(prevSpine.x + prevSpine.width + gapX)
        : SPINE_START_X;
      const placeY: number = Math.round(spineMidY - size.height / 2);
      const vertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId,
        symbolId,
        languageId: args.languageId,
        title: node.title,
        objectType,
        x: placeX,
        y: placeY,
        width: size.width,
        height: size.height,
        reserved,
        spineAlign: true,
      });
      const vertexId = String(vertex.uuid);
      const usedX: number = vertex.x ?? placeX;
      const usedY: number = vertex.y ?? placeY;

      if (prevSpine) {
        if (prevSpine.kind === "businessObject") {
          // Primary + stacked extras → process LEFT (multi-input)
          const incomingIds = [prevSpine.vertexId, ...(stackedUnder.get(prevSpine.vertexId) ?? [])];
          for (const fromId of incomingIds) {
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId,
              fromVertexId: fromId,
              toVertexId: vertexId,
              edgeType: "flow",
              languageId: args.languageId,
            });
          }
        } else {
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: prevSpine.vertexId,
            toVertexId: vertexId,
            edgeType: "flow",
            languageId: args.languageId,
          });
        }
      }

      if (node.kind === "process" && node.detailModelId) {
        const bd = await this.linkBreakdown({
          repositoryId: args.repositoryId,
          detailModelId: node.detailModelId,
          overviewSymbolId: symbolId,
        });
        breakdowns.push({
          detailModelId: node.detailModelId,
          overviewSymbolId: symbolId,
          result: bd.data,
        });
      }

      placed.push({
        title: node.title,
        kind: node.kind,
        objectType,
        symbolId,
        vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        detailModelId: node.detailModelId,
      });
      prevSpine = {
        title: node.title,
        kind: node.kind,
        symbolId,
        vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        detailModelId: node.detailModelId,
      };
    }

    await this.placeExtraScopeIoStacked({
      repositoryId: args.repositoryId,
      modelId,
      languageId: args.languageId,
      owner: args.owner,
      group: args.group,
      symbolCache,
      reserved,
      gapY,
      placed,
    });

    // Side loops: stack under each state BO in a column that never goes left of the BO / margin
    const sideLoopIndexByBo = new Map<string, number>();
    for (const loop of args.sideLoops ?? []) {
      const bo = placed.find(
        (p) =>
          p.kind === "businessObject" &&
          p.title.toLowerCase() === loop.fromBoTitle.trim().toLowerCase(),
      );
      if (!bo) {
        throw new Error(
          `create_process_map: sideLoop fromBoTitle '${loop.fromBoTitle}' not found on chain`,
        );
      }
      const size = this.sizeFor(repoConfig, "process");
      const symbolId =
        loop.symbolId ??
        (await this.resolveOrCreateSymbol({
          repositoryId: args.repositoryId,
          languageId: args.languageId,
          title: loop.processTitle,
          objectType: "process",
          owner: args.owner,
          group: args.group,
          cache: symbolCache,
        }));
      const boKey = bo.vertexId;
      const idx = sideLoopIndexByBo.get(boKey) ?? 0;
      sideLoopIndexByBo.set(boKey, idx + 1);
      // Prefer under-BO column starting at max(margin, bo.x) — never x < bo.x
      const rawX = Math.round(bo.x + Math.floor(bo.width / 2) - size.width / 2);
      const x = Math.max(MAP_LEFT_MARGIN, bo.x, rawX);
      const y = Math.round(bo.y + bo.height + gapY * 2 + idx * (size.height + gapY));

      const vertex = await this.placeVertex({
        repositoryId: args.repositoryId,
        modelId,
        symbolId,
        languageId: args.languageId,
        title: loop.processTitle,
        objectType: "process",
        x,
        y,
        width: size.width,
        height: size.height,
        reserved,
      });
      const vertexId = String(vertex.uuid);
      const usedX = vertex.x ?? x;
      const usedY = vertex.y ?? y;

      // Side attachment under a state BO: one FLOW BO → process (no return edge).
      await this.createCanvasEdge({
        repositoryId: args.repositoryId,
        modelId,
        fromVertexId: bo.vertexId,
        toVertexId: vertexId,
        edgeType: "flow",
        languageId: args.languageId,
      });

      if (loop.detailModelId) {
        const bd = await this.linkBreakdown({
          repositoryId: args.repositoryId,
          detailModelId: loop.detailModelId,
          overviewSymbolId: symbolId,
        });
        breakdowns.push({
          detailModelId: loop.detailModelId,
          overviewSymbolId: symbolId,
          result: bd.data,
        });
      }

      placed.push({
        title: loop.processTitle,
        kind: "sideLoop",
        objectType: "process",
        symbolId,
        vertexId,
        x: usedX,
        y: usedY,
        width: size.width,
        height: size.height,
        detailModelId: loop.detailModelId,
      });
    }

    // Parallel variant tracks: columns to the RIGHT of a shared state BO
    let parallelTrackCount = 0;
    for (const track of args.parallelTracks ?? []) {
      const bo = placed.find(
        (p) =>
          p.kind === "businessObject" &&
          p.title.toLowerCase() === track.fromBoTitle.trim().toLowerCase(),
      );
      if (!bo) {
        throw new Error(
          `create_process_map: parallelTracks fromBoTitle '${track.fromBoTitle}' not found on chain`,
        );
      }
      const procSize = this.sizeFor(repoConfig, "process");
      const boSize = this.sizeFor(repoConfig, "businessObject");
      let trackIndex = 0;
      for (const proc of track.processes) {
        const symbolId =
          proc.symbolId ??
          (await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title: proc.processTitle,
            objectType: "process",
            owner: args.owner,
            group: args.group,
            cache: symbolCache,
          }));
        const x = Math.max(
          MAP_LEFT_MARGIN,
          Math.round(bo.x + bo.width + gapX + trackIndex * (procSize.width + PARALLEL_TRACK_GAP)),
        );
        const y = Math.round(bo.y + bo.height + gapY * 2);
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId,
          symbolId,
          languageId: args.languageId,
          title: proc.processTitle,
          objectType: "process",
          x,
          y,
          width: procSize.width,
          height: procSize.height,
          reserved,
        });
        const vertexId = String(vertex.uuid);
        const usedX = vertex.x ?? x;
        const usedY = vertex.y ?? y;
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId,
          fromVertexId: bo.vertexId,
          toVertexId: vertexId,
          edgeType: "flow",
          languageId: args.languageId,
        });
        if (proc.detailModelId) {
          const bd = await this.linkBreakdown({
            repositoryId: args.repositoryId,
            detailModelId: proc.detailModelId,
            overviewSymbolId: symbolId,
          });
          breakdowns.push({
            detailModelId: proc.detailModelId,
            overviewSymbolId: symbolId,
            result: bd.data,
            track: track.label,
          });
        }
        placed.push({
          title: proc.processTitle,
          kind: "parallelTrack",
          objectType: "process",
          symbolId,
          vertexId,
          x: usedX,
          y: usedY,
          width: procSize.width,
          height: procSize.height,
          detailModelId: proc.detailModelId,
        });
        if (proc.outputBoTitle) {
          const outSymbolId =
            proc.outputSymbolId ??
            (await this.resolveOrCreateSymbol({
              repositoryId: args.repositoryId,
              languageId: args.languageId,
              title: proc.outputBoTitle,
              objectType: "businessObject",
              owner: args.owner,
              group: args.group,
              cache: symbolCache,
            }));
          const ox = Math.round(usedX + procSize.width + gapX);
          const oy = Math.round(usedY + Math.floor((procSize.height - boSize.height) / 2));
          const outVertex = await this.placeVertex({
            repositoryId: args.repositoryId,
            modelId,
            symbolId: outSymbolId,
            languageId: args.languageId,
            title: proc.outputBoTitle,
            objectType: "businessObject",
            x: ox,
            y: oy,
            width: boSize.width,
            height: boSize.height,
            reserved,
          });
          const outId = String(outVertex.uuid);
          await this.createCanvasEdge({
            repositoryId: args.repositoryId,
            modelId,
            fromVertexId: vertexId,
            toVertexId: outId,
            edgeType: "flow",
            languageId: args.languageId,
          });
          placed.push({
            title: proc.outputBoTitle,
            kind: "businessObject",
            objectType: "businessObject",
            symbolId: outSymbolId,
            vertexId: outId,
            x: outVertex.x ?? ox,
            y: outVertex.y ?? oy,
            width: boSize.width,
            height: boSize.height,
          });
        }
        trackIndex += 1;
        parallelTrackCount += 1;
      }
    }

    let threeBandCount = 0;
    if (args.layout?.mode === "threeBand") {
      const band = await this.placeThreeBandProcesses({
        repositoryId: args.repositoryId,
        modelId,
        languageId: args.languageId,
        owner: args.owner,
        group: args.group,
        spineMidY,
        managementProcessIds: args.layout.managementProcessIds ?? [],
        supportProcessIds: args.layout.supportProcessIds ?? [],
        coreProcessIds: args.layout.coreProcessIds ?? [],
        symbolCache,
        reserved,
        gapX,
      });
      placed.push(...band.placed);
      breakdowns.push(...band.breakdowns);
      threeBandCount = band.placed.length;
      if (band.notes.length) {
        args.lockNotes.push(...band.notes);
      }
    }

    return {
      data: {
        modelId,
        placed,
        breakdowns,
        bridgeChecks: bridgeValidation.checks,
        chainUsed: chain,
        chainLength: chain.length,
        sideLoopCount: args.sideLoops?.length ?? 0,
        parallelTrackCount,
        threeBandCount,
        layoutMode: args.layout?.mode ?? "linear",
      },
      methodologyNotes: [
        "Process map: process chevrons + business objects on FLOW (not activities).",
        "SCOPE: each process on the map uses the same input/output BOs as its detail model.",
        "Multi I/O: one primary BO on the FLOW spine; extras stacked directly below with FLOW to process left (inputs) or from process right (outputs).",
        "Prefer detailModelIds so the server derives the BO chain — do not invent overview BOs.",
        "Reuse process symbol UUIDs; breakdowns link detail models to those symbols.",
        "Side loops stack under a state BO (never left of the BO / map margin).",
        "parallelTracks: variant processes in columns to the right of a shared BO — use instead of sideLoops for peer variants.",
        "threeBand: management (top) and support (bottom) are chevrons without FLOW to the core spine — approved L0 exception for review_process_model.",
        ...args.lockNotes,
      ],
      nextSuggestedTools: [
        "review_process_model",
        "describe_process_map",
        "get_detail_process_scope",
        "get_breakdowns",
        "get_navigation_tree",
      ],
    };
  }

  /**
   * Append management/support chevrons to an existing L0 without touching the FLOW spine.
   * No shared BO / linear handoff required between band peers.
   */
  protected async appendThreeBandBands(args: {
    repositoryId: string;
    modelId: string;
    languageId: string;
    owner?: string;
    group?: string;
    managementProcessIds: string[];
    supportProcessIds: string[];
    coreProcessIds?: string[];
    lockNotes: string[];
  }) {
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      vertices?: Array<{
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        objectType?: string;
      }>;
    };
    const reserved: Array<{
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];
    const boCenters: number[] = [];
    for (const v of canvas.vertices ?? []) {
      reserved.push({
        x: v.x ?? 0,
        y: v.y ?? 0,
        width: v.width ?? 0,
        height: v.height ?? 0,
      });
      const ot = (v.objectType ?? "").toLowerCase();
      if (ot === "businessobject" || ot === "business_object") {
        boCenters.push((v.y ?? 0) + (v.height ?? 0) / 2);
      }
    }
    let spineMidY = SPINE_MID_Y;
    if (boCenters.length) {
      const sorted = [...boCenters].sort((a, b) => a - b);
      spineMidY = Math.round(sorted[Math.floor(sorted.length / 2)]);
    } else if (reserved.length) {
      const centers = reserved.map((r) => r.y + r.height / 2).sort((a, b) => a - b);
      spineMidY = Math.round(centers[Math.floor(centers.length / 2)]);
    }
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const { distance } = this.layoutGaps(repoConfig);
    const gapX = Math.max(distance.right, distance.left, 40);
    const symbolCache = new Map<string, string>();
    const band = await this.placeThreeBandProcesses({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      languageId: args.languageId,
      owner: args.owner,
      group: args.group,
      spineMidY,
      managementProcessIds: args.managementProcessIds,
      supportProcessIds: args.supportProcessIds,
      coreProcessIds: args.coreProcessIds ?? [],
      symbolCache,
      reserved,
      gapX,
    });
    const notes = [...args.lockNotes, ...band.notes];
    return {
      data: {
        modelId: args.modelId,
        placed: band.placed,
        breakdowns: band.breakdowns,
        bridgeChecks: [],
        chainUsed: [],
        chainLength: 0,
        sideLoopCount: 0,
        parallelTrackCount: 0,
        threeBandCount: band.placed.length,
        layoutMode: "threeBand",
        bandAppend: true,
      },
      methodologyNotes: [
        "threeBand band-append: management/support/coreProcessIds chevrons placed without FLOW and without inventing bridge BOs.",
        "coreProcessIds = peer L1/areas on the core band without shared handoff BO (prefer over putting kärna in support band).",
        "Linear FLOW spine still uses coreDetailModelIds when peers share BOs; otherwise coreProcessIds + optional linear core.",
        "L1 without L0-upward is an approved exception when documented in STATE.",
        ...notes,
      ],
      nextSuggestedTools: ["review_process_model", "get_navigation_tree", "describe_process_map"],
    };
  }

  /**
   * L0 side bands: place process chevrons above/below the core spine without FLOW.
   * managementProcessIds / supportProcessIds are detail model UUIDs (scope → title/symbol).
   */
  protected async placeThreeBandProcesses(args: {
    repositoryId: string;
    modelId: string;
    languageId: string;
    owner?: string;
    group?: string;
    spineMidY: number;
    managementProcessIds: string[];
    supportProcessIds: string[];
    /** Peer L1 on core midline without FLOW (no shared BO required). */
    coreProcessIds?: string[];
    symbolCache: Map<string, string>;
    reserved: Array<{ x: number; y: number; width: number; height: number }>;
    gapX: number;
  }): Promise<{
    placed: Array<{
      title: string;
      kind: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      detailModelId?: string;
    }>;
    breakdowns: unknown[];
    notes: string[];
  }> {
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const procSize = this.sizeFor(repoConfig, "process");
    const bandGap = THREE_BAND_GAP;
    const placed: Array<{
      title: string;
      kind: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      detailModelId?: string;
    }> = [];
    const breakdowns: unknown[] = [];
    const notes: string[] = [];

    const placeBand = async (modelIds: string[], band: "management" | "support" | "core") => {
      if (!modelIds.length) return;
      // Clamp: 2c8 API rejects Vertex y < 0 (FB-001).
      const y = Math.max(
        MIN_VERTEX_Y,
        band === "management"
          ? Math.round(args.spineMidY - bandGap - procSize.height / 2)
          : band === "support"
            ? Math.round(args.spineMidY + bandGap - procSize.height / 2)
            : Math.round(args.spineMidY - procSize.height / 2),
      );
      // Core-band peers: start to the right of existing reserved content when appending to a FLOW spine
      let x = SPINE_START_X;
      if (band === "core") {
        x = coreBandStartX(args.reserved, y, procSize.height, args.gapX);
      }
      const bandScopes = await mapWithConcurrency(
        modelIds,
        WRITE_IO_CONCURRENCY,
        async (detailModelId) => {
          try {
            return {
              detailModelId,
              scope: await this.reader.getDetailProcessScope({
                repositoryId: args.repositoryId,
                modelId: detailModelId,
              }),
              error: null as string | null,
            };
          } catch (err) {
            return {
              detailModelId,
              scope: null,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      );
      for (const entry of bandScopes) {
        const detailModelId = entry.detailModelId;
        if (!entry.scope) {
          notes.push(`${band} model ${detailModelId}: scope failed (${entry.error}) — skipped`);
          continue;
        }
        const title = entry.scope.processTitle || "Process";
        let symbolId: string | undefined = entry.scope.processSymbolId;
        if (!symbolId) {
          symbolId = await this.resolveOrCreateSymbol({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            title,
            objectType: "process",
            owner: args.owner,
            group: args.group,
            cache: args.symbolCache,
          });
        }
        const vertex = await this.placeVertex({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          symbolId,
          languageId: args.languageId,
          title,
          objectType: "process",
          x,
          y,
          width: procSize.width,
          height: procSize.height,
          reserved: args.reserved,
        });
        const usedX = vertex.x ?? x;
        const usedY = vertex.y ?? y;
        const vertexId = String(vertex.uuid);
        placed.push({
          title,
          kind: "process",
          objectType: "process",
          symbolId,
          vertexId,
          x: usedX,
          y: usedY,
          width: procSize.width,
          height: procSize.height,
          detailModelId,
        });
        try {
          const bd = await this.linkBreakdown({
            repositoryId: args.repositoryId,
            detailModelId,
            overviewSymbolId: symbolId,
          });
          breakdowns.push(bd.data);
        } catch (err) {
          notes.push(
            `${band} breakdown ${title}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        x = Math.round(usedX + procSize.width + args.gapX);
      }
    };

    await placeBand(args.managementProcessIds, "management");
    await placeBand(args.coreProcessIds ?? [], "core");
    await placeBand(args.supportProcessIds, "support");
    if (placed.length) {
      notes.push(
        `threeBand placed ${placed.length} band chevron(s) without FLOW (ledning/stöd/coreProcessIds peers).`,
      );
    }
    return { placed, breakdowns, notes };
  }

  /**
   * After the spine is placed: any remaining detail-scope inputs/outputs that
   * are not already on the canvas are stacked under the primary left/right BO
   * (or under a column left/right of the process) with FLOW to L/R edges.
   */
  protected async placeExtraScopeIoStacked(args: {
    repositoryId: string;
    modelId: string;
    languageId: string;
    owner?: string;
    group?: string;
    symbolCache: Map<string, string>;
    reserved: Array<{ x: number; y: number; width: number; height: number }>;
    gapY: number;
    placed: Array<{
      title: string;
      kind: string;
      objectType: string;
      symbolId: string;
      vertexId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      detailModelId?: string;
    }>;
  }): Promise<void> {
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[\u00AC\u00AD]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const boSize = this.sizeFor(repoConfig, "businessObject");
    const gapX = 40;

    const spineOrdered = args.placed
      .filter((p) => p.kind === "process" || p.kind === "businessObject")
      .toSorted((a, b) => a.x - b.x || a.y - b.y);

    const detailIds = [
      ...new Set(
        spineOrdered
          .filter(
            (p): p is typeof p & { detailModelId: string } =>
              p.kind === "process" && Boolean(p.detailModelId),
          )
          .map((p) => p.detailModelId),
      ),
    ];
    const scopeByDetail = new Map(
      (
        await mapWithConcurrency(detailIds, WRITE_IO_CONCURRENCY, async (detailModelId) => {
          const scope = await this.reader.getDetailProcessScope({
            repositoryId: args.repositoryId,
            modelId: detailModelId,
          });
          return [detailModelId, scope] as const;
        })
      ).map((pair) => pair),
    );

    for (let i = 0; i < spineOrdered.length; i++) {
      const proc = spineOrdered[i];
      if (proc.kind !== "process" || !proc.detailModelId) continue;

      const scope = scopeByDetail.get(proc.detailModelId);
      if (!scope) continue;

      const leftBo = spineOrdered
        .slice(0, i)
        .findLast((p) => p.kind === "businessObject" && Math.abs(p.y - proc.y) < 60);
      const rightBo = spineOrdered
        .slice(i + 1)
        .find((p) => p.kind === "businessObject" && Math.abs(p.y - proc.y) < 60);

      const already = new Set(
        args.placed
          .filter((p) => p.kind === "businessObject")
          .flatMap((p) => [p.symbolId, norm(p.title)]),
      );

      const placeStacked = async (
        bos: Array<{ title: string; symbolId?: string }>,
        anchor: { x: number; y: number; width: number; height: number },
        role: "input" | "output",
      ) => {
        let stackIndex = 0;
        // If anchor is already a BO on spine, start stacking below it;
        // count how many BOs already share this x column below anchor.
        const colBos = args.placed.filter(
          (p) => p.kind === "businessObject" && Math.abs(p.x - anchor.x) < 8 && p.y >= anchor.y,
        );
        stackIndex = Math.max(0, colBos.length - 1);

        for (const bo of bos) {
          if ((bo.symbolId && already.has(bo.symbolId)) || already.has(norm(bo.title))) {
            continue;
          }
          stackIndex += 1;
          const x = Math.round(anchor.x);
          const y = Math.round(anchor.y + stackIndex * (boSize.height + args.gapY));
          const symbolId =
            bo.symbolId ??
            (await this.resolveOrCreateSymbol({
              repositoryId: args.repositoryId,
              languageId: args.languageId,
              title: bo.title,
              objectType: "businessObject",
              owner: args.owner,
              group: args.group,
              cache: args.symbolCache,
            }));
          const vertex = await this.placeVertex({
            repositoryId: args.repositoryId,
            modelId: args.modelId,
            symbolId,
            languageId: args.languageId,
            title: bo.title,
            objectType: "businessObject",
            x,
            y,
            width: boSize.width,
            height: boSize.height,
            reserved: args.reserved,
          });
          const vertexId = String(vertex.uuid);
          args.placed.push({
            title: bo.title,
            kind: "businessObject",
            objectType: "businessObject",
            symbolId,
            vertexId,
            x: vertex.x ?? x,
            y: vertex.y ?? y,
            width: boSize.width,
            height: boSize.height,
          });
          already.add(symbolId);
          already.add(norm(bo.title));
          if (role === "input") {
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId: args.modelId,
              fromVertexId: vertexId,
              toVertexId: proc.vertexId,
              edgeType: "flow",
              languageId: args.languageId,
            });
          } else {
            await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId: args.modelId,
              fromVertexId: proc.vertexId,
              toVertexId: vertexId,
              edgeType: "flow",
              languageId: args.languageId,
            });
          }
        }
      };

      const inputAnchor = leftBo ?? {
        x: Math.round(proc.x - gapX - boSize.width),
        y: proc.y,
        width: boSize.width,
        height: boSize.height,
      };
      const outputAnchor = rightBo ?? {
        x: Math.round(proc.x + proc.width + gapX),
        y: proc.y,
        width: boSize.width,
        height: boSize.height,
      };

      // Skip the primary already on spine (matched by left/right neighbor)
      const extraInputs = scope.inputs.filter((inp) => {
        if (
          leftBo &&
          (leftBo.symbolId === inp.symbolId || norm(leftBo.title) === norm(inp.title))
        ) {
          return false;
        }
        return true;
      });
      // Primary outputs already on spine; stack remaining primary extras + branch secondaryOutputs
      const allOut = [...scope.outputs, ...(scope.secondaryOutputs ?? [])];
      const extraOutputs = allOut.filter((out) => {
        if (
          rightBo &&
          (rightBo.symbolId === out.symbolId || norm(rightBo.title) === norm(out.title))
        ) {
          return false;
        }
        return true;
      });

      await placeStacked(extraInputs, inputAnchor, "input");
      await placeStacked(extraOutputs, outputAnchor, "output");
    }
  }
}
