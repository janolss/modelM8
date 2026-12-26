import { classifyUsedBy } from "../../methodology/rules-engine.js";
import { DEFAULT_HEIGHT, DEFAULT_WIDTH, Y_BASE } from "./constants.js";
import { WriterCanvas } from "./writer-canvas.js";

/**
 * What hangs on an activity: performer, used-by, controlling documents, step inputs and outputs,
 * and swimlane placement.
 */
export abstract class WriterSatellites extends WriterCanvas {
  async setActivityPerformer(args: {
    repositoryId: string;
    modelId: string;
    activityVertexId: string;
    performerSymbolId?: string;
    languageId: string;
    performerTitle?: string;
    edgeType?: string;
    x?: number;
    y?: number;
  }) {
    const performerSymbolId = await this.satelliteSymbol(
      args,
      args.performerSymbolId,
      args.performerTitle,
      "role",
    );
    const result = await this.linkActivitySatellite({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      activityVertexId: args.activityVertexId,
      satelliteSymbolId: performerSymbolId,
      languageId: args.languageId,
      satelliteTitle: args.performerTitle,
      objectType: "role",
      edgeType: args.edgeType ?? "raciresponsible",
      edgeTypeAliases: ["raciresponsible", "responsible"],
      side: "bottom",
      x: args.x,
      y: args.y,
      kind: "performer",
    });
    return {
      data: {
        performerVertex: result.data.satelliteVertex,
        edge: result.data.edge,
        alreadyLinked: result.data.alreadyLinked,
      },
      methodologyNotes: [
        "Linked performer via RACI_RESPONSIBLE. Placement alone is not ownership.",
        "Same role on multiple activities: place a vertex under each activity (shared symbol UUID, separate canvas placements). Never one role icon with edges to many activities.",
        ...(result.data.alreadyLinked
          ? ["Performer already RACI-linked to this activity; no new edge created."]
          : []),
      ],
      nextSuggestedTools: ["get_roles_and_responsibilities", "describe_process"],
    };
  }

  /**
   * Place application/core_document under an activity and link with IS_USED_BY.
   * One canvas vertex per activity (no fan-out), same pattern as set_activity_performer.
   */
  async setActivityUsedBy(args: {
    repositoryId: string;
    modelId: string;
    activityVertexId: string;
    usedBySymbolId?: string;
    languageId: string;
    usedByTitle?: string;
    objectTypeHint?: string;
    edgeType?: string;
    x?: number;
    y?: number;
  }) {
    const usedBySymbolId = await this.satelliteSymbol(
      args,
      args.usedBySymbolId,
      args.usedByTitle,
      args.objectTypeHint ?? classifyUsedBy(args.usedByTitle ?? ""),
    );
    const objectType =
      args.objectTypeHint ??
      (await this.resolveSymbolObjectType(args.repositoryId, usedBySymbolId)) ??
      "application";
    const result = await this.linkActivitySatellite({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      activityVertexId: args.activityVertexId,
      satelliteSymbolId: usedBySymbolId,
      languageId: args.languageId,
      satelliteTitle: args.usedByTitle,
      objectType,
      edgeType: args.edgeType ?? "isusedby",
      edgeTypeAliases: ["isusedby", "usedby"],
      side: "bottom",
      x: args.x,
      y: args.y,
      kind: "usedBy",
    });
    return {
      data: {
        usedByVertex: result.data.satelliteVertex,
        edge: result.data.edge,
        alreadyLinked: result.data.alreadyLinked,
        objectType,
      },
      methodologyNotes: [
        "Linked via IS_USED_BY (IT-stöd / mall / blankett for THIS step).",
        "Process-wide documents belong on the process symbol (link_document), not fan-out on every activity.",
        "Prefer set_activity_used_by over raw create_canvas_edge for satellites.",
      ],
      nextSuggestedTools: ["review_process_model", "describe_process"],
    };
  }

