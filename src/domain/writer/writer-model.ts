import { validateProposedSymbol } from "../../methodology/rules-engine.js";
import { SPINE_MID_Y, SPINE_START_X, Y_BASE } from "./constants.js";
import { alternativeSymbolFor, toApiModelType, toApiObjectType } from "./object-type-map.js";
import { WriterBase, withTitle } from "./writer-base.js";

/**
 * Models, symbols, steps and breakdowns: creating and deleting them, and the repository itself.
 */
export abstract class WriterModel extends WriterBase {
  async createProcessModel(args: {
    repositoryId: string;
    title: string;
    languageId: string;
    modelType?: string;
    permissionGroup?: string;
    owner?: string;
    group?: string;
    body?: Record<string, unknown>;
  }) {
    const modelType = toApiModelType(args.modelType);
    const titles = await this.modelTitlesForLanguages(
      args.repositoryId,
      args.languageId,
      args.title,
    );
    const body = {
      modelType,
      titles,
      ...(args.owner ? { owner: args.owner } : {}),
      ...(args.group ? { group: args.group } : {}),
      ...args.body,
    };

    const headers = args.permissionGroup
      ? { "2c8-Permission-Group": args.permissionGroup }
      : undefined;

    const created = await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/models",
      pathParams: { repositoryId: args.repositoryId },
      headers,
      body,
    });
    return {
      data: created,
      writeMode: "direct",
      nextSuggestedTools: ["add_process_step", "set_step_io"],
    };
  }

  /**
   * Permanently delete symbol(s). Gated by TWO_C8_ALLOW_DELETES (tool registration).
   * Differs from delete_canvas_vertex (canvas only — symbol remains).
   */
  async deleteSymbols(args: { repositoryId: string; symbolIds: string[] }) {
    const ids = [...new Set(args.symbolIds.filter(Boolean))];
    if (ids.length === 0) {
      throw new Error("symbolIds must contain at least one UUID");
    }
    const deleted: string[] = [];
    const errors: Array<{ symbolId: string; error: string }> = [];
    for (const symbolId of ids) {
      try {
        await this.client.request({
          method: "DELETE",
          path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
          pathParams: {
            repositoryId: args.repositoryId,
            symbolId,
          },
        });
        deleted.push(symbolId);
      } catch (error) {
        errors.push({
          symbolId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      data: {
        deleted,
        errors,
        okCount: deleted.length,
        total: ids.length,
      },
      methodologyNotes: [
        "Symbol(s) deleted via DELETE …/symbols/{symbolId} (irreversible).",
        "Not the same as delete_canvas_vertex — that only removes a canvas placement.",
        "Requires TWO_C8_ALLOW_DELETES=true.",
      ],
      nextSuggestedTools: ["search_symbols", "list_orphan_symbols", "find_models"],
    };
  }

  async addProcessStep(args: {
    repositoryId: string;
    modelId: string;
    title: string;
    languageId: string;
    objectType?: string;
    symbolId?: string;
    connectFromVertexId?: string;
    edgeType?: string;
    x?: number;
    y?: number;
    owner?: string;
    group?: string;
    forceCreate?: boolean;
  }) {
    const logicalType = args.objectType ?? "activity";
    const objectType = toApiObjectType(logicalType);
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const validation = validateProposedSymbol(this.pack, {
      objectType: logicalType,
      title: args.title,
      repoConfig,
    });
    const size = this.sizeFor(repoConfig, logicalType);
    const { distance } = this.layoutGaps(repoConfig);

    let reuseCandidates: unknown[] = [];
    let symbolId = args.symbolId;

    if (!symbolId) {
      const search = await this.reader.searchSymbols({
        repositoryId: args.repositoryId,
        query: args.title,
        objectType,
        maxResults: "20",
      });
      reuseCandidates = (search.symbols as unknown[]) ?? [];
      const exact = withTitle(search.symbols, args.title, args.languageId);
      if (exact?.uuid) {
        symbolId = exact.uuid;
      }
    }

    if (!symbolId) {
      const alt = alternativeSymbolFor(logicalType);
      const titles = await this.titlesForLanguages(args.repositoryId, args.languageId, args.title);
      const symbol = (await this.client.request({
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/symbols",
        pathParams: { repositoryId: args.repositoryId },
        body: {
          objectType,
          ...(alt ? { alternativeSymbol: alt } : {}),
          titles,
          ...(args.owner ? { owner: args.owner } : {}),
          ...(args.group ? { group: args.group } : {}),
        },
      })) as { uuid?: string };
      symbolId = symbol.uuid;
    }

    if (!symbolId) {
      throw new Error("Failed to resolve symbolId for process step");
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
      }>;
    };

    const gapX = Math.max(distance.right, distance.left, 40);
    let x = args.x;
    let y = args.y;
    if (x === undefined || y === undefined) {
      const prev = args.connectFromVertexId
        ? (canvas.vertices ?? []).find((v) => v.uuid === args.connectFromVertexId)
        : undefined;
      if (prev && prev.x !== undefined && prev.width !== undefined) {
        x = x ?? Math.round(prev.x + prev.width + gapX);
        const prevMid = (prev.y ?? SPINE_MID_Y) + Math.floor((prev.height ?? size.height) / 2);
        y = y ?? Math.round(prevMid - size.height / 2);
      } else {
        x = x ?? SPINE_START_X;
        y = y ?? Math.round(SPINE_MID_Y - size.height / 2);
      }
    }

    const vertex = await this.placeVertex({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      symbolId,
      languageId: args.languageId,
      title: args.title,
      objectType: logicalType,
      x,
      y,
      width: size.width,
      height: size.height,
    });

    let edge: unknown = null;
    const vertexId = vertex.uuid;
    if (args.connectFromVertexId && vertexId) {
      edge = (
        await this.createCanvasEdge({
          repositoryId: args.repositoryId,
          modelId: args.modelId,
          fromVertexId: args.connectFromVertexId,
          toVertexId: vertexId,
          edgeType: args.edgeType ?? "flow",
          languageId: args.languageId,
        })
      ).data;
    }

    return {
      data: { symbolId, vertex, edge },
      methodologyNotes: [
        ...validation.methodologyNotes,
        "Placement avoids overlapping existing canvas vertices (auto-nudge if needed).",
      ],
      namingCheck: validation.namingCheck,
      reuseCandidates,
      configViolations: validation.configViolations,
      nextSuggestedTools:
        objectType === "activity"
          ? ["set_activity_performer", "set_step_io", "link_document"]
          : ["set_step_io", "link_document"],
    };
  }

  async createSymbol(args: {
    repositoryId: string;
    title: string;
    languageId: string;
    objectType?: string;
    owner?: string;
    group?: string;
    forceCreate?: boolean;
  }) {
    const logicalType = args.objectType ?? "activity";
    const objectType = toApiObjectType(logicalType);
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    const validation = validateProposedSymbol(this.pack, {
      objectType: logicalType,
      title: args.title,
      repoConfig,
    });

    let reuseCandidates: unknown[] = [];
    {
      const search = await this.reader.searchSymbols({
        repositoryId: args.repositoryId,
        query: args.title,
        objectType,
        maxResults: "20",
      });
      reuseCandidates = (search.symbols as unknown[]) ?? [];
      const exact = withTitle(search.symbols, args.title, args.languageId);
      if (exact?.uuid) {
        return {
          data: { symbolId: exact.uuid, created: false },
          methodologyNotes: [
            ...validation.methodologyNotes,
            "An object with the same name and type exists; it was reused. An object is stored once and may be shown in many places.",
          ],
          namingCheck: validation.namingCheck,
          reuseCandidates,
          configViolations: validation.configViolations,
        };
      }
    }

    const alt = alternativeSymbolFor(logicalType);
    const titles = await this.titlesForLanguages(args.repositoryId, args.languageId, args.title);
    const symbol = (await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/symbols",
      pathParams: { repositoryId: args.repositoryId },
      body: {
        objectType,
        ...(alt ? { alternativeSymbol: alt } : {}),
        titles,
        ...(args.owner ? { owner: args.owner } : {}),
        ...(args.group ? { group: args.group } : {}),
      },
    })) as { uuid?: string };
    if (!symbol.uuid) {
      throw new Error(`Failed to create symbol '${args.title}' (${objectType})`);
    }

    return {
      data: { symbolId: symbol.uuid, created: true },
      methodologyNotes: validation.methodologyNotes,
      namingCheck: validation.namingCheck,
      reuseCandidates,
      configViolations: validation.configViolations,
      nextSuggestedTools: ["reuse_symbol", "update_symbol_description"],
    };
  }

  async reuseSymbol(args: {
    repositoryId: string;
    modelId: string;
    symbolId: string;
    languageId: string;
    title?: string;
    objectType?: string;
    x?: number;
    y?: number;
  }) {
    const repoConfig = await this.getRepoConfig(args.repositoryId);
    // 2c8 answers a bare 400 to a language it does not know or a place left of or above the
    // canvas: neither is worth refusing for, so the default language and the edge are used.
    const known = await this.languageIds(args.repositoryId);
    const languageId = known.includes(args.languageId)
      ? args.languageId
      : ((await this.defaultLanguageId(args.repositoryId)) ?? args.languageId);
    let logicalType = args.objectType;
    if (!logicalType) {
      const symbol = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
        pathParams: { repositoryId: args.repositoryId, symbolId: args.symbolId },
      })) as { objectType?: string };
      logicalType = symbol.objectType ?? "activity";
    }
    const size = this.sizeFor(repoConfig, logicalType);
    const { distance } = this.layoutGaps(repoConfig);
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as { vertices?: unknown[] };

    const count = canvas.vertices?.length ?? 0;
    const vertex = await this.placeVertex({
      repositoryId: args.repositoryId,
      modelId: args.modelId,
      symbolId: args.symbolId,
      languageId,
      title: args.title ?? "Symbol",
      objectType: logicalType,
      x: Math.max(0, args.x ?? 80 + count * (size.width + distance.left)),
      y: Math.max(0, args.y ?? Y_BASE),
      width: size.width,
      height: size.height,
    });

    return {
      data: vertex,
      methodologyNotes: [
        "Reused existing symbol UUID — changes to the symbol propagate across models. Size from repository symbolsizes.",
        "Placement avoids overlapping existing canvas vertices (auto-nudge if needed).",
      ],
      nextSuggestedTools: ["set_activity_performer", "create_canvas_edge"],
    };
  }

  async createBreakdown(args: {
    repositoryId: string;
    modelId: string;
    body: Record<string, unknown>;
  }) {
    const created = await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      body: args.body,
    });
    return {
      data: created,
      methodologyNotes: [
        "Breakdown links this model as a detailing of a symbol or edge in another model.",
        'Preferred write body: { symbol: "<overviewSymbolUuid>" }. Prefer link_breakdown.',
      ],
      nextSuggestedTools: ["get_breakdowns", "get_process_flow"],
    };
  }

  /**
   * Remove a breakdown link from a DETAIL model. Does not delete the model or symbol.
   * Requires TWO_C8_ALLOW_WRITES (not ALLOW_DELETES).
   */
  async deleteBreakdown(args: { repositoryId: string; modelId: string; breakdownId: string }) {
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from/{breakdownId}",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        breakdownId: args.breakdownId,
      },
    });
    return {
      data: {
        ok: true as const,
        modelId: args.modelId,
        breakdownId: args.breakdownId,
      },
      methodologyNotes: [
        "Removed broken-down-from link only — detail model and overview symbol remain.",
        "Use get_breakdowns on the detail (or get_navigation_tree) to find breakdownId before delete.",
      ],
      nextSuggestedTools: ["get_breakdowns", "get_navigation_tree", "link_breakdown"],
    };
  }

  /**
   * Link a detail model as breakdown of an overview symbol (process chevron).
   * POST body is { symbol: overviewSymbolId } on the detail model.
   */
  async linkBreakdown(args: {
    repositoryId: string;
    detailModelId: string;
    overviewSymbolId: string;
  }) {
    try {
      const created = await this.client.request({
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from",
        pathParams: {
          repositoryId: args.repositoryId,
          modelId: args.detailModelId,
        },
        body: { symbol: args.overviewSymbolId },
      });
      return {
        data: created,
        methodologyNotes: [
          "Breakdown: detail model elaborates the overview process symbol (reuse same UUID on the map).",
        ],
        nextSuggestedTools: ["get_breakdowns", "describe_process_map"],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Idempotent: same symbol→detail link already present
      if (/\b409\b/.test(msg) || /already exists/i.test(msg)) {
        return {
          data: {
            alreadyLinked: true,
            detailModelId: args.detailModelId,
            overviewSymbolId: args.overviewSymbolId,
          },
          methodologyNotes: ["Breakdown already existed for this symbol/detail pair — left as-is."],
          nextSuggestedTools: ["get_breakdowns", "describe_process_map"],
        };
      }
      throw err;
    }
  }

  async createRepository(args: {
    name: string;
    languages: Array<{ name: string; locale: string; default?: boolean }>;
    template?: boolean;
    configuration?: string;
    owner?: string;
    directory?: string;
    colorScheme?: string;
    body?: Record<string, unknown>;
  }) {
    // The first language is the default unless another says so.
    const marked = args.languages.some((language) => language.default);
    const languages = args.languages.map((language, index) =>
      !marked && index === 0 ? { ...language, default: true } : language,
    );
    const created = await this.client.request({
      method: "POST",
      path: "/api/v1/repositories",
      body: {
        ...args.body,
        name: args.name,
        template: args.template ?? false,
        languages,
        ...(args.configuration ? { configuration: args.configuration } : {}),
        ...(args.owner ? { owner: args.owner } : {}),
        ...(args.directory ? { directory: args.directory } : {}),
        ...(args.colorScheme ? { colorScheme: args.colorScheme } : {}),
      },
    });
    return {
      data: created,
      methodologyNotes: [
        "Repository created with its languages and the description type Beskrivning/Description.",
      ],
      nextSuggestedTools: ["list_allowed_types", "propose_model_from_text", "apply_model_proposal"],
    };
  }
}
