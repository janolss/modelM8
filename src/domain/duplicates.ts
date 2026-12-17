import type { TwoC8Client } from "../api/twoc8-client.js";
import type { CanvasDto, LocalizedTitle, Page, SymbolView } from "../api/types.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import type { DocumentsService } from "./documents.js";
import type { ProcessWriter } from "./process-writer.js";
import type { QualityService } from "./quality.js";
import { VertexChangedError } from "./writer/process-writer.js";

/** Object types that are checked unless the caller names others: roles, applications, document objects. */
export const DEFAULT_DUPLICATE_OBJECT_TYPES = ["role", "application", "core_document"];

const SCAN_CONCURRENCY = 6;

/** Case, spacing and a trailing full stop are not a difference between two names. */
export function normalizeName(title: string | undefined): string {
  return (title ?? "")
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "")
    .trim();
}

export interface NamedItem {
  id: string;
  /** Title per language id. */
  titles: Record<string, string>;
}

export interface DuplicateGroup {
  ids: string[];
  /** Per language: the name the members share (members that do not have it in that language are not counted). */
  sharedNames: Array<{ languageId: string; name: string; ids: string[] }>;
}

/**
 * Groups items that have the same name in at least one language. Two items that share a name in
 * Swedish and two others that share one in English are one group when an item is in both pairs.
 */
