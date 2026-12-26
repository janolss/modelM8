import { symbols as symbolResource } from "../../api/resources.js";
import { isClientError, type TwoC8Client } from "../../api/twoc8-client.js";
import type { MethodologyPack } from "../../methodology/loader.js";
import {
  extractQuickdrawDistance,
  labelPlacementForObjectType,
  loadRepoConfiguration,
  type OutsideLabelSide,
  outsideLabelAwayFromEdge,
  type QuickdrawDistance,
  resolveSymbolSize,
  type SymbolSizeSpec,
} from "../../methodology/rules-engine.js";
import { applySoftBreaks, stripSoftBreaks } from "../../util/soft-breaks.js";
import { pickTitle } from "../../util/titles.js";
import { RecoveryError } from "../../util/tool-result.js";
import { ProcessReader } from "../process-reader.js";
import { layoutBottomSatellites } from "../satellite-layout.js";
import {
  findFreePlacement,
  findFreePlacementOnSpine,
  isFlowEdgeType,
  orthogonalPoints,
} from "./canvas-geometry.js";
import {
  type CachedCanvas,
  type CachedCanvasVertex,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  LABEL_CHAR_WIDTH,
  LABEL_LINE_HEIGHT,
  LABEL_OUTSIDE_GAP,
  LABEL_OUTSIDE_MAX_WIDTH,
} from "./constants.js";
import { alternativeSymbolFor, toApiObjectType } from "./object-type-map.js";

/**
 * The symbol with this title in this language. A symbol that lacks the language is compared by the
 * title it is shown with.
 */
export function withTitle(symbols: unknown, title: string, languageId: string) {
  const plain = (value: string) => stripSoftBreaks(value).trim().toLowerCase();
  const found = symbols as Array<{
    uuid?: string;
    title?: string;
    titles?: Record<string, { title?: string } | undefined>;
  }>;
  // In the language written first; an object carrying the name in another language is still it.
  return (
    found.find((s) => plain(s.titles?.[languageId]?.title || s.title || "") === plain(title)) ??
    found.find((s) =>
      Object.values(s.titles ?? {}).some((t) => plain(t?.title ?? "") === plain(title)),
    )
  );
}

/** retargetVertexSymbol found the vertex changed since the caller's scan; nothing was changed. */
export class VertexChangedError extends Error {
  constructor(
    readonly reason: "gone" | "other-symbol" | "breakdowns",
    message: string,
  ) {
    super(message);
    this.name = "VertexChangedError";
  }
}

/**
 * Shared state and primitives of ProcessWriter: caches, languages and titles, sizes and label
 * bounds, placing a vertex, creating an edge, and rolling back a created model.
 */
export abstract class WriterBase {
  protected readonly reader: ProcessReader;
  protected readonly configCache = new Map<string, unknown | null>();
  /** repositoryId → default language UUID (null = unresolved). */
  protected readonly defaultLanguageCache = new Map<string, string | null>();
  /** repositoryId → language UUIDs */
  protected readonly languageIdsCache = new Map<string, string[]>();
  /** `${repositoryId}:${modelId}` → last fetched/updated canvas (collision + edge routing). */
  protected readonly canvasCache = new Map<string, CachedCanvas>();

  constructor(
    protected readonly client: TwoC8Client,
    protected readonly pack: MethodologyPack,
  ) {
    this.reader = new ProcessReader(client);
  }

  protected canvasCacheKey(repositoryId: string, modelId: string): string {
    return `${repositoryId}:${modelId}`;
  }

  protected invalidateCanvas(repositoryId: string, modelId: string): void {
    this.canvasCache.delete(this.canvasCacheKey(repositoryId, modelId));
  }

