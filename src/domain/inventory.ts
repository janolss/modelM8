import type { TwoC8Client } from "../api/twoc8-client.js";
import type { LocalizedTitle, Page, SymbolView, VertexView } from "../api/types.js";
import { mapWithConcurrency } from "../util/concurrency.js";
import { htmlText } from "../util/html-text.js";
import { MAX_JSON_RESULT_CHARS } from "../util/tool-result.js";
import type { DocumentsService } from "./documents.js";
import { isProcessLike, symbolIdOf } from "./reader/vertex-utils.js";

/**
 * A whole list of one kind of thing in a repository, for everyday questions ("which roles are
 * there?"). It is complete or it fails: every page is read and checked against the total the
 * server states, and no row is left out to make the answer fit.
 */

const PAGE = 500;
const CONCURRENCY = 6;
const DOCUMENT_CHUNK = 40;
/** Room for the envelope around the payload. */
const MAX_CHARS = MAX_JSON_RESULT_CHARS - 2_000;

export type Selection =
  | { of: "documents" }
  | { of: "models"; processesOnly: boolean }
  | { of: "objects"; objectType: string };

/** Words for each kind, Swedish and English, singular and plural. Compared without case. */
const OBJECT_WORDS: Record<string, string> = {
  ROLE: "roll roller rollerna role roles",
  APPLICATION:
    "applikation applikationer applikationerna application applications system it-system itsystem",
  REQUIREMENT: "krav kraven requirement requirements",
  ACTIVITY: "aktivitet aktiviteter activity activities",
  BUSINESS_OBJECT:
    "verksamhetsobjekt informationsobjekt business-object businessobject businessobjects",
  ORGANISATION:
    "organisation organisationer organisationsenhet organisationsenheter organization organizations",
  POSITION: "befattning befattningar position positions",
  FORUM: "forum foren forumen forums",
  INTERESTED_PARTY: "intressent intressenter stakeholder stakeholders interested-party",
  RISK: "risk risker riskerna risks",
  TARGET: "mål målen goal goals target targets",
  INDICATOR: "indikator indikatorer nyckeltal mätetal indicator indicators kpi",
  TOOL: "verktyg tool tools",
  MESSAGE: "meddelande meddelanden message messages",
  PROJECT: "projekt project projects",
  CORE_DOCUMENT: "kärndokument dokumentsymbol dokumentsymboler core-document",
};
const DOCUMENT_WORDS = "dokument dokumenten document documents dokumentlänkar länkar";
const PROCESS_WORDS =
  "process processer processerna processes processmodell processmodeller processmodellerna processkarta processkartor";
const MODEL_WORDS = "modell modeller modellerna model models";

const simple = (word: string) =>
  word
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
const typeKey = (value: string | undefined) => (value ?? "").toUpperCase().replace(/[\s-]+/g, "_");

/** The kind a word stands for, or undefined. A 2c8 object type name stands for itself. */
export function selectionFor(
  word: string,
  objectTypes: Iterable<string> = [],
): Selection | undefined {
  const w = simple(word);
  if (DOCUMENT_WORDS.split(" ").includes(w)) return { of: "documents" };
  if (PROCESS_WORDS.split(" ").includes(w)) return { of: "models", processesOnly: true };
  if (MODEL_WORDS.split(" ").includes(w)) return { of: "models", processesOnly: false };
  for (const [objectType, words] of Object.entries(OBJECT_WORDS)) {
    if (words.split(" ").includes(w)) return { of: "objects", objectType };
  }
  const named = typeKey(word);
  if (OBJECT_WORDS[named] || [...objectTypes].map(typeKey).includes(named)) {
    return { of: "objects", objectType: named };
  }
  return undefined;
}

/** "Policys", "policies" and "Policy" are one; so are "Checklistor" and "Checklista". */
export function wordStem(word: string): string {
  const w = word.trim().toLowerCase().replace(/ies$/, "y");
  const cut = w.replace(/(erna|arna|orna|er|ar|or|a|s)$/, "");
  return cut.length >= 3 ? cut : w;
}

async function everyPage<T>(
  client: TwoC8Client,
  path: string,
  pathParams: Record<string, string>,
  query: Record<string, string> = {},
): Promise<T[]> {
  const rows: T[] = [];
  let previous = "";
  for (;;) {
    const page = await client.request<Page<T>>({
      path,
      pathParams,
      query: { ...query, startAt: String(rows.length), maxResults: String(PAGE) },
    });
    const data = page.data ?? [];
    // Without a total only an empty page shows that the end is reached.
    if (data.length === 0) {
      if (page.total !== undefined && rows.length < page.total) {
        throw new Error(
          `Incomplete listing: ${path} returned ${rows.length} of ${page.total} rows`,
        );
      }
      return rows;
    }
    const received = JSON.stringify(data);
    if (received === previous) {
      throw new Error(`Incomplete listing: ${path} returns the same page again`);
    }
    previous = received;
    rows.push(...data);
    if (page.total !== undefined && rows.length >= page.total) return rows;
  }
}

