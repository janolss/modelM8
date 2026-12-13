import type { TwoC8Client } from "../api/twoc8-client.js";
import type { CanvasDto, LocalizedTitle, ModelView, Page, SymbolView } from "../api/types.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import type { ReviewFinding } from "./process-review.js";
import { symbolIdOf } from "./reader/vertex-utils.js";

export interface UntranslatedTitle {
  kind: "model" | "symbol" | "edge";
  id: string;
  /** The title in the default language (or whichever title exists). */
  title: string;
  languageId: string;
  language: string;
  reason: "missing" | "same-as-default";
}

export interface TranslationCheck {
  passed: boolean;
  languages: Array<{ id: string; name: string; default: boolean }>;
  /** Symbols placed on this model, so a caller knows which titles belong to it. */
  symbolIds: string[];
  untranslated: UntranslatedTitle[];
  /** Identical titles the caller declared as proper names. */
  unchangedProperNames: string[];
  /** Every title of the model and its symbols per language, with the object type. */
  forms: Array<{ language: string; title: string; objectType: string }>;
  error?: string;
}

type Titles = Record<string, { title?: string } | undefined> | undefined;

const plain = (titles: Titles, languageId: string) =>
  (titles?.[languageId]?.title ?? "").replace(/­/g, "").replace(/\s+/g, " ").trim();

/**
 * Are the model, the symbols on it and its edge labels titled in every repository language?
 * A write in one non-default language is mirrored to the default language, so an identical
 * title usually means nobody wrote the other language.
 */
export async function checkTranslations(
  client: TwoC8Client,
  args: {
    repositoryId: string;
    model: ModelView | null;
    modelId: string;
    canvas: CanvasDto;
    unchangedTitles?: string[];
  },
): Promise<TranslationCheck> {
  const symbolIds = [...new Set((args.canvas.vertices ?? []).flatMap((v) => symbolIdOf(v) ?? []))];
  const result: TranslationCheck = {
    passed: false,
    languages: [],
    symbolIds,
    untranslated: [],
    unchangedProperNames: [],
    forms: [],
  };
  try {
    // Every language, not only the first page.
    type Language = { uuid?: string; name?: string; locale?: string; defaultLanguage?: boolean };
    const rows: Language[] = [];
    for (;;) {
      const page = await client.request<Page<Language>>({
        path: "/api/v1/repositories/{repositoryId}/languages",
        pathParams: { repositoryId: args.repositoryId },
        query: { startAt: rows.length, maxResults: 200 },
      });
      rows.push(...(page.data ?? []));
      if (!page.data?.length || rows.length >= (page.total ?? 0)) break;
    }
    result.languages = rows.flatMap((l) =>
      l.uuid
        ? [{ id: l.uuid, name: l.name ?? l.locale ?? l.uuid, default: l.defaultLanguage === true }]
        : [],
    );
    const base = result.languages.find((l) => l.default) ?? result.languages[0];
    if (!base) throw new Error("the repository languages could not be read");
    const others = result.languages.filter((l) => l.id !== base.id);
    if (others.length === 0) return { ...result, passed: true };
    if (!args.model) throw new Error("the model could not be read");

    // Not the reader's symbol cache: titles change between a write and the next review.
    const symbols = await mapWithConcurrency(symbolIds, 8, (symbolId) =>
      client.request<SymbolView>({
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
        pathParams: { repositoryId: args.repositoryId, symbolId },
        query: { projection: "ALL" },
      }),
    );

    const subjects: Array<{ kind: UntranslatedTitle["kind"]; id: string; titles: Titles }> = [
      { kind: "model", id: args.modelId, titles: args.model.titles },
      ...symbols.map((s, i) => ({
        kind: "symbol" as const,
        id: symbolIds[i]!,
        titles: s.titles as Record<string, LocalizedTitle> | undefined,
      })),
      ...(args.canvas.edges ?? []).flatMap((e) =>
        e.uuid && Object.keys(e.labels ?? {}).some((id) => plain(e.labels, id))
          ? [{ kind: "edge" as const, id: e.uuid, titles: e.labels as Titles }]
          : [],
      ),
    ];

    for (const language of result.languages) {
      const model = plain(args.model.titles, language.id);
      if (model)
        result.forms.push({ language: language.name, title: model, objectType: "process" });
      symbols.forEach((s) => {
        const title = plain(s.titles as Titles, language.id);
        if (title)
          result.forms.push({ language: language.name, title, objectType: s.objectType ?? "" });
      });
    }

    const declared = new Set((args.unchangedTitles ?? []).map((t) => t.trim().toLowerCase()));
    const unchanged = new Set<string>();
    for (const { kind, id, titles } of subjects) {
      const original = plain(titles, base.id);
      const any = original || others.map((l) => plain(titles, l.id)).find(Boolean) || "";
      if (!any) continue; // an untitled object is a naming matter, not a translation
      for (const language of original ? others : [base, ...others]) {
        const title = plain(titles, language.id);
        const same = language.id !== base.id && title !== "" && title === original;
        if (title && !same) continue;
        if (same && declared.has(title.toLowerCase())) {
          unchanged.add(title);
          continue;
        }
        result.untranslated.push({
          kind,
          id,
          title: any,
          languageId: language.id,
          language: language.name,
          reason: same ? "same-as-default" : "missing",
        });
      }
    }
    result.unchangedProperNames = [...unchanged].sort();
    result.passed = result.untranslated.length === 0;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

export function translationFindings(check: TranslationCheck): ReviewFinding[] {
  if (check.error) {
    return [
      {
        id: "translation-check-failed",
        severity: "warning",
        category: "translation",
        message: `Translations could not be checked: ${check.error}`,
      },
    ];
  }
  if (!check.untranslated.length) return [];
  // One finding: the objects and their ids are listed once, in translations.untranslated.
  return [
    {
      id: "untranslated-title",
      severity: "warning",
      category: "translation",
      message: `${check.untranslated.length} title(s) are missing or identical to the default language; see translations.untranslated.`,
      suggestion:
        "update_titles (items) with the ids in translations.untranslated and real text for each language; a proper name that is the same everywhere goes in unchangedTitles.",
      titles: [...new Set(check.untranslated.map((u) => u.title))],
    },
  ];
}