  protected async getCanvas(
    repositoryId: string,
    modelId: string,
    opts?: { force?: boolean },
  ): Promise<CachedCanvas> {
    const key = this.canvasCacheKey(repositoryId, modelId);
    if (!opts?.force) {
      const hit = this.canvasCache.get(key);
      if (hit) return hit;
    }
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: { repositoryId, modelId },
    })) as CachedCanvas;
    this.canvasCache.set(key, canvas);
    return canvas;
  }

  protected rememberPlacedVertex(
    repositoryId: string,
    modelId: string,
    vertex: CachedCanvasVertex,
  ): void {
    const key = this.canvasCacheKey(repositoryId, modelId);
    const cur = this.canvasCache.get(key);
    if (!cur) return;
    const vertices = [...(cur.vertices ?? [])];
    if (vertex.uuid) {
      const idx = vertices.findIndex((v) => v.uuid === vertex.uuid);
      if (idx >= 0) vertices[idx] = { ...vertices[idx], ...vertex };
      else vertices.push(vertex);
    } else {
      vertices.push(vertex);
    }
    this.canvasCache.set(key, { ...cur, vertices });
  }

  protected async getRepoConfig(repositoryId: string): Promise<unknown | null> {
    if (this.configCache.has(repositoryId)) {
      return this.configCache.get(repositoryId) ?? null;
    }
    const config = await loadRepoConfiguration(this.client, repositoryId);
    this.configCache.set(repositoryId, config);
    return config;
  }

  /**
   * Repo default language UUID. 2c8 requires label bounds (and prefers titles)
   * for the default language even when writing another languageId.
   */
  protected async defaultLanguageId(repositoryId: string): Promise<string | undefined> {
    if (this.defaultLanguageCache.has(repositoryId)) {
      return this.defaultLanguageCache.get(repositoryId) ?? undefined;
    }
    const page = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/languages",
      pathParams: { repositoryId },
    })) as {
      data?: Array<{ uuid?: string; defaultLanguage?: boolean }>;
    };
    const data = page.data ?? [];
    const id = data.find((l) => l.defaultLanguage)?.uuid ?? data[0]?.uuid ?? null;
    this.defaultLanguageCache.set(repositoryId, id);
    return id ?? undefined;
  }

  /** All language UUIDs in the repository (for edge-label mirrors). */
  protected async languageIds(repositoryId: string): Promise<string[]> {
    const cached = this.languageIdsCache.get(repositoryId);
    if (cached) return cached;
    const page = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/languages",
      pathParams: { repositoryId },
    })) as {
      data?: Array<{ uuid?: string }>;
    };
    const ids = (page.data ?? []).map((l) => l.uuid).filter((id): id is string => Boolean(id));
    this.languageIdsCache.set(repositoryId, ids);
    return ids;
  }

  /**
   * Both title and rawTitle must be set for GUI language switching.
   * GUI renders rawTitle; API/MCP often surface title — mismatch = SV on canvas, EN in API.
   *
   * Translation status (non-default language):
   * - `translated: true`  = confirmed translation → GUI globe / "needs translation" OFF
   * - `translated: false` = not translated / pending → GUI globe ON
   * Default language omits the field. Do not send `translated` on create (400).
   * After an explicit translation write, use titleEntryConfirmed (sets true).
   */
  protected titleEntry(title: string): { title: string; rawTitle: string } {
    const plain = stripSoftBreaks(title).trim();
    return { title: plain, rawTitle: applySoftBreaks(title) };
  }

  /** Explicit symbol translation/edit: title + rawTitle + mark as translated. */
  protected titleEntryConfirmed(title: string): {
    title: string;
    rawTitle: string;
    translated: true;
  } {
    return { ...this.titleEntry(title), translated: true };
  }

  /**
   * Model titles: API rejects rawTitle on MtbModelDto — title (+ optional translated) only.
   */
  protected modelTitleEntryConfirmed(title: string): {
    title: string;
    translated: true;
  } {
    return {
      title: stripSoftBreaks(title).trim(),
      translated: true,
    };
  }

  /**
   * Titles for symbol create (includes rawTitle). Always mirrors to default language.
   * Do not use for models — they reject rawTitle.
   */
  protected async titlesForLanguages(
    repositoryId: string,
    languageId: string,
    title: string,
    rawTitle?: string,
  ): Promise<Record<string, { title: string; rawTitle: string }>> {
    const entry =
      rawTitle !== undefined
        ? {
            title: stripSoftBreaks(title).trim(),
            rawTitle: applySoftBreaks(rawTitle),
          }
        : this.titleEntry(title);
    const titles: Record<string, { title: string; rawTitle: string }> = {
      [languageId]: entry,
    };
    const def = await this.defaultLanguageId(repositoryId);
    if (def && def !== languageId) {
      titles[def] = { ...entry };
    }
    return titles;
  }

  /** Model create/update titles: title only, mirrored to default language. */
  protected async modelTitlesForLanguages(
    repositoryId: string,
    languageId: string,
    title: string,
  ): Promise<Record<string, { title: string }>> {
    const entry = { title: stripSoftBreaks(title).trim() };
    const titles: Record<string, { title: string }> = {
      [languageId]: entry,
    };
    const def = await this.defaultLanguageId(repositoryId);
    if (def && def !== languageId) {
      titles[def] = { ...entry };
    }
    return titles;
  }

  /** Label bounds always include default language when languageId differs. */
  protected async labelsForLanguages<T>(
    repositoryId: string,
    languageId: string,
    label: T,
  ): Promise<Record<string, T>> {
    const labels: Record<string, T> = { [languageId]: label };
    const def = await this.defaultLanguageId(repositoryId);
    if (def && def !== languageId) {
      labels[def] = label;
    }
    return labels;
  }

  protected sizeFor(repositoryConfig: unknown | null, objectType: string): SymbolSizeSpec {
    return resolveSymbolSize(objectType, repositoryConfig);
  }

  protected layoutGaps(repositoryConfig: unknown | null): {
    distance: QuickdrawDistance;
  } {
    const distance = extractQuickdrawDistance(repositoryConfig) ?? {
      top: 30,
      left: 40,
      bottom: 30,
      right: 40,
    };
    return { distance };
  }

  /**
   * Size label box so long titles wrap to ~2+ lines (like UI double-click).
   * Soft breaks ("¬" / U+00AD) are preferred wrap points, same as in 2c8.
   */
  protected measureOutsideLabel(title: string): { width: number; height: number } {
    const raw = applySoftBreaks(title);
    // Soft hyphen and whitespace are break opportunities; ¬ already normalized
    const words = raw
      .split(/[\s\u00AD]+/)
      .map((w) => stripSoftBreaks(w))
      .filter(Boolean);
    if (words.length === 0) {
      return { width: 40, height: LABEL_LINE_HEIGHT };
    }
    const maxWidth = LABEL_OUTSIDE_MAX_WIDTH;
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length * LABEL_CHAR_WIDTH <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
        }
        current = word;
      }
    }
    if (current) {
      lines.push(current);
    }
    const longest = Math.max(...lines.map((l) => l.length), 4);
    const width = Math.max(40, Math.min(maxWidth, Math.ceil(longest * LABEL_CHAR_WIDTH)));
    const height = Math.max(LABEL_LINE_HEIGHT, lines.length * LABEL_LINE_HEIGHT);
    return { width, height };
  }

  protected labelBounds(args: {
    objectType: string;
    title: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** Override outside side (e.g. away from vertical edge). */
    outsideLabelSide?: OutsideLabelSide;
  }): {
    centerLabel: boolean;
    label: { x: number; y: number; width: number; height: number };
  } {
    const size = { width: args.width, height: args.height };
    const base = labelPlacementForObjectType(args.objectType, size);
    if (base === "inside") {
      const pad = 2;
      return {
        centerLabel: false,
        label: {
          x: args.x + pad,
          y: args.y + pad,
          width: Math.max(20, args.width - pad * 2),
          height: Math.max(16, args.height - pad * 2),
        },
      };
    }

    const side: OutsideLabelSide = args.outsideLabelSide ?? base;
    const { width: labelWidth, height: labelHeight } = this.measureOutsideLabel(args.title);
    const gap = LABEL_OUTSIDE_GAP;

    if (side === "above") {
      return {
        centerLabel: false,
        label: {
          x: args.x + Math.floor((args.width - labelWidth) / 2),
          y: args.y - gap - labelHeight,
          width: labelWidth,
          height: labelHeight,
        },
      };
    }
    if (side === "left") {
      return {
        centerLabel: false,
        label: {
          x: args.x - gap - labelWidth,
          y: args.y + Math.floor((args.height - labelHeight) / 2),
          width: labelWidth,
          height: labelHeight,
        },
      };
    }
    if (side === "right") {
      return {
        centerLabel: false,
        label: {
          x: args.x + args.width + gap,
          y: args.y + Math.floor((args.height - labelHeight) / 2),
          width: labelWidth,
          height: labelHeight,
        },
      };
    }
    // below (default for small icons)
    return {
      centerLabel: false,
      label: {
        x: args.x + Math.floor((args.width - labelWidth) / 2),
        y: args.y + args.height + gap,
        width: labelWidth,
        height: labelHeight,
      },
    };
  }

  /**
   * Permanently delete a model. Gated by TWO_C8_ALLOW_DELETES (tool registration).
   * Also used internally to roll back empty shells after failed canvas populate.
   */
  async deleteModel(args: { repositoryId: string; modelId: string }) {
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    });
    return {
      data: {
        deleted: true,
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      methodologyNotes: [
        "Model deleted via DELETE /repositories/{repositoryId}/models/{modelId}. This is irreversible.",
      ],
      nextSuggestedTools: ["find_models", "list_repositories"],
    };
  }

  /** Normalize edge type aliases to API UPPER_SNAKE values. */
  protected toApiEdgeType(edgeType: string): string {
    const key = edgeType
      .trim()
      .toLowerCase()
      .replace(/[_\s-]/g, "");
    const map: Record<string, string> = {
      flow: "FLOW",
      raciresponsible: "RACI_RESPONSIBLE",
      responsible: "RACI_RESPONSIBLE",
      controls: "CONTROLS",
      control: "CONTROLS",
      isusedby: "IS_USED_BY",
      usedby: "IS_USED_BY",
      isfollowedby: "IS_FOLLOWED_BY",
      followedby: "IS_FOLLOWED_BY",
    };
    if (map[key]) return map[key];
    if (edgeType.includes("_")) return edgeType.toUpperCase();
    return edgeType.toUpperCase();
  }

  /** @see layoutBottomSatellites in satellite-layout.ts */
  protected layoutBottomSatellites(
    args: Parameters<typeof layoutBottomSatellites>[0],
  ): Map<string, { x: number; y: number }> {
    return layoutBottomSatellites(args);
  }

  /**
   * Pack satellites along one side of an activity without overlap.
   */
  protected packAroundActivity(args: {
    activity: { x: number; y: number; width: number; height: number };
    side: "top" | "bottom" | "left" | "right";
    items: Array<{ width: number; height: number }>;
    gap: number;
  }): Array<{ x: number; y: number }> {
    const { activity, side, items, gap } = args;
    if (items.length === 0) {
      return [];
    }
    if (side === "bottom" || side === "top") {
      const totalW = items.reduce((s, it) => s + it.width, 0) + gap * (items.length - 1);
      let x = activity.x + Math.floor(activity.width / 2) - Math.floor(totalW / 2);
      const maxH = Math.max(...items.map((it) => it.height));
      const y = side === "bottom" ? activity.y + activity.height + gap : activity.y - gap - maxH;
      return items.map((it) => {
        const pos = {
          x: Math.round(x),
          y: side === "bottom" ? Math.round(y) : Math.round(activity.y - gap - it.height),
        };
        x += it.width + gap;
        return pos;
      });
    }
    // left / right
    const totalH = items.reduce((s, it) => s + it.height, 0) + gap * (items.length - 1);
    let y = activity.y + Math.floor(activity.height / 2) - Math.floor(totalH / 2);
    const maxW = Math.max(...items.map((it) => it.width));
    return items.map((it) => {
      const pos = {
        x:
          side === "right"
            ? Math.round(activity.x + activity.width + gap)
            : Math.round(activity.x - gap - it.width),
        y: Math.round(y),
      };
      void maxW;
      y += it.height + gap;
      return pos;
    });
  }

  async createCanvasEdge(args: {
    repositoryId: string;
    modelId: string;
    fromVertexId: string;
    toVertexId: string;
    edgeType: string;
    languageId: string;
    /** Edge label text (e.g. Ja/Nej on gateway branches). */
    label?: string;
  }) {
    const edgeType = this.toApiEdgeType(args.edgeType);
    const canvas = await this.getCanvas(args.repositoryId, args.modelId);
    const from = (canvas.vertices ?? []).find((v) => v.uuid === args.fromVertexId);
    const to = (canvas.vertices ?? []).find((v) => v.uuid === args.toVertexId);
    const points = orthogonalPoints(from ?? {}, to ?? {}, edgeType);
    const midX = Math.floor(((points[0]?.x ?? 0) + (points[points.length - 1]?.x ?? 0)) / 2);
    const midY = Math.floor(((points[0]?.y ?? 0) + (points[points.length - 1]?.y ?? 0)) / 2) - 10;
    const labelText = (args.label ?? "").trim();
    const labelWidth = Math.max(40, Math.min(120, Math.ceil(labelText.length * 6) + 12));
    const edgeLabelBase = {
      title: labelText,
      rawTitle: labelText,
      x: midX - Math.floor(labelWidth / 2),
      y: midY,
      width: labelWidth,
      height: 20,
    };
    // Mirror label to every repo language. Default omits `translated`; all others get
    // translated:true so Ja/Nej (and other edge texts) do not leave GUI globes ON.
    const defLang = await this.defaultLanguageId(args.repositoryId);
    const langIds = await this.languageIds(args.repositoryId);
    const labels: Record<string, Record<string, unknown>> = {};
    const ids =
      langIds.length > 0
        ? langIds
        : [args.languageId, defLang].filter((id): id is string => Boolean(id));
    for (const langId of new Set(ids)) {
      labels[langId] =
        defLang && langId === defLang
          ? { ...edgeLabelBase }
          : { ...edgeLabelBase, translated: true };
    }

    const edge = await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/edges",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      body: {
        fromVertex: args.fromVertexId,
        toVertex: args.toVertexId,
        edgeType,
        points,
        labels,
      },
    });
    // Keep vertex cache for subsequent placeVertex collision checks; edges are not needed there.
    return {
      data: edge,
      methodologyNotes: [
        `Created canvas edge type=${edgeType}${labelText ? ` label="${labelText}"` : ""}. Common types: FLOW, RACI_RESPONSIBLE, CONTROLS, IS_USED_BY, IS_FOLLOWED_BY.`,
        ...(isFlowEdgeType(edgeType)
          ? ["FLOW on process/activity: enter left edge, leave right edge (never top/bottom)."]
          : []),
      ],
      nextSuggestedTools: ["get_process_flow", "describe_process", "review_process_model"],
    };
  }

  /**
   * Resolve or create a symbol by title (reuse-first), return symbolId.
   * preferredSymbolId / cache (reuseHints) win over search+create.
   */
  protected async resolveOrCreateSymbol(args: {
    repositoryId: string;
    languageId: string;
    title: string;
    objectType: string;
    owner?: string;
    group?: string;
    cache: Map<string, string>;
    preferredSymbolId?: string;
  }): Promise<string> {
    const apiType = toApiObjectType(args.objectType);
    const plainTitle = stripSoftBreaks(args.title).trim();
    const rawTitle = applySoftBreaks(args.title);
    const cacheKey = `${apiType}::${plainTitle.toLowerCase()}`;
    const preferred =
      args.preferredSymbolId ??
      args.cache.get(cacheKey) ??
      args.cache.get(plainTitle.toLowerCase());
    if (preferred) {
      args.cache.set(cacheKey, preferred);
      return preferred;
    }

    const search = await this.reader.searchSymbols({
      repositoryId: args.repositoryId,
      query: plainTitle,
      objectType: apiType,
      maxResults: "20",
    });
    const exact = withTitle(search.symbols, args.title, args.languageId);
    if (exact?.uuid) {
      args.cache.set(cacheKey, exact.uuid);
      return exact.uuid;
    }

    const alt = alternativeSymbolFor(args.objectType);
    const titles = await this.titlesForLanguages(
      args.repositoryId,
      args.languageId,
      plainTitle,
      // Soft hyphen (UI "¬") so 2c8 wraps compound labels compactly
      rawTitle,
    );
    const symbol = (await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/symbols",
      pathParams: { repositoryId: args.repositoryId },
      body: {
        objectType: apiType,
        ...(alt ? { alternativeSymbol: alt } : {}),
        titles,
        ...(args.owner ? { owner: args.owner } : {}),
        ...(args.group ? { group: args.group } : {}),
      },
    })) as { uuid?: string };
    if (!symbol.uuid) {
      throw new Error(`Failed to create symbol '${plainTitle}' (${apiType})`);
    }
    args.cache.set(cacheKey, symbol.uuid);
    return symbol.uuid;
  }

  protected async placeVertex(args: {
    repositoryId: string;
    modelId: string;
    symbolId: string;
    languageId: string;
    title: string;
    objectType: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    /**
     * Side of this symbol where the primary relation attaches.
     * Outside labels are placed on the opposite side.
     */
    edgeAttachSide?: "top" | "bottom" | "left" | "right";
    outsideLabelSide?: OutsideLabelSide;
    /**
     * In-batch boxes not yet on the canvas. Mutated when a free slot is taken.
     */
    reserved?: Array<{ x: number; y: number; width: number; height: number }>;
    /** Skip overlap nudge (rare; default false). */
    allowOverlap?: boolean;
    /** Keep Y fixed (FLOW spine); only nudge X on collision. */
    spineAlign?: boolean;
  }): Promise<{ uuid?: string; x?: number; y?: number; width?: number; height?: number }> {
    const width = args.width ?? DEFAULT_WIDTH;
    const height = args.height ?? DEFAULT_HEIGHT;

    let x = Math.round(args.x);
    let y = Math.round(args.y);
    if (!args.allowOverlap) {
      const canvas = await this.getCanvas(args.repositoryId, args.modelId);
      const occupied = [
        ...(canvas.vertices ?? []).map((v) => ({
          x: v.x ?? 0,
          y: v.y ?? 0,
          width: v.width ?? DEFAULT_WIDTH,
          height: v.height ?? DEFAULT_HEIGHT,
        })),
        ...(args.reserved ?? []),
      ];
      const free = args.spineAlign
        ? findFreePlacementOnSpine(occupied, x, y, width, height)
        : findFreePlacement(occupied, x, y, width, height);
      x = free.x;
      y = free.y;
      args.reserved?.push({ x, y, width, height });
    } else {
      args.reserved?.push({ x, y, width, height });
    }

    const outsideLabelSide =
      args.outsideLabelSide ??
      (args.edgeAttachSide ? outsideLabelAwayFromEdge(args.edgeAttachSide) : undefined);
    const { centerLabel, label } = this.labelBounds({
      objectType: args.objectType,
      title: args.title,
      x,
      y,
      width,
      height,
      outsideLabelSide,
    });
    // 2c8 requires bounds for the repo default language even when writing another languageId.
    const labels = await this.labelsForLanguages(args.repositoryId, args.languageId, label);
    const created = (await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      body: {
        x,
        y,
        width,
        height,
        symbol: args.symbolId,
        centerLabel,
        // Bounds required; title comes from the symbol (cannot set label title on create).
        labels,
      },
    })) as { uuid?: string; x?: number; y?: number; width?: number; height?: number };
    this.rememberPlacedVertex(args.repositoryId, args.modelId, {
      uuid: created.uuid,
      x: created.x ?? x,
      y: created.y ?? y,
      width: created.width ?? width,
      height: created.height ?? height,
      objectType: args.objectType,
      symbol: args.symbolId,
    });
    return created;
  }

  /** Best-effort delete of a model we just created when later steps fail. */
  protected async rollbackCreatedModel(
    repositoryId: string,
    modelId: string,
    cause: unknown,
  ): Promise<never> {
    const message = cause instanceof Error ? cause.message : String(cause);
    try {
      await this.deleteModel({ repositoryId, modelId });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new RecoveryError(
        `${message} (Failed to roll back model ${modelId} (repo=${repositoryId}): ${reason})`,
        { createdModelId: modelId },
      );
    }
    throw new Error(
      `${message} (Rolled back model ${modelId} after failed populate (repo=${repositoryId}).)`,
      { cause },
    );
  }

  protected async resolveSymbolObjectType(
    repositoryId: string,
    symbolId: string,
  ): Promise<string | undefined> {
    try {
      const symbol = await symbolResource.get(this.client, repositoryId, symbolId, "SIMPLE");
      return symbol.objectType;
    } catch (error) {
      // Only a 4xx falls back to the default type; any other failure stops the write.
      if (isClientError(error)) return undefined;
      throw error;
    }
  }

  protected async resolveSymbolTitle(
    repositoryId: string,
    symbolId: string,
    languageId: string,
  ): Promise<string | undefined> {
    try {
      const symbol = await symbolResource.get(this.client, repositoryId, symbolId);
      return pickTitle(symbol.titles, languageId) ?? pickTitle(symbol.titles);
    } catch (error) {
      if (isClientError(error)) return undefined;
      throw error;
    }
  }
}