type Titles = Record<string, LocalizedTitle> | undefined;

function titleIn(titles: Titles, languageId: string): string {
  const all = titles ?? {};
  const value = all[languageId]?.title || Object.values(all).find((t) => t?.title)?.title || "";
  return value.replace(/­/g, "").replace(/\s+/g, " ").trim();
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ID_LIST = new RegExp(`^${UUID}(\\|${UUID})+$`, "i");

/** A field value as readable text, whatever way the field stores it. */
export function readableValue(raw: string, names: Map<string, string>): string {
  let text = raw.trim();
  if (ID_LIST.test(text)) text = text.replaceAll("|", ", ");
  else if (/^[[{]/.test(text)) {
    try {
      const parts: string[] = [];
      const walk = (value: unknown) => {
        if (typeof value === "string" || typeof value === "number") parts.push(String(value));
        else if (value && typeof value === "object") Object.values(value).forEach(walk);
      };
      walk(JSON.parse(text));
      text = parts.join(", ");
    } catch {
      // Not JSON after all.
    }
  }
  return htmlText(text).replace(new RegExp(UUID, "gi"), (id) => names.get(id.toLowerCase()) ?? id);
}

interface DescriptionType {
  uuid?: string;
  titles?: Titles;
  dataType?: string;
  inputType?: string;
}

/** A choice field stores a key; the field type says which text each key stands for. */
function optionTexts(types: DescriptionType[], languageId: string): Map<string, string> {
  const texts = new Map<string, string>();
  for (const type of types) {
    const titles = (type.titles ?? {}) as Record<string, { refinement?: string } | undefined>;
    const ordered = [titles[languageId], ...Object.values(titles)];
    for (const title of ordered) {
      for (const [, key, value] of (title?.refinement ?? "").matchAll(
        /<key-column>([^<]+)<\/key-column>\s*<value-column>([^<]+)<\/value-column>/g,
      )) {
        const id = key.trim().toLowerCase();
        if (!texts.has(id)) texts.set(id, htmlText(value));
      }
    }
  }
  return texts;
}

/** The document types of one document: 2c8 gives them as one comma-separated text. */
export function typesOf(joined: string, known: string[]): string[] {
  const parts = joined.split(", ").filter(Boolean);
  const names = new Set(known);
  const types: string[] = [];
  for (let from = 0; from < parts.length; ) {
    // The longest run of parts that is the name of a type, since a name may hold a comma.
    let to = parts.length;
    while (to > from + 1 && !names.has(parts.slice(from, to).join(", "))) to--;
    types.push(parts.slice(from, to).join(", "));
    from = to;
  }
  return types;
}

interface FieldSummary {
  field: string;
  dataType?: string;
  inputType?: string;
  rowsWithValue: number;
  rowsWithout: number;
  /** Every distinct value with its number of rows, when there are few enough to list. */
  values?: Record<string, number>;
  distinctValues: number;
}

export interface Row {
  id: string;
  title: string;
  fields?: Record<string, string>;
  [key: string]: unknown;
}

function summarise(
  rows: Row[],
  types: Map<string, { dataType?: string; inputType?: string }>,
): FieldSummary[] {
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    for (const [field, value] of Object.entries(row.fields ?? {})) {
      const values = counts.get(field) ?? new Map<string, number>();
      values.set(value, (values.get(value) ?? 0) + 1);
      counts.set(field, values);
    }
  }
  return [...counts].map(([field, values]) => {
    const rowsWithValue = [...values.values()].reduce((sum, n) => sum + n, 0);
    const listed = values.size <= 40 && [...values.keys()].every((v) => v.length <= 80);
    return {
      field,
      ...types.get(field),
      rowsWithValue,
      rowsWithout: rows.length - rowsWithValue,
      distinctValues: values.size,
      ...(listed ? { values: Object.fromEntries(values) } : {}),
    };
  });
}

/** Shortens details, never rows, until the answer fits. What was shortened is said. */
function fitInventory<T extends { items: Row[]; shortened: string[] }>(result: T): T {
  const size = () => JSON.stringify(result).length;
  const steps: Array<[string, (row: Row) => void]> = [
    ["field texts cut at 300 characters", (row) => clipFields(row, 300)],
    [
      "connections given as a count only",
      (row) => {
        if (Array.isArray(row.connections)) row.connections = row.connections.length;
      },
    ],
    ["field texts cut at 80 characters", (row) => clipFields(row, 80)],
  ];
  for (const [what, shorten] of steps) {
    if (size() <= MAX_CHARS) return result;
    result.items.forEach(shorten);
    result.shortened.push(what);
  }
  if (size() > MAX_CHARS) {
    throw new Error(
      `The list has ${result.items.length} rows and is too large to return whole, even shortened. Nothing is returned, so that no partial list is presented as complete.`,
    );
  }
  return result;
}

function clipFields(row: Row, limit: number): void {
  if (!row.fields) return;
  for (const [name, value] of Object.entries(row.fields)) {
    if (value.length > limit) row.fields[name] = `${value.slice(0, limit)}… [shortened]`;
  }
}

const byTitle = (a: Row, b: Row) => a.title.localeCompare(b.title, "sv");

interface ModelRow {
  uuid?: string;
  modelType?: string;
  titles?: Titles;
}

export interface InventoryResult {
  kind: string;
  total?: number;
  verifiedTotal?: number;
  status?: "partial";
  /** False when some rows that belong in the list may be missing. */
  complete: boolean;
  items: Row[];
  shortened: string[];
  [key: string]: unknown;
}

export class InventoryService {
  constructor(
    private readonly client: TwoC8Client,
    private readonly documents: DocumentsService,
  ) {}

  async list(args: {
    repositoryId: string;
    kind: string;
    documentType?: string;
    languageId?: string;
    connections?: boolean;
  }): Promise<InventoryResult> {
    // A model may send an empty text for "no type".
    args = { ...args, documentType: args.documentType?.trim() || undefined };
    const pathParams = { repositoryId: args.repositoryId };
    const languageId =
      args.languageId ?? (await this.documents.defaultLanguageId(args.repositoryId));
    if (!languageId) throw new Error("Could not resolve repository default language");

    const symbols = await everyPage<SymbolView>(
      this.client,
      "/api/v1/repositories/{repositoryId}/symbols",
      pathParams,
      { projection: "ALL" },
    );
    const counts: Record<string, number> = {};
    for (const s of symbols) {
      const type = typeKey(s.objectType);
      counts[type] = (counts[type] ?? 0) + 1;
    }
    const selection = selectionFor(args.kind, Object.keys(counts));
    if (!selection) {
      // "Mallar" and "policys" are document types: asked for by name, they are documents.
      const documentTypes = await this.documentTypeNames(args.repositoryId, languageId);
      const stem = wordStem(args.kind);
      if (documentTypes.some((name) => wordStem(name) === stem)) {
        return this.listDocuments({ ...args, documentType: args.kind }, languageId, symbols);
      }
      throw new Error(
        `Unknown kind "${args.kind}". Use processer, modeller, dokument (with documentType, one of ${JSON.stringify(documentTypes)}), or an object type in this repository: ${JSON.stringify(counts)}`,
      );
    }
    if (selection.of === "documents") {
      return this.listDocuments(args, languageId, symbols);
    }
    const models = await everyPage<ModelRow>(
      this.client,
      "/api/v1/repositories/{repositoryId}/models",
      pathParams,
      { projection: "ALL" },
    );
    const descriptionTypes = await everyPage<DescriptionType>(
      this.client,
      "/api/v1/repositories/{repositoryId}/description-types",
      pathParams,
    );
    const names = optionTexts(descriptionTypes, languageId);
    for (const item of [...symbols, ...models]) {
      if (item.uuid) names.set(item.uuid.toLowerCase(), titleIn(item.titles as Titles, languageId));
    }
    const typeNames = new Map<string, string>();
    const fieldTypes = new Map<string, { dataType?: string; inputType?: string }>();
    for (const type of descriptionTypes) {
      const id = type.uuid ?? "";
      const name = titleIn(type.titles, languageId) || id;
      typeNames.set(id, name);
      fieldTypes.set(name, { dataType: type.dataType, inputType: type.inputType });
    }
    const fieldsOf = async (path: string, ids: Record<string, string>) => {
      const descriptions = await everyPage<{
        descriptionType?: string;
        content?: Record<string, { value?: string; text?: string } | undefined>;
      }>(this.client, path, { ...pathParams, ...ids });
      const fields: Record<string, string> = {};
      for (const d of descriptions) {
        const content = d.content ?? {};
        const textOf = (c?: { value?: string; text?: string }) => c?.value || c?.text || "";
        const raw = textOf(content[languageId]) || Object.values(content).map(textOf).find(Boolean);
        const value = readableValue(raw ?? "", names);
        if (!value) continue;
        const name = typeNames.get(d.descriptionType ?? "") ?? d.descriptionType ?? "unknown";
        fields[name] = fields[name] ? `${fields[name]}; ${value}` : value;
      }
      return fields;
    };

    if (selection.of === "models") {
      const modelTypes: Record<string, number> = {};
      for (const m of models) {
        const type = typeKey(m.modelType);
        modelTypes[type] = (modelTypes[type] ?? 0) + 1;
      }
      const chosenModels = selection.processesOnly
        ? models.filter((m) => isProcessLike(m.modelType))
        : models;
      const items = await mapWithConcurrency(chosenModels, CONCURRENCY, async (m) => ({
        id: m.uuid ?? "",
        title: titleIn(m.titles, languageId),
        modelType: m.modelType,
        fields: await fieldsOf(
          "/api/v1/repositories/{repositoryId}/models/{modelId}/descriptions",
          {
            modelId: m.uuid ?? "",
          },
        ),
      }));
      return fitInventory({
        kind: selection.processesOnly ? "processes" : "models",
        total: items.length,
        complete: true as const,
        modelTypesInRepository: modelTypes,
        fields: summarise(items, fieldTypes),
        items: items.toSorted(byTitle),
        shortened: [],
      });
    }

    const chosen = symbols.filter((s) => typeKey(s.objectType) === selection.objectType);
    const items = await mapWithConcurrency(chosen, CONCURRENCY, async (symbol) => {
      const id = symbol.uuid ?? "";
      const extra = symbol as Record<string, unknown>;
      return {
        id,
        title: titleIn(symbol.titles, languageId),
        ...(extra.referenceId ? { referenceId: extra.referenceId } : {}),
        ...(extra.prefix ? { prefix: extra.prefix } : {}),
        fields: await fieldsOf(
          "/api/v1/repositories/{repositoryId}/symbols/{symbolId}/descriptions",
          { symbolId: id },
        ),
        documents: symbol.documents?.length ?? 0,
      } as Row;
    });

    if (args.connections !== false) {
      await this.addConnections(args.repositoryId, languageId, models, symbols, items);
    }

    return fitInventory({
      kind: selection.objectType,
      total: items.length,
      complete: true as const,
      objectTypesInRepository: counts,
      fields: summarise(items, fieldTypes),
      items: items.toSorted(byTitle),
      shortened: [],
    });
  }

  private async documentTypeNames(repositoryId: string, languageId: string): Promise<string[]> {
    const types = await everyPage<{ titles?: Titles }>(
      this.client,
      "/api/v1/repositories/{repositoryId}/document-types",
      { repositoryId },
    );
    return types.map((t) => titleIn(t.titles, languageId)).filter(Boolean);
  }

  /** What each row is connected to in any model, and the models it is drawn in. */
  private async addConnections(
    repositoryId: string,
    languageId: string,
    models: ModelRow[],
    symbols: SymbolView[],
    items: Row[],
  ): Promise<void> {
    const bySymbol = new Map(symbols.map((s) => [s.uuid ?? "", s]));
    const wanted = new Map(
      items.map((row) => [
        row.id,
        { models: new Set<string>(), links: new Map<string, unknown>() },
      ]),
    );
    await mapWithConcurrency(
      models.filter((m): m is ModelRow & { uuid: string } => Boolean(m.uuid)),
      CONCURRENCY,
      async (model) => {
        const canvas = await this.client.request<{
          vertices?: VertexView[];
          edges?: Array<{ edgeType?: string; fromVertex?: string; toVertex?: string }>;
        }>({
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
          pathParams: { repositoryId, modelId: model.uuid },
        });
        const modelTitle = titleIn(model.titles, languageId);
        const vertices = new Map(
          (canvas.vertices ?? []).map((v) => [v.uuid ?? "", symbolIdOf(v) ?? ""]),
        );
        for (const symbolId of vertices.values()) wanted.get(symbolId)?.models.add(modelTitle);
        for (const edge of canvas.edges ?? []) {
          const from = vertices.get(edge.fromVertex ?? "");
          const to = vertices.get(edge.toVertex ?? "");
          for (const [own, other, direction] of [
            [from, to, "to"],
            [to, from, "from"],
          ] as const) {
            const entry = wanted.get(own ?? "");
            const target = bySymbol.get(other ?? "");
            if (!entry || !target) continue;
            const connection = {
              relation: edge.edgeType,
              direction,
              title: titleIn(target.titles, languageId),
              objectType: typeKey(target.objectType),
            };
            entry.links.set(JSON.stringify(connection), connection);
          }
        }
      },
    );
    for (const row of items) {
      const entry = wanted.get(row.id);
      if (!entry) continue;
      row.models = [...entry.models].toSorted((a, b) => a.localeCompare(b, "sv"));
      row.connections = [...entry.links.keys()].toSorted().map((key) => entry.links.get(key));
    }
  }

  private async listDocuments(
    args: { repositoryId: string; documentType?: string },
    languageId: string,
    symbols: SymbolView[],
  ): Promise<InventoryResult> {
    const { repositoryId } = args;
    const { keys } = await this.documents.listDocumentKeys({ repositoryId, languageId });
    const linkedFrom = new Map<string, string[]>();
    for (const symbol of symbols) {
      for (const link of (symbol.documents ?? []) as Array<{ id?: string }>) {
        if (!link.id) continue;
        linkedFrom.set(link.id, [
          ...(linkedFrom.get(link.id) ?? []),
          titleIn(symbol.titles, languageId),
        ]);
      }
    }
    const knownTypes = await this.documentTypeNames(repositoryId, languageId);
    const chunks: string[][] = [];
    for (let i = 0; i < keys.length; i += DOCUMENT_CHUNK) {
      chunks.push(keys.slice(i, i + DOCUMENT_CHUNK));
    }
    const resolved = (
      await mapWithConcurrency(chunks, CONCURRENCY, async (documentKeys) => {
        const { documents } = await this.documents.resolveDocuments({
          repositoryId,
          documentKeys,
          languageId,
        });
        const found = new Map(documents.map((d) => [d.id ?? "", d]));
        // A key that cannot be resolved stays in the list and says so.
        return documentKeys.map((key) => {
          const d = found.get(key);
          return {
            id: key,
            title: d?.title ?? "",
            documentTypes: typesOf(d?.docType ?? "", knownTypes),
            fields: columnsOf(d?.metadata),
            link: d?.link ?? "",
            ...(d ? {} : { unresolved: true }),
            linkedFrom: linkedFrom.get(key) ?? [],
          } as Row;
        });
      })
    ).flat();

    const typeCounts: Record<string, number> = {};
    for (const row of resolved) {
      const types = row.documentTypes as string[];
      const none = row.unresolved ? "(unknown type)" : "(no type)";
      for (const type of types.length ? types : [none]) {
        typeCounts[type] = (typeCounts[type] ?? 0) + 1;
      }
    }
    let items = resolved;
    let matchedType: boolean | undefined;
    const unread = resolved.filter((row) => row.unresolved).length;
    if (args.documentType) {
      const stem = wordStem(args.documentType);
      items = resolved.filter((row) =>
        (row.documentTypes as string[]).some((type) => wordStem(type) === stem),
      );
      // With unread documents, finding none does not show that there are none.
      matchedType = items.length > 0 ? true : unread ? undefined : false;
    }
    // Which documents have a type cannot be told while some could not be read.
    const complete = !(args.documentType && unread);
    const verified = items.length
      ? `Verifierade träffar: ${items.length}.`
      : "Inga verifierade träffar.";
    const unreadCount = unread === 1 ? "Ett dokument" : `${unread} dokument`;
    return fitInventory({
      kind: "documents",
      ...(complete
        ? { total: items.length }
        : { status: "partial" as const, verifiedTotal: items.length }),
      complete,
      ...(unread
        ? {
            unreadDocuments: unread,
            note: complete
              ? `${unread} document(s) could not be read; their details are unknown.`
              : `${verified} ${unreadCount} kunde inte läsas och kan tillhöra typen.`,
          }
        : {}),
      documentsInRepository: resolved.length,
      documentTypes: typeCounts,
      documentTypesDefined: knownTypes,
      ...(args.documentType
        ? {
            documentType: args.documentType,
            matchedType,
            ...(matchedType !== false
              ? {}
              : {
                  note: "No document has this type. documentTypes lists the types that exist; choose among them or tell the user.",
                }),
          }
        : {}),
      fields: summarise(items, new Map()),
      items: items.toSorted(byTitle),
      shortened: [],
    });
  }
}

/** The other columns 2c8 keeps about a document, whichever they are. */
function columnsOf(metadata: unknown[] | undefined): Record<string, string> {
  const columns: Record<string, string> = {};
  for (const m of (metadata ?? []) as Array<{ id?: string; data?: unknown }>) {
    if (!m?.id || m.id === "mt.uuid" || m.id === "mt.docTypes") continue;
    if (typeof m.data === "string" && m.data.trim()) {
      columns[m.id.replace(/^mt\./, "")] = m.data.trim();
    }
  }
  return columns;
}