  /**
   * Place a step-specific controlling document above an activity (CONTROLS).
   * Do not use for process-wide policies — those go on the process via link_document.
   */
  async setActivityControls(args: {
    repositoryId: string;
    modelId: string;
    activityVertexId: string;
    controlsSymbolId?: string;
    languageId: string;
    controlsTitle?: string;
    /** For a symbol made from the title. A given symbol keeps its own type. */
    objectType?: "core_document" | "requirement";
    edgeType?: string;
    x?: number;
    y?: number;
  }) {
    const controlsSymbolId = await this.satelliteSymbol(
      args,
      args.controlsSymbolId,
      args.controlsTitle,
      args.objectType ?? "core_document",
    );
    const objectType =
      (await this.resolveSymbolObjectType(args.repositoryId, controlsSymbolId)) ??
      args.objectType ??
      "core_document";
    const result = await this.linkActivitySatellite({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      activityVertexId: args.activityVertexId,
      satelliteSymbolId: controlsSymbolId,
      languageId: args.languageId,
      satelliteTitle: args.controlsTitle,
      objectType,
      edgeType: args.edgeType ?? "controls",
      edgeTypeAliases: ["controls", "control", "styr"],
      side: "top",
      x: args.x,
      y: args.y,
      kind: "controls",
    });
    return {
      data: {
        controlsVertex: result.data.satelliteVertex,
        edge: result.data.edge,
        alreadyLinked: result.data.alreadyLinked,
        objectType,
      },
      methodologyNotes: [
        "Linked via CONTROLS — use only for step-specific styrning (policy/riktlinje/checklista for THAT step).",
        "Process-wide docs (Leveransrutin, Kvalitetspolicy, …): link_document on the process symbol, not set_activity_controls fan-out.",
      ],
      nextSuggestedTools: ["review_process_model", "get_controlling_documents"],
    };
  }

  /** The symbol to link: the one named by id, or the one with the title, made if missing. */
  protected async satelliteSymbol(
    args: { repositoryId: string; languageId: string },
    symbolId: string | undefined,
    title: string | undefined,
    objectType: string,
  ): Promise<string> {
    if (symbolId) return symbolId;
    if (!title?.trim()) {
      throw new Error("Nothing was written to 2c8. Give the symbol id or the title.");
    }
    return this.resolveOrCreateSymbol({
      repositoryId: args.repositoryId,
      languageId: args.languageId,
      title,
      objectType,
      cache: new Map(),
    });
  }

  /**
   * Shared RACI / CONTROLS / IS_USED_BY satellite placement under/above one activity.
   * Never fans one canvas vertex to multiple activities.
   */
  protected async linkActivitySatellite(args: {
    repositoryId: string;
    modelId: string;
    activityVertexId: string;
    satelliteSymbolId: string;
    languageId: string;
    satelliteTitle?: string;
    objectType: string;
    edgeType: string;
    edgeTypeAliases: string[];
    side: "top" | "bottom";
    x?: number;
    y?: number;
    kind: string;
  }) {
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      vertices?: Array<{
        uuid?: string;
        symbol?: string | { uuid?: string };
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        labels?: Record<string, { x?: number; width?: number } | undefined>;
      }>;
      edges?: Array<{
        fromVertex?: string | { uuid?: string };
        toVertex?: string | { uuid?: string };
        edgeType?: string;
      }>;
    };

    const vertexId = (ref: string | { uuid?: string } | undefined): string =>
      typeof ref === "string" ? ref : String(ref?.uuid ?? "");

    const aliases = new Set(
      args.edgeTypeAliases.map((a) => a.toLowerCase().replace(/[_\s-]/g, "")),
    );
    const alreadyLinked = (canvas.edges ?? []).find((e) => {
      const et = (e.edgeType ?? "").toLowerCase().replace(/[_\s-]/g, "");
      if (!aliases.has(et)) return false;
      if (vertexId(e.toVertex) !== args.activityVertexId) return false;
      const from = (canvas.vertices ?? []).find((v) => v.uuid === vertexId(e.fromVertex));
      const sid = typeof from?.symbol === "string" ? from.symbol : from?.symbol?.uuid;
      return sid === args.satelliteSymbolId;
    });

    if (alreadyLinked) {
      const satelliteVertex = (canvas.vertices ?? []).find(
        (v) => v.uuid === vertexId(alreadyLinked.fromVertex),
      );
      return {
        data: {
          satelliteVertex,
          edge: alreadyLinked,
          alreadyLinked: true as const,
          kind: args.kind,
        },
      };
    }

    const activity = (canvas.vertices ?? []).find((v) => v.uuid === args.activityVertexId);
    if (!activity) {
      throw new Error(`Unknown activityVertexId on canvas: ${args.activityVertexId}`);
    }

    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const size = this.sizeFor(repoConfig, args.objectType);
    const { distance } = this.layoutGaps(repoConfig);
    const gap = Math.max(args.side === "top" ? distance.top : distance.bottom, 12);
    const actX = activity.x ?? 80;
    const actY = activity.y ?? Y_BASE;
    const actW = activity.width ?? DEFAULT_WIDTH;
    const actH = activity.height ?? DEFAULT_HEIGHT;
    const title =
      args.satelliteTitle ??
      (await this.resolveSymbolTitle(args.repositoryId, args.satelliteSymbolId, args.languageId)) ??
      args.kind;

