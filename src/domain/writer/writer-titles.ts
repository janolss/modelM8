import { pageBatches } from "../../api/paginate.js";
import { symbols } from "../../api/resources.js";
import { mapWithConcurrency } from "../../util/concurrency.js";
import { type NamedObject, sameName, twinsOf } from "../object-twins.js";
import { WRITE_IO_CONCURRENCY } from "./constants.js";
import { WriterModel } from "./writer-model.js";

/**
 * Titles and translations of symbols, models and edge labels.
 */
export abstract class WriterTitles extends WriterModel {
  /**
   * Update model and/or symbol titles for one or more languages (PATCH titles map).
   * Prefer `items` to batch many symbols in one tool call.
   */
  /**
   * A title belongs to a symbol only when the caller knows the symbol's current title. A wrong
   * id would otherwise put a title on another symbol without anyone noticing.
   */
  protected async wrongSymbol(
    repositoryId: string,
    symbolId: string,
    currentTitle: string | undefined,
  ): Promise<string | undefined> {
    const norm = (t: string | undefined) =>
      (t ?? "").replace(/­/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!norm(currentTitle)) {
      return `currentTitle is required with symbolId: pass the symbol's current title (in any language) so a wrong id is caught. Nothing was written for symbol ${symbolId}.`;
    }
    const symbol = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
      pathParams: { repositoryId, symbolId },
      query: { projection: "ALL" },
    })) as { titles?: Record<string, { title?: string } | undefined> };
    const actual = Object.values(symbol.titles ?? {})
      .map((t) => norm(t?.title))
      .filter(Boolean);
    if (actual.includes(norm(currentTitle))) return undefined;
    const shown = [
      ...new Set(
        Object.values(symbol.titles ?? {})
          .map((t) => t?.title)
          .filter(Boolean),
      ),
    ];
    return `Symbol ${symbolId} is titled ${shown.map((t) => `"${t}"`).join(" / ") || "(untitled)"}, not "${currentTitle}". Wrong id? Nothing was written for it.`;
  }

  async updateTitles(args: {
    repositoryId: string;
    languageId?: string;
    title?: string;
    modelId?: string;
    symbolId?: string;
    /** Canvas edge UUID — requires modelId; updates FLOW label text + translated:true. */
    edgeId?: string;
    /** The symbol's current title in any language; required with symbolId (guards against a wrong id). */
    currentTitle?: string;
    /** Optional extra language slots in the same call. */
    titles?: Record<string, string>;
    /**
     * Batch: update many models/symbols/edges in one call.
     * Each item may override languageId/titles; falls back to top-level.
     */
    items?: Array<{
      modelId?: string;
      symbolId?: string;
      edgeId?: string;
      title: string;
      currentTitle?: string;
      languageId?: string;
      titles?: Record<string, string>;
    }>;
  }) {
    if (args.items?.length && (args.title || args.modelId || args.symbolId || args.edgeId)) {
      throw new Error(
        "Nothing was written to 2c8. With items, put every target and title inside items.",
      );
    }
    const batch =
      args.items && args.items.length > 0
        ? args.items
        : [
            {
              modelId: args.modelId,
              symbolId: args.symbolId,
              edgeId: args.edgeId,
              title: args.title ?? "",
              currentTitle: args.currentTitle,
              languageId: args.languageId,
              titles: args.titles,
            },
          ];

    // Names taken by the repository's objects, and those this batch has given so far.
    const objects: NamedObject[] = batch.some((item) => item.symbolId && !item.edgeId)
      ? await symbols.list(this.client, args.repositoryId)
      : [];
    const taken = (symbolId: string, titles: string[]): string | undefined => {
      const object = objects.find((o) => o.uuid === symbolId);
      if (!object) return undefined;
      const had = new Set(Object.values(object.titles ?? {}).map((t) => sameName(t?.title ?? "")));
      const fresh = titles.filter((title) => !had.has(sameName(title)));
      const twin = twinsOf(objects, object, fresh)[0];
      if (!twin) {
        object.titles = {
          ...object.titles,
          ...Object.fromEntries(fresh.map((title) => [`new:${title}`, { title }])),
        };
        return undefined;
      }
      return `"${fresh.join('" / "')}" is already the name of object ${twin.uuid} of the same type. An object is stored once: show that object instead (retarget_vertex_symbol), or give a name that says what sets this one apart. Nothing was written for symbol ${symbolId}.`;
    };

    // Bounded concurrency — sequential PATCH was the bottleneck for translation batches.
    const updated = await mapWithConcurrency(batch, WRITE_IO_CONCURRENCY, async (item) => {
      if (!item.modelId && !item.symbolId && !item.edgeId) {
        return {
          ok: false as const,
          error: "item requires modelId, symbolId, and/or edgeId",
        };
      }
      if (item.edgeId && !item.modelId) {
        return {
          edgeId: item.edgeId,
          ok: false as const,
          error: "edgeId requires modelId (canvas edge lives on a model)",
        };
      }
      const languageId = item.languageId ?? args.languageId;
      if (!languageId) {
        return {
          modelId: item.modelId,
          symbolId: item.symbolId,
          edgeId: item.edgeId,
          ok: false as const,
          error: "languageId required (top-level or per item)",
        };
      }
      if (!item.title?.trim()) {
        return {
          modelId: item.modelId,
          symbolId: item.symbolId,
          edgeId: item.edgeId,
          ok: false as const,
          error: "title required",
        };
      }
      try {
        if (item.symbolId && !item.edgeId) {
          const wrong = await this.wrongSymbol(args.repositoryId, item.symbolId, item.currentTitle);
          const stated = [item.title, ...Object.values(item.titles ?? {})];
          const refusal = wrong ?? taken(item.symbolId, stated);
          if (refusal) {
            return {
              modelId: item.modelId,
              symbolId: item.symbolId,
              edgeId: item.edgeId,
              ok: false as const,
              error: refusal,
            };
          }
        }
        if (item.edgeId && item.modelId) {
          await this.patchCanvasEdgeLabel({
            repositoryId: args.repositoryId,
            modelId: item.modelId,
            edgeId: item.edgeId,
            languageId,
            title: item.title,
            titles: item.titles,
          });
          this.invalidateCanvas(args.repositoryId, item.modelId);
        } else if (item.modelId) {
          const modelTitles: Record<string, { title: string; translated: true }> = {
            [languageId]: this.modelTitleEntryConfirmed(item.title),
          };
          for (const [lang, t] of Object.entries(item.titles ?? {})) {
            if (t?.trim()) modelTitles[lang] = this.modelTitleEntryConfirmed(t);
          }
          await this.client.request({
            method: "PATCH",
            path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
            pathParams: {
              repositoryId: args.repositoryId,
              modelId: item.modelId,
            },
            body: { titles: modelTitles },
          });
        }
        if (item.symbolId) {
          const symbolTitles: Record<
            string,
            { title: string; rawTitle: string; translated: true }
          > = {
            [languageId]: this.titleEntryConfirmed(item.title),
          };
          for (const [lang, t] of Object.entries(item.titles ?? {})) {
            if (t?.trim()) symbolTitles[lang] = this.titleEntryConfirmed(t);
          }
          await this.client.request({
            method: "PATCH",
            path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
            pathParams: {
              repositoryId: args.repositoryId,
              symbolId: item.symbolId,
            },
            body: { titles: symbolTitles },
          });
        }
        return {
          modelId: item.modelId,
          symbolId: item.symbolId,
          edgeId: item.edgeId,
          ok: true as const,
        };
      } catch (err) {
        return {
          modelId: item.modelId,
          symbolId: item.symbolId,
          edgeId: item.edgeId,
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });

    const okCount = updated.filter((u) => u.ok).length;
    if (okCount === 0) {
      const errors = updated.map((u) => ("error" in u ? u.error : "")).filter(Boolean);
      throw new Error(`No title was updated: ${[...new Set(errors)].join("; ")}`);
    }
    return {
      data: { updated, okCount, failedCount: updated.length - okCount, total: updated.length },
      methodologyNotes: [
        "Writes title + rawTitle and sets translated:true (marks language as translated — clears GUI globe).",
        "Batch via items[{ modelId|symbolId|edgeId+modelId, title, languageId? }] — one call for all translations.",
        "Canvas edge labels (Ja/Nej): items[{ modelId, edgeId, title }] — edgeId from describe_process outgoing[].edgeId.",
        "Pass Swedish languageId to add Swedish without changing English.",
        "Symbol title is shared across models; model title is per-model.",
        "To only flip the flag on existing titles without rewriting text: confirm_translations (includes edges).",
      ],
      nextSuggestedTools: ["confirm_translations", "list_untranslated_symbols", "search_symbols"],
    };
  }

  /** PATCH one canvas edge label (title/rawTitle + translated:true) via /canvas. */
  protected async patchCanvasEdgeLabel(args: {
    repositoryId: string;
    modelId: string;
    edgeId: string;
    languageId: string;
    title: string;
    titles?: Record<string, string>;
  }) {
    const canvas = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
    })) as {
      edges?: Array<{
        uuid?: string;
        points?: Array<{ x?: number; y?: number }>;
        breakdowns?: unknown[];
        labels?: Record<string, Record<string, unknown>>;
      }>;
    };
    const edge = (canvas.edges ?? []).find((e) => e.uuid === args.edgeId);
    if (!edge?.uuid) {
      throw new Error(`edgeId ${args.edgeId} not found on model canvas`);
    }
    const defLang = await this.defaultLanguageId(args.repositoryId);
    const existing = edge.labels ?? {};
    const sample = Object.values(existing)[0] as
      | { x?: number; y?: number; width?: number; height?: number }
      | undefined;
    const nextLabels: Record<string, Record<string, unknown>> = { ...existing };

    const writeLang = (langId: string, text: string) => {
      const plain = text.trim();
      const prev = (nextLabels[langId] ?? sample ?? {}) as Record<string, unknown>;
      const width = Math.max(40, Math.min(120, Math.ceil(plain.length * 6) + 12));
      nextLabels[langId] = {
        ...prev,
        title: plain,
        rawTitle: plain,
        width: typeof prev.width === "number" ? prev.width : width,
        height: typeof prev.height === "number" ? prev.height : 20,
        x: typeof prev.x === "number" ? prev.x : (sample?.x ?? 0),
        y: typeof prev.y === "number" ? prev.y : (sample?.y ?? 0),
        ...(defLang && langId === defLang ? {} : { translated: true }),
      };
    };

    writeLang(args.languageId, args.title);
    for (const [lang, t] of Object.entries(args.titles ?? {})) {
      if (t?.trim()) writeLang(lang, t);
    }

    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
      },
      body: {
        edges: [
          {
            uuid: edge.uuid,
            points: edge.points ?? [],
            labels: nextLabels,
            breakdowns: edge.breakdowns ?? [],
          },
        ],
      },
    });
  }

  /**
   * Mark existing titles as translated (translated:true) without changing text.
   * Fixes GUI globes after earlier writes that incorrectly set translated:false.
   */
  async confirmTranslations(args: {
    repositoryId: string;
    languageId: string;
    /** When true, also PATCH model titles. Default true. */
    includeModels?: boolean;
    maxSymbols?: number;
  }) {
    const max = args.maxSymbols ?? 2000;
    const updated: Array<{
      kind: "symbol" | "model";
      id: string;
      ok: boolean;
      error?: string;
      skipped?: string;
    }> = [];
    const original = await this.defaultLanguageId(args.repositoryId).catch(() => undefined);
    const compareLanguageId = original !== args.languageId ? original : undefined;
    let identicalTitles = 0;
    function countCopy(titles?: Record<string, { title?: string }>) {
      const title = titles?.[args.languageId]?.title?.trim();
      if (compareLanguageId && title && title === titles?.[compareLanguageId]?.title?.trim())
        identicalTitles++;
    }
    let confirmedSymbols = 0;

    for await (const { rows: batch } of pageBatches<{
      uuid?: string;
      titles?: Record<string, { title?: string; rawTitle?: string; translated?: boolean }>;
    }>(this.client, {
      path: "/api/v1/repositories/{repositoryId}/symbols",
      pathParams: { repositoryId: args.repositoryId },
      query: { projection: "ALL" },
    })) {
      if (confirmedSymbols >= max) break;

      for (const s of batch) {
        if (!s.uuid) continue;
        if (confirmedSymbols >= max) break;
        countCopy(s.titles);
        const entry = s.titles?.[args.languageId];
        if (!entry?.title?.trim()) {
          updated.push({
            kind: "symbol",
            id: s.uuid,
            ok: false,
            skipped: "missing-title",
          });
          continue;
        }
        if (entry.translated === true) {
          updated.push({
            kind: "symbol",
            id: s.uuid,
            ok: true,
            skipped: "already-true",
          });
          continue;
        }
        try {
          const title = entry.title.trim();
          const rawTitle = (entry.rawTitle ?? title).trim();
          await this.client.request({
            method: "PATCH",
            path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
            pathParams: {
              repositoryId: args.repositoryId,
              symbolId: s.uuid,
            },
            body: {
              titles: {
                [args.languageId]: {
                  title,
                  rawTitle,
                  translated: true,
                },
              },
            },
          });
          confirmedSymbols += 1;
          updated.push({ kind: "symbol", id: s.uuid, ok: true });
        } catch (err) {
          updated.push({
            kind: "symbol",
            id: s.uuid,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    if (args.includeModels !== false) {
      for await (const { rows: batch } of pageBatches<{
        uuid?: string;
        titles?: Record<string, { title?: string; translated?: boolean }>;
      }>(this.client, {
        path: "/api/v1/repositories/{repositoryId}/models",
        pathParams: { repositoryId: args.repositoryId },
        query: { projection: "ALL" },
      })) {
        for (const m of batch) {
          if (!m.uuid) continue;
          countCopy(m.titles);
          const entry = m.titles?.[args.languageId];
          if (!entry?.title?.trim()) continue;
          if (entry.translated === true) continue;
          try {
            await this.client.request({
              method: "PATCH",
              path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
              pathParams: {
                repositoryId: args.repositoryId,
                modelId: m.uuid,
              },
              body: {
                titles: {
                  [args.languageId]: {
                    title: entry.title.trim(),
                    translated: true,
                  },
                },
              },
            });
            updated.push({ kind: "model", id: m.uuid, ok: true });
          } catch (err) {
            updated.push({
              kind: "model",
              id: m.uuid,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }

    // Canvas edge labels (Ja/Nej etc.) — not on symbols; walk every model canvas.
    let edgeConfirmed = 0;
    let edgeAlready = 0;
    let edgeFailed = 0;
    let edgeModels = 0;
    for await (const { rows: batch } of pageBatches<{ uuid?: string }>(this.client, {
      path: "/api/v1/repositories/{repositoryId}/models",
      pathParams: { repositoryId: args.repositoryId },
      query: { projection: "ALL" },
    })) {
      for (const m of batch) {
        if (!m.uuid) continue;
        try {
          const canvas = (await this.client.request({
            path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
            pathParams: {
              repositoryId: args.repositoryId,
              modelId: m.uuid,
            },
          })) as {
            edges?: Array<{
              uuid?: string;
              points?: Array<{ x?: number; y?: number }>;
              breakdowns?: unknown[];
              labels?: Record<
                string,
                {
                  title?: string;
                  rawTitle?: string;
                  translated?: boolean;
                  x?: number;
                  y?: number;
                  width?: number;
                  height?: number;
                }
              >;
            }>;
          };
          const patchEdges: Array<Record<string, unknown>> = [];
          for (const e of canvas.edges ?? []) {
            if (!e.uuid || !e.labels) continue;
            countCopy(e.labels);
            const entry = e.labels[args.languageId];
            if (!entry?.title?.trim()) continue;
            if (entry.translated === true) {
              edgeAlready += 1;
              continue;
            }
            const nextLabels: Record<string, unknown> = {};
            for (const [lang, lab] of Object.entries(e.labels)) {
              if (lang === args.languageId) {
                nextLabels[lang] = { ...lab, translated: true };
              } else {
                nextLabels[lang] = lab;
              }
            }
            patchEdges.push({
              uuid: e.uuid,
              points: e.points ?? [],
              labels: nextLabels,
              breakdowns: e.breakdowns ?? [],
            });
          }
          if (patchEdges.length === 0) continue;
          await this.client.request({
            method: "PATCH",
            path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
            pathParams: {
              repositoryId: args.repositoryId,
              modelId: m.uuid,
            },
            body: { edges: patchEdges },
          });
          edgeConfirmed += patchEdges.length;
          edgeModels += 1;
          updated.push({
            kind: "model",
            id: m.uuid,
            ok: true,
            skipped: `edges:${patchEdges.length}`,
          });
        } catch (err) {
          edgeFailed += 1;
          updated.push({
            kind: "model",
            id: m.uuid,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const confirmed = updated.filter((u) => u.ok && !u.skipped).length;
    const already = updated.filter((u) => u.skipped === "already-true").length;
    const failed = updated.filter((u) => !u.ok && !u.skipped).length;
    return {
      data: {
        languageId: args.languageId,
        confirmed,
        compareLanguageId,
        ...(!original ? { comparisonUnavailable: true } : {}),
        identicalTitles: compareLanguageId ? identicalTitles : null,
        alreadyTrue: already,
        failed,
        edges: {
          confirmed: edgeConfirmed,
          alreadyTrue: edgeAlready,
          failedModels: edgeFailed,
          modelsPatched: edgeModels,
        },
        totalTouched: updated.length,
        // Cap detail list for MCP payload size
        sample: updated
          .filter(
            (u) => !u.skipped || u.skipped === "missing-title" || u.skipped?.startsWith("edges:"),
          )
          .slice(0, 30),
      },
      methodologyNotes: [
        "Sets translated:true on symbol/model titles and canvas edge labels (same text) so GUI globes clear.",
        "Edge labels (e.g. Ja/Nej / Yes/No) live on the canvas — not on symbols; included here.",
        "translated:false = not translated (globe ON); translated:true = confirmed (globe OFF).",
      ],
      nextSuggestedTools: ["list_untranslated_symbols", "update_titles"],
    };
  }
}
