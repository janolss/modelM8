import { withControlPointBoundsHint } from "../../util/canvas-layout-hints.js";
import { pickTitle } from "../../util/titles.js";
import { flowSideFaults, isFlowEdgeType, orthogonalPoints } from "./canvas-geometry.js";
import { DEFAULT_HEIGHT, DEFAULT_WIDTH } from "./constants.js";
import { VertexChangedError } from "./writer-base.js";
import { WriterTitles } from "./writer-titles.js";

/**
 * Changes to existing canvas nodes and edges: move, retarget, update and delete.
 */
export abstract class WriterCanvas extends WriterTitles {
  /**
   * Move one or more canvas vertices via PATCH /canvas (API has no per-vertex PATCH).
   * Agent supplies vertexId + x/y; width/height/zOrder/breakdowns are filled from current state.
   *
   * Attached edges MUST be re-routed in the **same** PATCH as the vertex move. Updating
   * vertices alone (or edges alone against the old position) yields HTTP 400:
   * "Control point end must lie within the to-vertex bounds".
   */
  async moveCanvasVertices(args: {
    repositoryId: string;
    modelId: string;
    vertices: Array<{
      vertexId: string;
      x: number;
      y: number;
      width?: number;
      height?: number;
    }>;
    /**
     * Kept for compatibility. Attached edges are always re-routed in the same PATCH
     * as the move (2c8 rejects vertex-only patches when control points go out of bounds).
     */
    reorthogonalizeEdges?: boolean;
  }) {
    if (!args.vertices.length) {
      throw new Error("move_canvas_vertices requires at least one vertex");
    }
    this.invalidateCanvas(args.repositoryId, args.modelId);
    type CanvasVert = {
      uuid?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      zOrder?: number;
      objectType?: string;
      symbol?: string | { uuid?: string; objectType?: string };
      breakdowns?: unknown[];
    };
    type CanvasEdge = {
      uuid?: string;
      fromVertex?: string;
      toVertex?: string;
      edgeType?: string;
      points?: Array<{ x?: number; y?: number }>;
      breakdowns?: unknown[];
      labels?: Record<string, { x?: number; y?: number; width?: number; height?: number }>;
    };
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      vertices?: CanvasVert[];
      edges?: CanvasEdge[];
    };

    const objectTypeOf = (v: CanvasVert): string | undefined => {
      if (v.objectType) return v.objectType;
      if (v.symbol && typeof v.symbol === "object" && v.symbol.objectType) {
        return v.symbol.objectType;
      }
      return undefined;
    };

    const byId = new Map(
      (canvas.vertices ?? [])
        .filter((v): v is typeof v & { uuid: string } => Boolean(v.uuid))
        .map((v) => [v.uuid, v]),
    );
    const patchVertices: Array<Record<string, unknown>> = [];
    const missing: string[] = [];
    const movedIds = new Set<string>();

    // Post-move geometry for routing (unmoved verts keep current box)
    const nextGeom = new Map<
      string,
      { x: number; y: number; width: number; height: number; objectType?: string }
    >();
    for (const [id, cur] of byId) {
      nextGeom.set(id, {
        x: cur.x ?? 0,
        y: cur.y ?? 0,
        width: cur.width ?? DEFAULT_WIDTH,
        height: cur.height ?? DEFAULT_HEIGHT,
        objectType: objectTypeOf(cur),
      });
    }

    for (const mv of args.vertices) {
      const cur = byId.get(mv.vertexId);
      if (!cur) {
        missing.push(mv.vertexId);
        continue;
      }
      const width = mv.width ?? cur.width ?? DEFAULT_WIDTH;
      const height = mv.height ?? cur.height ?? DEFAULT_HEIGHT;
      const x = Math.round(mv.x);
      const y = Math.round(mv.y);
      patchVertices.push({
        uuid: mv.vertexId,
        x,
        y,
        width,
        height,
        zOrder: cur.zOrder ?? 0,
        breakdowns: cur.breakdowns ?? [],
      });
      movedIds.add(mv.vertexId);
      nextGeom.set(mv.vertexId, {
        x,
        y,
        width,
        height,
        objectType: objectTypeOf(cur),
      });
    }
    if (missing.length) {
      throw new Error(`Unknown vertexId(s) on canvas: ${missing.join(", ")}`);
    }