    // Same rule as apply layoutBottomSatellites: first sat centered under/above
    // activity; further sats nest to the RIGHT — never stacked on the role.
    const nestGap = 16;
    const staggerY = 14;
    const isSatelliteEdge = (edgeType: string | undefined) => {
      const et = (edgeType ?? "").toLowerCase().replace(/[_\s-]/g, "");
      return /raci|usedby|controls|responsible/.test(et);
    };
    const linkedSiblings = (below: boolean) =>
      (canvas.vertices ?? []).filter((v) => {
        if (!v.uuid || v.uuid === args.activityVertexId) return false;
        const linked = (canvas.edges ?? []).some(
          (e) =>
            isSatelliteEdge(e.edgeType) &&
            vertexId(e.toVertex) === args.activityVertexId &&
            vertexId(e.fromVertex) === v.uuid,
        );
        if (!linked) return false;
        if (below) return (v.y ?? 0) >= actY + actH - 4;
        return (v.y ?? 0) + (v.height ?? 0) <= actY + 4;
      });

    // To the right of the symbols already there, and far enough that no labels meet.
    const half = Math.max(size.width, this.measureOutsideLabel(title).width) / 2;
    const beside = (siblings: NonNullable<typeof canvas.vertices>) => {
      let symbol = actX;
      let label = actX;
      for (const s of siblings) {
        symbol = Math.max(symbol, (s.x ?? 0) + (s.width ?? size.width));
        for (const l of Object.values(s.labels ?? {}))
          label = Math.max(label, (l?.x ?? 0) + (l?.width ?? 0));
      }
      return Math.round(Math.max(symbol + nestGap, label + 4 + half - size.width / 2));
    };

    let x = args.x;
    let y = args.y;
    if (x === undefined || y === undefined) {
      if (args.side === "bottom") {
        const baseY = Math.round(actY + actH + gap);
        const siblings = linkedSiblings(true);
        if (siblings.length === 0) {
          x = Math.round(actX + Math.floor(actW / 2) - Math.floor(size.width / 2));
          y = baseY;
        } else {
          x = beside(siblings);
          y = Math.round(baseY + staggerY);
        }
      } else {
        const baseY = Math.round(actY - gap - size.height);
        const siblings = linkedSiblings(false);
        if (siblings.length === 0) {
          x = Math.round(actX + Math.floor(actW / 2) - Math.floor(size.width / 2));
          y = baseY;
        } else {
          x = beside(siblings);
          y = baseY;
        }
      }
    }

    // Satellite above → edge attaches on bottom; below → attach on top.
    const edgeAttachSide: "top" | "bottom" = args.side === "top" ? "bottom" : "top";

    const satelliteVertex = await this.placeVertex({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      symbolId: args.satelliteSymbolId,
      languageId: args.languageId,
      title,
      objectType: args.objectType,
      x: x,
      y: y,
      width: size.width,
      height: size.height,
      edgeAttachSide,
    });

    const edge = await this.createCanvasEdge({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      fromVertexId: String(satelliteVertex.uuid),
      toVertexId: args.activityVertexId,
      edgeType: args.edgeType,
      languageId: args.languageId,
    });

    return {
      data: {
        satelliteVertex,
        edge: edge.data,
        alreadyLinked: false as const,
        kind: args.kind,
      },
    };
  }

  async setStepIo(args: {
    repositoryId: string;
    modelId: string;
    fromVertexId: string;
    toVertexId: string;
    languageId: string;
    edgeType?: string;
  }) {
    return this.createCanvasEdge({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      fromVertexId: args.fromVertexId,
      toVertexId: args.toVertexId,
      edgeType: args.edgeType ?? "flow",
      languageId: args.languageId,
    });
  }

  async placeInSwimlane(args: {
    repositoryId: string;
    modelId: string;
    symbolId: string;
    x: number;
    y: number;
  }) {
    // Swimlane assignment is primarily positional relative to lane geometry
    const vertex = await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      body: {
        x: args.x,
        y: args.y,
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
        symbol: args.symbolId,
      },
    });
    return {
      data: vertex,
      methodologyNotes: [
        "Placed symbol at swimlane coordinates; lane owner becomes performer for objects in the lane.",
      ],
      nextSuggestedTools: ["get_roles_and_responsibilities", "get_process_flow"],
    };
  }
}