export function groupByName(items: NamedItem[]): DuplicateGroup[] {
  const parent = new Map<string, string>(items.map((i) => [i.id, i.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(id, root);
    return root;
  };
  const byKey = new Map<string, { languageId: string; name: string; ids: string[] }>();
  for (const item of items) {
    for (const [languageId, title] of Object.entries(item.titles)) {
      const name = normalizeName(title);
      if (!name) continue;
      const key = `${languageId}\u0000${name}`;
      const entry = byKey.get(key) ?? { languageId, name, ids: [] };
      if (!entry.ids.includes(item.id)) entry.ids.push(item.id);
      byKey.set(key, entry);
    }
  }
  for (const entry of byKey.values()) {
    for (const id of entry.ids.slice(1)) {
      parent.set(find(id), find(entry.ids[0]));
    }
  }
  const groups = new Map<string, DuplicateGroup>();
  for (const entry of byKey.values()) {
    if (entry.ids.length < 2) continue;
    const root = find(entry.ids[0]);
    const group = groups.get(root) ?? { ids: [], sharedNames: [] };
    for (const id of entry.ids) if (!group.ids.includes(id)) group.ids.push(id);
    group.sharedNames.push(entry);
    groups.set(root, group);
  }
  return [...groups.values()];
}

function titlesOf(titles: Record<string, LocalizedTitle> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [languageId, value] of Object.entries(titles ?? {})) {
    if (value?.title?.trim()) out[languageId] = value.title;
  }
  return out;
}

function symbolIdOfVertex(vertex: { symbol?: string | { uuid?: string } }): string | undefined {
  if (typeof vertex.symbol === "string") return vertex.symbol;
  return vertex.symbol?.uuid;
}

function documentIdOf(doc: unknown): string | undefined {
  if (typeof doc === "string") return doc;
  if (doc && typeof doc === "object") {
    const d = doc as { uuid?: unknown; id?: unknown };
    if (typeof d.uuid === "string") return d.uuid;
    if (typeof d.id === "string") return d.id;
  }
  return undefined;
}

interface Placement {
  modelId: string;
  modelTitle?: string;
  vertexId: string;
  hasBreakdowns: boolean;
}

export class DuplicateService {
  constructor(
    private readonly client: TwoC8Client,
    private readonly quality: QualityService,
    private readonly documents: DocumentsService,
  ) {}

  private async listSymbols(repositoryId: string): Promise<SymbolView[]> {
    const out: SymbolView[] = [];
    let startAt = 0;
    for (;;) {
      const page = await this.client.request<Page<SymbolView>>({
        path: "/api/v1/repositories/{repositoryId}/symbols",
        pathParams: { repositoryId },
        query: { startAt: String(startAt), maxResults: "100", projection: "ALL" },
      });
      const batch = page.data ?? [];
      out.push(...batch);
      startAt += batch.length;
      if (batch.length === 0 || startAt >= (page.total ?? startAt)) break;
    }
    return out;
  }

  /** Where each wanted symbol is placed on a canvas, over every model of the repository. */
  private async findPlacements(
    repositoryId: string,
    wanted: Set<string>,
  ): Promise<{ placements: Map<string, Placement[]>; unreadModels: string[] }> {
    const placements = new Map<string, Placement[]>();
    const unreadModels: string[] = [];
    const models = await this.quality.listAllModels(repositoryId);
    await mapWithConcurrency(models, SCAN_CONCURRENCY, async (model) => {
      let canvas: CanvasDto;
      try {
        canvas = await this.client.request<CanvasDto>({
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
          pathParams: { repositoryId, modelId: model.uuid },
        });
      } catch {
        unreadModels.push(model.uuid);
        return;
      }
      for (const vertex of canvas.vertices ?? []) {
        const symbolId = symbolIdOfVertex(vertex);
        if (!symbolId || !wanted.has(symbolId) || !vertex.uuid) continue;
        const list = placements.get(symbolId) ?? [];
        list.push({
          modelId: model.uuid,
          modelTitle: model.title,
          vertexId: vertex.uuid,
          hasBreakdowns: (vertex.breakdowns ?? []).length > 0,
        });
        placements.set(symbolId, list);
      }
    });
    return { placements, unreadModels };
  }

  /**
   * Objects (roles, applications, document objects) and document links (MT documents) that have the
   * same name in some language. Read-only.
   */
  async findDuplicateObjects(args: {
    repositoryId: string;
    objectTypes?: string[];
    includeDocumentLinks?: boolean;
    includeObjects?: boolean;
  }) {
    const types = new Set(
      (args.objectTypes?.length ? args.objectTypes : DEFAULT_DUPLICATE_OBJECT_TYPES).map((t) =>
        t.trim().toLowerCase(),
      ),
    );
    const symbols = await this.listSymbols(args.repositoryId);
    const objectGroups: Array<Record<string, unknown>> = [];
    let unreadModels: string[] = [];
    let symbolsChecked = 0;

    if (args.includeObjects !== false) {
      const byType = new Map<string, SymbolView[]>();
      for (const s of symbols) {
        const type = (s.objectType ?? "").toLowerCase();
        if (!s.uuid || !types.has(type)) continue;
        symbolsChecked++;
        byType.set(type, [...(byType.get(type) ?? []), s]);
      }
      const found: Array<{ type: string; group: DuplicateGroup; members: SymbolView[] }> = [];
      for (const [type, members] of byType) {
        for (const group of groupByName(
          members.map((s) => ({ id: s.uuid as string, titles: titlesOf(s.titles) })),
        )) {
          found.push({ type, group, members });
        }
      }
      const wanted = new Set(found.flatMap((f) => f.group.ids));
      const scan = wanted.size
        ? await this.findPlacements(args.repositoryId, wanted)
        : { placements: new Map<string, Placement[]>(), unreadModels: [] as string[] };
      unreadModels = scan.unreadModels;
      for (const { type, group, members } of found) {
        const rows = group.ids.map((id) => {
          const s = members.find((m) => m.uuid === id) as SymbolView;
          const where = scan.placements.get(id) ?? [];
          return {
            symbolId: id,
            titles: titlesOf(s.titles),
            documents: (s.documents ?? []).length,
            placedInModels: new Set(where.map((p) => p.modelId)).size,
            placements: where.length,
          };
        });
        const keep = [...rows].sort(
          (a, b) => b.placements - a.placements || b.documents - a.documents,
        )[0];
        objectGroups.push({
          objectType: type,
          sharedNames: group.sharedNames,
          members: rows,
          suggestedKeepSymbolId: keep.symbolId,
          suggestedDuplicateSymbolIds: rows
            .map((r) => r.symbolId)
            .filter((id) => id !== keep.symbolId),
        });
      }
    }

    const documentGroups =
      args.includeDocumentLinks === false
        ? []
        : await this.findDuplicateDocuments(args.repositoryId, symbols);

    const total = objectGroups.length + documentGroups.length;
    return {
      ok: total === 0,
      duplicateGroups: total,
      objectTypesChecked: [...types],
      symbolsChecked,
      objectGroups,
      documentGroups,
      modelsUnread: unreadModels.length,
      ...(unreadModels.length ? { unreadModelIds: unreadModels } : {}),
      methodologyNotes: [
        "Two objects are the same when they have the same name (case, spacing and a trailing full stop ignored) in ANY language, so a pair that matches in Swedish but differs in English is reported too.",
        "Check sharedNames before merging: a shared name is not proof that they mean the same thing.",
        "Merge with merge_duplicate_objects (roles, applications, document objects) or merge_duplicate_documents (document links): the kept id replaces the others on every model and symbol.",
        ...(unreadModels.length
          ? ["Some models could not be read; placements in them are not counted."]
          : []),
      ],
      nextSuggestedTools: ["merge_duplicate_objects", "merge_duplicate_documents"],
    };
  }

  private async findDuplicateDocuments(repositoryId: string, symbols: SymbolView[]) {
    const languageIds = await this.documents.listLanguageIds(repositoryId);
    const info = new Map<
      string,
      { titles: Record<string, string>; links: Record<string, string> }
    >();
    for (const languageId of languageIds) {
      const { keys } = await this.documents.listDocumentKeys({ repositoryId, languageId });
      for (let i = 0; i < keys.length; i += 40) {
        const { documents } = await this.documents.resolveDocuments({
          repositoryId,
          documentKeys: keys.slice(i, i + 40),
          languageId,
        });
        for (const d of documents) {
          if (!d.id) continue;
          const entry = info.get(d.id) ?? { titles: {}, links: {} };
          if (d.title?.trim()) entry.titles[languageId] = d.title;
          if (d.link?.trim()) entry.links[languageId] = d.link;
          info.set(d.id, entry);
        }
      }
    }
    const attached = new Map<string, string[]>();
    for (const s of symbols) {
      for (const doc of s.documents ?? []) {
        const id = documentIdOf(doc);
        if (id && s.uuid) attached.set(id, [...(attached.get(id) ?? []), s.uuid]);
      }
    }
    return groupByName([...info].map(([id, v]) => ({ id, titles: v.titles }))).map((group) => {
      const rows = group.ids.map((id) => ({
        documentId: id,
        titles: info.get(id)?.titles ?? {},
        links: info.get(id)?.links ?? {},
        attachedToSymbols: (attached.get(id) ?? []).length,
      }));
      const keep = [...rows].sort((a, b) => b.attachedToSymbols - a.attachedToSymbols)[0];
      const linkSet = new Set(rows.map((r) => JSON.stringify(r.links)));
      return {
        sharedNames: group.sharedNames,
        members: rows,
        linksDiffer: linkSet.size > 1,
        suggestedKeepDocumentId: keep.documentId,
        suggestedDuplicateDocumentIds: rows
          .map((r) => r.documentId)
          .filter((id) => id !== keep.documentId),
      };
    });
  }

  /**
   * Replaces each duplicate object by the kept one: every vertex that shows a duplicate is
   * recreated with the kept symbol, and documents attached to a duplicate are attached to the kept
   * object. The duplicates are deleted only when asked and nothing failed.
   */
  async mergeDuplicateObjects(
    args: {
      repositoryId: string;
      keepSymbolId: string;
      duplicateSymbolIds: string[];
      languageId: string;
      deleteDuplicates?: boolean;
      dryRun?: boolean;
    },
    writer: ProcessWriter,
  ) {
    const duplicateIds = [...new Set(args.duplicateSymbolIds)].filter(
      (id) => id !== args.keepSymbolId,
    );
    if (duplicateIds.length === 0) {
      throw new Error("duplicateSymbolIds must name at least one symbol other than keepSymbolId");
    }
    const symbols = await this.listSymbols(args.repositoryId);
    const byId = new Map(symbols.map((s) => [s.uuid, s]));
    const keep = byId.get(args.keepSymbolId);
    if (!keep) throw new Error(`Unknown keepSymbolId: ${args.keepSymbolId}`);
    for (const id of duplicateIds) {
      const dup = byId.get(id);
      if (!dup) throw new Error(`Unknown duplicate symbol: ${id}`);
      if ((dup.objectType ?? "").toLowerCase() !== (keep.objectType ?? "").toLowerCase()) {
        throw new Error(
          `Refused: ${id} is a ${dup.objectType}, the kept symbol is a ${keep.objectType}. Only objects of one type are merged.`,
        );
      }
    }

    const { placements, unreadModels } = await this.findPlacements(
      args.repositoryId,
      new Set(duplicateIds),
    );
    if (unreadModels.length) {
      throw new Error(
        `Refused: ${unreadModels.length} model(s) could not be read, so every place of use is not known (${unreadModels.join(", ")}).`,
      );
    }
    const blocked = duplicateIds.flatMap((id) =>
      (placements.get(id) ?? [])
        .filter((p) => p.hasBreakdowns)
        .map((p) => ({ symbolId: id, ...p })),
    );
    if (blocked.length) {
      throw new Error(
        `Refused before any change: ${blocked.length} vertex(es) have breakdowns (links to a lower model) that recreating the vertex would drop: ${JSON.stringify(blocked)}`,
      );
    }

    const documentsToAttach = [
      ...new Set(
        duplicateIds.flatMap((id) =>
          (byId.get(id)?.documents ?? []).map(documentIdOf).filter((d): d is string => Boolean(d)),
        ),
      ),
    ];

    if (args.dryRun) {
      return {
        data: {
          dryRun: true,
          keepSymbolId: args.keepSymbolId,
          duplicateSymbolIds: duplicateIds,
          verticesToReplace: duplicateIds.flatMap((id) =>
            (placements.get(id) ?? []).map((p) => ({ oldSymbolId: id, ...p })),
          ),
          documentsToAttachToKept: documentsToAttach,
          wouldDeleteDuplicates: Boolean(args.deleteDuplicates),
        },
        methodologyNotes: [
          "Dry run: nothing was changed. Run again without dryRun to replace these vertices.",
        ],
        nextSuggestedTools: ["merge_duplicate_objects"],
      };
    }

    // Every step reports what it did and what failed; a failure never hides earlier changes.
    const replaced: Array<Record<string, unknown>> = [];
    const skipped: Array<Record<string, unknown>> = [];
    const failed: Array<Record<string, unknown>> = [];
    for (const symbolId of duplicateIds) {
      for (const p of placements.get(symbolId) ?? []) {
        try {
          const result = (await writer.retargetVertexSymbol({
            repositoryId: args.repositoryId,
            modelId: p.modelId,
            vertexId: p.vertexId,
            newSymbolId: args.keepSymbolId,
            languageId: args.languageId,
            expectSymbolId: symbolId,
          })) as { data: { newVertexId?: string } };
          replaced.push({
            modelId: p.modelId,
            modelTitle: p.modelTitle,
            oldSymbolId: symbolId,
            oldVertexId: p.vertexId,
            newVertexId: result.data.newVertexId,
          });
        } catch (error) {
          if (error instanceof VertexChangedError && error.reason !== "breakdowns") {
            // Changed since the scan (for example replaced by an earlier run): nothing to do.
            skipped.push({
              modelId: p.modelId,
              oldSymbolId: symbolId,
              vertexId: p.vertexId,
              reason: error.message,
            });
            continue;
          }
          failed.push({
            step: "replace-vertex",
            modelId: p.modelId,
            oldSymbolId: symbolId,
            vertexId: p.vertexId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    let documentsAttachedToKept: string[] = [];
    if (documentsToAttach.length) {
      try {
        await this.documents.linkDocumentsToSymbol({
          repositoryId: args.repositoryId,
          symbolId: args.keepSymbolId,
          documentIds: documentsToAttach,
        });
        documentsAttachedToKept = documentsToAttach;
      } catch (error) {
        failed.push({
          step: "attach-documents",
          symbolId: args.keepSymbolId,
          documentIds: documentsToAttach,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let deleted: unknown;
    let deletionNote: string | undefined;
    if (args.deleteDuplicates) {
      if (failed.length) {
        deletionNote = "Duplicates were NOT deleted because some steps failed (see failed).";
      } else {
        try {
          deleted = (
            await writer.deleteSymbols({
              repositoryId: args.repositoryId,
              symbolIds: duplicateIds,
            })
          ).data;
        } catch (error) {
          failed.push({
            step: "delete-duplicates",
            symbolIds: duplicateIds,
            error: error instanceof Error ? error.message : String(error),
          });
          deletionNote = "Deleting the duplicates failed; the replacements above stand.";
        }
      }
    }

    return {
      data: {
        ok: failed.length === 0,
        keepSymbolId: args.keepSymbolId,
        duplicateSymbolIds: duplicateIds,
        verticesReplaced: replaced.length,
        replaced,
        skipped,
        failed,
        documentsAttachedToKept,
        ...(deleted ? { deleted } : {}),
        ...(deletionNote ? { deletionNote } : {}),
      },
      methodologyNotes: [
        "Each vertex that showed a duplicate is deleted and created again with the kept symbol, with the same place and the same edges (the API cannot change the symbol of a vertex).",
        "A model that already showed the kept object now shows it twice: check with review_process_model.",
        "Titles of the duplicates are not copied: the kept object keeps its own names.",
        "Not transactional: every step is reported in replaced, skipped and failed. After a failure run the same call again; replaced vertices are not found again, and a vertex that changed since the scan is skipped.",
        ...(args.deleteDuplicates
          ? []
          : [
              "The duplicates still exist but are no longer placed on any model. Delete them with delete_symbol, or pass deleteDuplicates: true.",
            ]),
      ],
      nextSuggestedTools: ["find_duplicate_objects", "review_process_model", "find_symbol_usage"],
    };
  }

  /** Replaces duplicate document links by the kept one on every symbol that has them. */
  async mergeDuplicateDocuments(
    args: {
      repositoryId: string;
      keepDocumentId: string;
      duplicateDocumentIds: string[];
      deleteDuplicates?: boolean;
      dryRun?: boolean;
    },
    writer: ProcessWriter | null,
  ) {
    const duplicateIds = [...new Set(args.duplicateDocumentIds)].filter(
      (id) => id !== args.keepDocumentId,
    );
    if (duplicateIds.length === 0) {
      throw new Error(
        "duplicateDocumentIds must name at least one document other than keepDocumentId",
      );
    }
    const dup = new Set(duplicateIds);
    const symbols = await this.listSymbols(args.repositoryId);
    const targets = symbols.flatMap((s) => {
      const ids = (s.documents ?? []).map(documentIdOf).filter((d): d is string => Boolean(d));
      const hit = ids.filter((id) => dup.has(id));
      return s.uuid && hit.length ? [{ symbolId: s.uuid, hit }] : [];
    });
    if (args.dryRun) {
      return {
        data: {
          dryRun: true,
          keepDocumentId: args.keepDocumentId,
          duplicateDocumentIds: duplicateIds,
          symbolsToUpdate: targets.map((t) => ({
            symbolId: t.symbolId,
            replacedDocumentIds: t.hit,
          })),
          wouldDeleteDuplicates: Boolean(args.deleteDuplicates),
        },
        methodologyNotes: [
          "Dry run: nothing was changed. Run again without dryRun to replace these documents.",
        ],
        nextSuggestedTools: ["merge_duplicate_documents"],
      };
    }
    const changed: Array<{ symbolId: string; replacedDocumentIds: string[] }> = [];
    const failed: Array<Record<string, unknown>> = [];
    for (const { symbolId, hit } of targets) {
      try {
        await this.documents.linkDocumentsToSymbol({
          repositoryId: args.repositoryId,
          symbolId,
          documentIds: [args.keepDocumentId],
        });
        await this.documents.unlinkDocumentsFromSymbol({
          repositoryId: args.repositoryId,
          symbolId,
          documentIds: hit,
        });
        changed.push({ symbolId, replacedDocumentIds: hit });
      } catch (error) {
        failed.push({
          step: "replace-documents",
          symbolId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let deleted: unknown;
    let deletionNote: string | undefined;
    if (args.deleteDuplicates) {
      if (failed.length || !writer) {
        deletionNote = "Duplicates were NOT deleted because some symbols could not be updated.";
      } else {
        try {
          deleted = (
            await this.documents.deleteMtDocuments({
              repositoryId: args.repositoryId,
              documentIds: duplicateIds,
            })
          ).data;
        } catch (error) {
          failed.push({
            step: "delete-duplicates",
            documentIds: duplicateIds,
            error: error instanceof Error ? error.message : String(error),
          });
          deletionNote = "Deleting the duplicates failed; the replacements above stand.";
        }
      }
    }
    return {
      data: {
        ok: failed.length === 0,
        keepDocumentId: args.keepDocumentId,
        duplicateDocumentIds: duplicateIds,
        symbolsUpdated: changed.length,
        changed,
        failed,
        ...(deleted ? { deleted } : {}),
        ...(deletionNote ? { deletionNote } : {}),
      },
      methodologyNotes: [
        "Every symbol that had a duplicate document now has the kept document instead.",
        "The kept document's link is not changed: check with verify_document_links that it resolves in every language.",
        ...(args.deleteDuplicates
          ? []
          : [
              "The duplicate documents still exist but are attached to nothing. Delete them with delete_mt_document, or pass deleteDuplicates: true.",
            ]),
      ],
      nextSuggestedTools: ["find_duplicate_objects", "verify_document_links"],
    };
  }
}