    const attached = (canvas.edges ?? []).filter(
      (e) =>
        e.uuid &&
        ((e.fromVertex && movedIds.has(e.fromVertex)) || (e.toVertex && movedIds.has(e.toVertex))),
    );

    // Always re-route attached edges in the same PATCH — vertex-only / edge-only updates 400.
    const patchEdges: Array<Record<string, unknown>> = [];
    for (const e of attached) {
      if (!e.uuid || !e.fromVertex || !e.toVertex) continue;
      const from = nextGeom.get(e.fromVertex);
      const to = nextGeom.get(e.toVertex);
      if (!from || !to) continue;
      const points = orthogonalPoints(from, to, e.edgeType ?? "FLOW").map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
      }));
      let labels = e.labels as Record<string, Record<string, unknown>> | undefined;
      if (labels && points.length >= 2) {
        const midX = Math.floor(((points[0]?.x ?? 0) + (points[points.length - 1]?.x ?? 0)) / 2);
        const midY =
          Math.floor(((points[0]?.y ?? 0) + (points[points.length - 1]?.y ?? 0)) / 2) - 10;
        const nextLabels: Record<string, unknown> = {};
        for (const [lang, lab] of Object.entries(labels)) {
          const w = typeof lab.width === "number" ? lab.width : 40;
          const h = typeof lab.height === "number" ? lab.height : 20;
          nextLabels[lang] = {
            ...lab,
            x: midX - Math.floor(w / 2),
            y: midY,
            width: w,
            height: h,
          };
        }
        labels = nextLabels as typeof labels;
      }
      patchEdges.push({
        uuid: e.uuid,
        points,
        ...(labels ? { labels } : {}),
        breakdowns: e.breakdowns ?? [],
      });
    }

    const patchBody: {
      vertices: Array<Record<string, unknown>>;
      edges?: Array<Record<string, unknown>>;
    } = { vertices: patchVertices };
    if (patchEdges.length) {
      patchBody.edges = patchEdges;
    }

    try {
      await this.client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
        body: patchBody,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Fallback: delete attached edges → move → recreate (same strategy as retargetVertexSymbol)
      if (!attached.length || !/Control point|400/.test(msg)) {
        throw new Error(withControlPointBoundsHint(msg, "move"), { cause: err });
      }
      try {
        const edgeSnapshots = attached.filter(
          (e): e is typeof e & { uuid: string; fromVertex: string; toVertex: string } =>
            Boolean(e.uuid && e.fromVertex && e.toVertex),
        );
        await this.deleteCanvasEdges({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          edgeIds: edgeSnapshots.map((e) => e.uuid),
        });
        await this.client.request({
          method: "PATCH",
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
          pathParams: {
            repositoryId: args.repositoryId,
            modelId: args.modelId,
          },
          body: { vertices: patchVertices },
        });
        const defLang = await this.defaultLanguageId(args.repositoryId);
        const languageId = defLang ?? Object.keys(edgeSnapshots[0]?.labels ?? {})[0];
        if (!languageId) {
          throw new Error(
            withControlPointBoundsHint(
              `Move fell back to delete/recreate edges but no languageId is available. Original error: ${msg}`,
              "move",
            ),
          );
        }
        const expected = edgeSnapshots.length;
        const recreated: string[] = [];
        const failedEdges: Array<{
          oldEdgeId?: string;
          fromVertex?: string;
          toVertex?: string;
          edgeType?: string;
          label?: string;
        }> = [];
        for (const e of edgeSnapshots) {
          const labelEntry = e.labels?.[languageId] as { title?: string } | undefined;
          const label = labelEntry?.title?.trim() || undefined;
          try {
            const created = await this.createCanvasEdge({
              repositoryId: args.repositoryId,
              modelId: args.modelId,
              fromVertexId: e.fromVertex,
              toVertexId: e.toVertex,
              edgeType: e.edgeType ?? "FLOW",
              languageId,
              label,
            });
            const id =
              created.data && typeof created.data === "object" && "uuid" in (created.data as object)
                ? String((created.data as { uuid?: string }).uuid ?? "")
                : "";
            if (id) {
              recreated.push(id);
            } else {
              failedEdges.push({
                oldEdgeId: e.uuid,
                fromVertex: e.fromVertex,
                toVertex: e.toVertex,
                edgeType: e.edgeType ?? "FLOW",
                label,
              });
            }
          } catch {
            failedEdges.push({
              oldEdgeId: e.uuid,
              fromVertex: e.fromVertex,
              toVertex: e.toVertex,
              edgeType: e.edgeType ?? "FLOW",
              label,
            });
          }
        }
        if (recreated.length !== expected || failedEdges.length) {
          throw new Error(
            withControlPointBoundsHint(
              `move_canvas_vertices fallback incomplete: deleted ${expected} edge(s), recreated ${recreated.length}. ` +
                `Vertices were moved; restore missing edges via create_canvas_edge. ` +
                `missing=${JSON.stringify(failedEdges)}. Original error: ${msg}`,
              "move",
            ),
          );
        }
        return {
          data: {
            moved: patchVertices.map((v) => v.uuid),
            count: patchVertices.length,
            reorthogonalized: recreated,
            fallback: "delete-edges-move-recreate",
            edgesExpected: expected,
            edgesRecreated: recreated.length,
          },
          methodologyNotes: [
            "Combined vertex+edge PATCH failed; automatically fell back to delete edges → move → recreate (all edges restored).",
            "After layout fixes: review_process_model.",
          ],
          nextSuggestedTools: ["review_process_model", "describe_process", "delete_canvas_edge"],
        };
      } catch (fallbackErr) {
        const fb = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        throw new Error(
          withControlPointBoundsHint(
            `move_canvas_vertices failed after combined PATCH and delete→move→recreate fallback.\n` +
              `First error: ${msg}\nFallback error: ${fb}\n` +
              `Model may have moved vertices and/or missing edges — inspect canvas before retry.`,
            "move",
          ),
          { cause: fallbackErr },
        );
      }
    }

    return {
      data: {
        moved: patchVertices.map((v) => v.uuid),
        count: patchVertices.length,
        reorthogonalized: patchEdges.map((e) => e.uuid),
      },
      methodologyNotes: [
        "Moved vertices via PATCH /canvas with attached edges re-routed in the same request.",
        "Do not move then update_canvas_edges separately — 2c8 rejects stale control points.",
        "After layout fixes: review_process_model.",
      ],
      nextSuggestedTools: ["review_process_model", "describe_process"],
    };
  }

  /**
   * Replace the symbol on a canvas vertex while keeping position and edges.
   * API treats vertex.symbol as read-only on PATCH — implement via
   * delete edges → delete vertex → create vertex → recreate edges.
   */
  async retargetVertexSymbol(args: {
    repositoryId: string;
    modelId: string;
    vertexId: string;
    newSymbolId: string;
    languageId: string;
    /**
     * Only replace the vertex while it still shows this symbol and has no breakdowns; otherwise
     * throw VertexChangedError before any change. For callers that scanned the canvas earlier.
     */
    expectSymbolId?: string;
  }) {
    this.invalidateCanvas(args.repositoryId, args.modelId);
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      vertices?: Array<{
        uuid?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        zOrder?: number;
        symbol?: string | { uuid?: string };
        breakdowns?: unknown[];
      }>;
      edges?: Array<{
        uuid?: string;
        edgeType?: string;
        fromVertex?: string;
        toVertex?: string;
        labels?: Record<string, { title?: string }>;
      }>;
    };

    const vertex = (canvas.vertices ?? []).find((v) => v.uuid === args.vertexId);
    if (!vertex) {
      if (args.expectSymbolId) {
        throw new VertexChangedError("gone", "The vertex is no longer on the canvas.");
      }
      throw new Error(`Unknown vertexId on canvas: ${args.vertexId}`);
    }
    const oldSymbol = typeof vertex.symbol === "string" ? vertex.symbol : vertex.symbol?.uuid;
    if (args.expectSymbolId) {
      if (oldSymbol !== args.expectSymbolId) {
        throw new VertexChangedError(
          "other-symbol",
          `The vertex now shows symbol ${oldSymbol ?? "(none)"}, not ${args.expectSymbolId}.`,
        );
      }
      if ((vertex.breakdowns ?? []).length > 0) {
        throw new VertexChangedError(
          "breakdowns",
          "The vertex has breakdowns that recreating it would drop.",
        );
      }
    }

    const attached = (canvas.edges ?? []).filter(
      (e) => e.fromVertex === args.vertexId || e.toVertex === args.vertexId,
    );

    if (attached.length) {
      await this.deleteCanvasEdges({
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        edgeIds: attached.map((e) => e.uuid).filter((id): id is string => Boolean(id)),
      });
    }

    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices/{vertexId}",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        vertexId: args.vertexId,
      },
    });

    // POST /canvas/vertices requires label bounds (default language included).
    // Raw body without labels → 400 "Label bounds must be provided".
    const newSymbol = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
      pathParams: {
        repositoryId: args.repositoryId,
        symbolId: args.newSymbolId,
      },
      query: { projection: "ALL" },
    })) as {
      objectType?: string;
      titles?: Record<string, { title?: string }>;
    };
    const objectType = newSymbol.objectType ?? "role";
    const title =
      pickTitle(newSymbol.titles as never, args.languageId) ??
      pickTitle(newSymbol.titles as never) ??
      "Symbol";
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const preferred = this.sizeFor(repoConfig, objectType);
    const width = vertex.width ?? preferred.width;
    const height = vertex.height ?? preferred.height;

    const created = await this.placeVertex({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      symbolId: args.newSymbolId,
      languageId: args.languageId,
      title,
      objectType,
      x: vertex.x ?? 0,
      y: vertex.y ?? 0,
      width,
      height,
      allowOverlap: true,
    });

    const newVertexId = created.uuid;
    if (!newVertexId) {
      throw new Error("retarget_vertex_symbol: create vertex returned no uuid");
    }

    const recreatable = attached.filter(
      (
        e,
      ): e is typeof e & { uuid: string; fromVertex: string; toVertex: string; edgeType: string } =>
        Boolean(e.uuid && e.fromVertex && e.toVertex && e.edgeType),
    );
    const recreated: string[] = [];
    const failedEdges: Array<{
      oldEdgeId?: string;
      fromVertex?: string;
      toVertex?: string;
      edgeType?: string;
      label?: string;
    }> = [];
    for (const e of recreatable) {
      const fromVertex = e.fromVertex === args.vertexId ? newVertexId : e.fromVertex;
      const toVertex = e.toVertex === args.vertexId ? newVertexId : e.toVertex;
      const label = Object.values(e.labels ?? {}).find((l) => l.title?.trim())?.title ?? undefined;
      try {
        const edge = await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          fromVertexId: fromVertex,
          toVertexId: toVertex,
          edgeType: e.edgeType,
          languageId: args.languageId,
          label,
        });
        const eid = (edge.data as { uuid?: string })?.uuid;
        if (eid) {
          recreated.push(eid);
        } else {
          failedEdges.push({
            oldEdgeId: e.uuid,
            fromVertex,
            toVertex,
            edgeType: e.edgeType,
            label,
          });
        }
      } catch {
        failedEdges.push({
          oldEdgeId: e.uuid,
          fromVertex,
          toVertex,
          edgeType: e.edgeType,
          label,
        });
      }
    }

    if (recreated.length !== recreatable.length || failedEdges.length) {
      throw new Error(
        `retarget_vertex_symbol incomplete: old vertex ${args.vertexId} deleted; new vertex ${newVertexId} ` +
          `(symbol ${args.newSymbolId}) created; edges ${recreated.length}/${recreatable.length} restored. ` +
          `Recreate missing edges with create_canvas_edge. missing=${JSON.stringify(failedEdges)}`,
      );
    }

    return {
      data: {
        oldVertexId: args.vertexId,
        newVertexId,
        oldSymbolId: oldSymbol,
        newSymbolId: args.newSymbolId,
        edgesExpected: recreatable.length,
        edgesRecreated: recreated.length,
        edgeIds: recreated,
        ok: true,
      },
      methodologyNotes: [
        "Vertex.symbol is read-only on PATCH /canvas — retarget deletes+recreates the vertex and its edges.",
        "Old symbol UUID remains in the repository (search_symbols / reuse_symbol).",
        "Prefer this over manual delete_canvas_edge + delete_canvas_vertex + reuse_symbol.",
        "Non-transactional: if recreate fails mid-way the error includes recovery edge metadata.",
      ],
      nextSuggestedTools: ["review_process_model", "find_symbol_usage"],
    };
  }

  /**
   * Update edge routing points (and optional label bounds) via PATCH /canvas.
   */
  async updateCanvasEdges(args: {
    repositoryId: string;
    modelId: string;
    edges: Array<{
      edgeId: string;
      points?: Array<{ x: number; y: number }>;
      /** Rebuild orthogonal route from current from/to vertices. */
      reorthogonalize?: boolean;
    }>;
  }) {
    if (!args.edges.length) {
      throw new Error("update_canvas_edges requires at least one edge");
    }
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      vertices?: Array<{
        uuid?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        objectType?: string;
      }>;
      edges?: Array<{
        uuid?: string;
        fromVertex?: string;
        toVertex?: string;
        edgeType?: string;
        points?: Array<{ x?: number; y?: number }>;
        breakdowns?: unknown[];
        labels?: Record<string, { x?: number; y?: number; width?: number; height?: number }>;
      }>;
    };
    const verts = new Map((canvas.vertices ?? []).filter((v) => v.uuid).map((v) => [v.uuid, v]));
    const edgesById = new Map((canvas.edges ?? []).filter((e) => e.uuid).map((e) => [e.uuid, e]));
    const patchEdges: Array<Record<string, unknown>> = [];
    const missing: string[] = [];
    for (const upd of args.edges) {
      const cur = edgesById.get(upd.edgeId);
      if (!cur) {
        missing.push(upd.edgeId);
        continue;
      }
      let points = upd.points;
      if (upd.reorthogonalize || !points?.length) {
        const from = verts.get(cur.fromVertex ?? "");
        const to = verts.get(cur.toVertex ?? "");
        points = orthogonalPoints(from ?? {}, to ?? {}, cur.edgeType ?? "FLOW");
      }
      const rounded = points.map((p) => ({
        x: Math.round(p.x),
        y: Math.round(p.y),
      }));
      if (isFlowEdgeType(cur.edgeType ?? "FLOW")) {
        const fault = flowSideFaults(
          verts.get(cur.fromVertex ?? "") ?? {},
          verts.get(cur.toVertex ?? "") ?? {},
          rounded,
        );
        if (fault.out || fault.in) {
          throw new Error(
            `Nothing was written to 2c8. Edge ${upd.edgeId}: a FLOW line leaves a symbol on the right (an or/and gateway also up or down) and enters on the left. Use reorthogonalize.`,
          );
        }
      }
      // Keep existing label boxes but nudge to mid of new route when reorthogonalizing
      let labels = cur.labels;
      if (upd.reorthogonalize && labels && rounded.length >= 2) {
        const midX = Math.floor(((rounded[0]?.x ?? 0) + (rounded[rounded.length - 1]?.x ?? 0)) / 2);
        const midY =
          Math.floor(((rounded[0]?.y ?? 0) + (rounded[rounded.length - 1]?.y ?? 0)) / 2) - 10;
        const nextLabels: Record<string, unknown> = {};
        for (const [lang, lab] of Object.entries(labels)) {
          const w = lab.width ?? 40;
          const h = lab.height ?? 20;
          nextLabels[lang] = {
            ...lab,
            x: midX - Math.floor(w / 2),
            y: midY,
            width: w,
            height: h,
          };
        }
        labels = nextLabels as typeof labels;
      }
      patchEdges.push({
        uuid: upd.edgeId,
        points: rounded,
        ...(labels ? { labels } : {}),
        breakdowns: cur.breakdowns ?? [],
      });
    }
    if (missing.length) {
      throw new Error(`Unknown edgeId(s) on canvas: ${missing.join(", ")}`);
    }
    try {
      await this.client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.modelId,
        },
        body: { edges: patchEdges },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(withControlPointBoundsHint(msg, "update_edges"), { cause: err });
    }
    return {
      data: { updated: patchEdges.map((e) => e.uuid), count: patchEdges.length },
      methodologyNotes: [
        "Updated edge routes via PATCH /canvas. To move symbols, use move_canvas_vertices (not edges-then-move).",
      ],
      nextSuggestedTools: ["review_process_model", "describe_process", "move_canvas_vertices"],
    };
  }

  /** Delete canvas edge(s). Corrective edit — does not require TWO_C8_ALLOW_DELETES. */
  async deleteCanvasEdges(args: { repositoryId: string; modelId: string; edgeIds: string[] }) {
    if (!args.edgeIds.length) {
      throw new Error("delete_canvas_edge requires edgeIds");
    }
    this.invalidateCanvas(args.repositoryId, args.modelId);
    const deleted: string[] = [];
    const errors: Array<{ edgeId: string; error: string }> = [];
    for (const edgeId of args.edgeIds) {
      try {
        await this.client.request({
          method: "DELETE",
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/edges/{edgeId}",
          pathParams: {
            repositoryId: args.repositoryId,
            modelId: args.modelId,
            edgeId,
          },
        });
        deleted.push(edgeId);
      } catch (err) {
        errors.push({
          edgeId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return {
      data: { deleted, errors, okCount: deleted.length },
      methodologyNotes: [
        "Deleted canvas edge(s). Use after review flags activity→activity / BO→BO / wrong RACI.",
        "EdgeId comes from describe_process / get_process_flow outgoing[].edgeId.",
      ],
      nextSuggestedTools: ["review_process_model", "describe_process"],
    };
  }

  /**
   * Remove vertex from canvas (symbol remains in repository).
   * Connected edges must be deleted first or the API may fail.
   */
  async deleteCanvasVertices(args: { repositoryId: string; modelId: string; vertexIds: string[] }) {
    if (!args.vertexIds.length) {
      throw new Error("delete_canvas_vertex requires vertexIds");
    }
    this.invalidateCanvas(args.repositoryId, args.modelId);
    const deleted: string[] = [];
    const errors: Array<{ vertexId: string; error: string }> = [];
    for (const vertexId of args.vertexIds) {
      try {
        await this.client.request({
          method: "DELETE",
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices/{vertexId}",
          pathParams: {
            repositoryId: args.repositoryId,
            modelId: args.modelId,
            vertexId,
          },
        });
        deleted.push(vertexId);
      } catch (err) {
        errors.push({
          vertexId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return {
      data: { deleted, errors, okCount: deleted.length },
      methodologyNotes: [
        "Removed vertex from canvas only — symbol UUID remains reusable via search_symbols / reuse_symbol.",
        "Delete attached edges first if DELETE fails.",
      ],
      nextSuggestedTools: ["review_process_model", "search_symbols"],
    };
  }
}
