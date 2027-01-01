// K11. Draw a checked proposal graph. Only adds: nothing that exists is moved or
// removed, so the same call again changes nothing and a person's edits stay. A new
// symbol whose computed place is taken goes to the nearest free one in its row.
import { symbols as symbolResource } from "../api/resources.js";
import { extractAllowedTypes, labelPlacementForObjectType } from "../methodology/rules-engine.js";
import { lightNormType } from "../util/model-type-sets.js";
import { applySoftBreaks, stripSoftBreaks } from "../util/soft-breaks.js";
import { RecoveryError } from "../util/tool-result.js";
import {
  type Box,
  conditionSize,
  hit,
  type LayoutMetrics,
  layoutIms,
  overlaps,
  type Placement,
  placeCondition,
  routeFlow,
  titleIn,
} from "./ims-layout.js";
import { prepareImsModel, readImsProposal } from "./ims-proposal.js";
import { checkImsModel, type ImsCanvas, symbolType } from "./ims-readback.js";
import { validateIms } from "./ims-validation.js";
import { ProcessWriter } from "./process-writer.js";
import { plainText } from "./translation-check.js";
import { LABEL_CHAR_WIDTH } from "./writer/constants.js";
import { alternativeSymbolFor, toApiModelType, toApiObjectType } from "./writer/object-type-map.js";
import { withTitle } from "./writer/writer-base.js";

const NOTHING_WRITTEN = "Nothing was written to 2c8.";
const CANVAS = "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas";

export type DrawImsArgs = {
  repositoryId: string;
  proposal: unknown;
  /** Draw into this model; otherwise a new one is made. */
  modelId?: string;
  /** Node id (or the process id) to a symbol that must be used, e.g. from a catalog binding. */
  symbols?: Record<string, string>;
  /** Activity id to its description per locale, beside the one in the proposal's language. */
  previousDescriptions?: Record<string, Record<string, string>>;
  descriptions?: Record<string, Record<string, string>>;
};

type Language = { uuid?: string; name?: string; locale?: string; defaultLanguage?: boolean };

/** Sideways moves to try, nearest first. */
const SHIFTS = [0, ...Array.from({ length: 100 }, (_, i) => [(i + 1) * 10, (i + 1) * -10]).flat()];

const LANGUAGE_NAMES: Record<string, RegExp> = {
  sv: /svenska|swedish/i,
  en: /english|engelska/i,
};

type Placed = { vertex: { x?: number; y?: number }; wanted: Placement };

/** A satellite arrow follows each of its ends to where that symbol really stands. */
function moved(points: Array<{ x: number; y: number }>, from: Placed, to: Placed) {
  const shift = (point: { x: number; y: number }, end: Placed) => ({
    x: point.x + (end.vertex.x ?? 0) - end.wanted.box.x,
    y: point.y + (end.vertex.y ?? 0) - end.wanted.box.y,
  });
  const last = points[points.length - 1];
  const start = shift(points[0], from);
  const end = shift(last, to);
  if (start.x === end.x) return [start, end];
  const turn = points.length === 4 ? shift(points[1], to).y : Math.round((start.y + end.y) / 2);
  return [start, { x: start.x, y: turn }, { x: end.x, y: turn }, end];
}

/** Paragraphs apart by an empty line; lines that begin with "- " become a list. */
export function asHtml(text: string): string {
  const safe = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();
  return text
    .split(/\n{2,}/)
    .map((part) => {
      const lines = part.split("\n").filter((l) => l.trim());
      const items = lines.filter((l) => l.startsWith("- "));
      const head = lines.filter((l) => !l.startsWith("- ")).map(safe);
      const list = items.map((l) => `<li>${safe(l.slice(2))}</li>`).join("");
      return `${head.length ? `<p>${head.join("<br>")}</p>` : ""}${list ? `<ul>${list}</ul>` : ""}`;
    })
    .join("");
}

export class ImsDrawer extends ProcessWriter {
  /** Locale to the repository's language id, the proposal's own language first. */
  private async locales(repositoryId: string, wanted: string[]) {
    const page = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/languages",
      pathParams: { repositoryId },
    })) as { data?: Language[] };
    const found = new Map<string, string>();
    for (const locale of wanted) {
      const name = LANGUAGE_NAMES[locale.split("_")[0]];
      const match = page.data?.find((l) => l.locale === locale || name?.test(l.name ?? ""));
      if (match?.uuid) found.set(locale, match.uuid);
    }
    const primary = found.get(wanted[0]) ?? (await this.defaultLanguageId(repositoryId));
    if (!primary) throw new Error(`${NOTHING_WRITTEN} The repository has no language.`);
    found.set(wanted[0], primary);
    return found;
  }

  private async metrics(repositoryId: string): Promise<LayoutMetrics> {
    const config = await this.getRepoConfig(repositoryId);
    // The configuration's size entry carries other fields that a vertex does not take.
    const size = (type: string) => {
      const { width, height } = this.sizeFor(config, toApiObjectType(type));
      return { width, height };
    };
    const { distance } = this.layoutGaps(config);
    return {
      size,
      inside: (type) => labelPlacementForObjectType(toApiObjectType(type), size(type)) === "inside",
      label: (title) => {
        // A word that cannot be broken is as wide as it is, whatever the usual width.
        const words = applySoftBreaks(title).split(/[\s\u00AD]+/);
        const longest = Math.max(...words.map((w) => stripSoftBreaks(w).length));
        const { width, height } = this.measureOutsideLabel(title);
        return { width: Math.max(width, Math.ceil(longest * LABEL_CHAR_WIDTH)), height };
      },
      gaps: distance,
    };
  }

  private async canvas(repositoryId: string, modelId: string): Promise<ImsCanvas> {
    this.invalidateCanvas(repositoryId, modelId);
    return (await this.client.request({
      path: CANVAS,
      pathParams: { repositoryId, modelId },
    })) as ImsCanvas;
  }

  async draw(args: DrawImsArgs) {
    const { repositoryId } = args;
    const p = readImsProposal(args.proposal);
    const errors = validateIms(this.pack, p).findings.filter((f) => f.severity === "error");
    if (errors.length)
      throw new Error(
        `${NOTHING_WRITTEN} The proposal has errors: ${[...new Set(errors.map((f) => `${f.code} ${f.path}`))].join(", ")}`,
      );
    const config = await this.getRepoConfig(repositoryId);
    try {
      prepareImsModel(p, extractAllowedTypes(config).objectTypes);
    } catch (error) {
      throw new Error(`${NOTHING_WRITTEN} ${error instanceof Error ? error.message : error}`);
    }

    const nodes = [
      { id: p.processId, type: "process", title: p.title, titles: p.titles },
      ...p.activities.map((a) => ({ ...a, type: "activity" })),
      ...p.objects,
      ...(p.gateways ?? []),
    ];
    const translated = { ...args.descriptions };
    for (const a of p.activities) if (a.descriptions) translated[a.id] = a.descriptions;
    const wanted = [
      p.language,
      ...Object.values(translated).flatMap((d) => Object.keys(d)),
      ...p.relations.flatMap((r) => Object.keys(r.conditions ?? {})),
      ...nodes.flatMap((n) => Object.keys(n.titles ?? {})),
    ];
    const languages = await this.locales(repositoryId, [...new Set(wanted)]);
    for (const locale of wanted)
      if (!languages.has(locale))
        throw new Error(`${NOTHING_WRITTEN} Missing repository language ${locale}`);
    const locales = [...languages.keys()];
    const metrics = await this.metrics(repositoryId);
    const layout = layoutIms(p, locales, metrics);
    const clashes = overlaps(layout, metrics.inside);
    if (clashes.length)
      throw new Error(`${NOTHING_WRITTEN} The layout overlaps itself: ${clashes.join(", ")}`);

    const describedBy = p.activities.some((a) => a.description)
      ? await this.descriptionType(repositoryId)
      : undefined;

    // Given symbols are verified before anything is created.
    const symbols: Record<string, string> = {};
    for (const [node, id] of Object.entries(args.symbols ?? {})) {
      const known = nodes.find((n) => n.id === node);
      if (!known) throw new Error(`${NOTHING_WRITTEN} symbols names unknown node ${node}.`);
      const symbol = await symbolResource.get(this.client, repositoryId, id, "SIMPLE");
      if (symbolType(symbol.objectType ?? "") !== symbolType(known.type))
        throw new Error(`${NOTHING_WRITTEN} Symbol ${id} of node ${node} has the wrong type.`);
      symbols[node] = id;
    }
    // Recover a partial first drawing with no receipt. Resolve every placed symbol
    // before creating anything. Ambiguous names must not silently duplicate a flow.
    if (args.modelId && !Object.keys(symbols).length) {
      const existing = await this.canvas(repositoryId, args.modelId);
      const placed = new Set(
        (existing.vertices ?? []).map((v) =>
          typeof v.symbol === "string" ? v.symbol : v.symbol?.uuid,
        ),
      );
      const primary = languages.get(p.language);
      const normalized = (s: string) => stripSoftBreaks(s).trim().toLowerCase();
      for (const id of placed) {
        if (!id || !primary)
          throw new Error(`${NOTHING_WRITTEN} Missing existing symbol or language.`);
        const actual = await symbolResource.get(this.client, repositoryId, id, "ALL");
        const title = actual.titles?.[primary]?.title;
        const matches = nodes.filter(
          (n) =>
            title &&
            symbolType(n.type) === symbolType(actual.objectType ?? "") &&
            normalized(titleIn(n, p.language)) === normalized(title),
        );
        // A single shared symbol may have multiple placements in the same proposal.
        const variants = new Set(
          matches.map((n) => JSON.stringify(locales.map((lang) => normalized(titleIn(n, lang))))),
        );
        if (variants.size !== 1 || matches.some((n) => Object.hasOwn(symbols, n.id)))
          throw new Error(
            `${NOTHING_WRITTEN} Cannot uniquely bind existing symbol ${id}. Check the model before drawing.`,
          );
        for (const n of matches) symbols[n.id] = id;
      }
    }
    const made = { symbols: 0, vertices: 0, edges: 0 };
    let modelId = args.modelId;
    try {
      const cache = new Map<string, string>();
      for (const node of nodes) {
        const key = JSON.stringify([
          symbolType(node.type),
          ...locales.map((lang) => titleIn(node, lang).trim().toLowerCase()),
        ]);
        let id = symbols[node.id] ?? cache.get(key);
        if (!id) {
          const found = await this.findOrCreate(repositoryId, node, p.language, languages);
          id = found.id;
          if (found.created) made.symbols++;
        }
        symbols[node.id] = id;
        cache.set(key, id);
      }

      if (!modelId) {
        const created = (await this.client.request({
          method: "POST",
          path: "/api/v1/repositories/{repositoryId}/models",
          pathParams: { repositoryId },
          body: {
            modelType: toApiModelType("process"),
            titles: await this.modelTitlesForLanguages(
              repositoryId,
              languages.get(p.language) as string,
              p.title,
            ),
          },
        })) as { uuid?: string };
        if (!created.uuid) throw new Error("2c8 returned no model id");
        modelId = created.uuid;
      }
      if (p.titles && Object.keys(p.titles).length) {
        const path = "/api/v1/repositories/{repositoryId}/models/{modelId}" as const;
        const pathParams = { repositoryId, modelId };
        type Titles = { titles?: Record<string, { title?: string }> };
        const read = async () => (await this.client.request({ path, pathParams })) as Titles;
        const had = await read();
        const changes: Record<string, { title: string; translated: boolean }> = {};
        for (const [locale, title] of Object.entries(p.titles)) {
          const id = languages.get(locale);
          if (!id) throw new Error(`Missing model language ${locale}`);
          const old = had.titles?.[id]?.title;
          if (old === title) continue;
          if (old && old !== p.title) throw new Error(`Model title conflict ${locale}`);
          changes[id] = { title, translated: true };
        }
        if (Object.keys(changes).length) {
          await this.client.request({
            path,
            pathParams,
            method: "PATCH",
            body: { titles: changes },
          });
          const actual = await read();
          for (const [id, v] of Object.entries(changes))
            if (actual.titles?.[id]?.title !== v.title)
              throw new Error(`Model title readback failed ${id}`);
        }
      }
      const localLabels = new Map(
        layout.edges.map((r) => [`${r.from}>${r.to}>${r.type}`, r.conditions]),
      );
      const conditions = new Map(
        layout.edges.map((e) => [`${e.from}>${e.to}>${e.type}`, e.condition]),
      );
      const canvas = await this.canvas(repositoryId, modelId);
      const vertices = [...(canvas.vertices ?? [])];
      const edges = [...(canvas.edges ?? [])];
      const id = (ref: unknown) =>
        typeof ref === "string" ? ref : ((ref as { uuid?: string } | undefined)?.uuid ?? "");
      const chosen = new Map<string, { vertex: (typeof vertices)[number]; wanted: Placement }>();
      const used = new Set<string>();

      // What stands already is found first. A new step of the flow then goes by a neighbour
      // that stands, and what hangs on an activity goes by the activity.
      const stands = (p: Placement) => vertices.some((v) => id(v.symbol) === symbols[p.node]);
      const rank = (p: Placement) => (p.activity ? 2 : stands(p) ? 0 : 1);
      const order = [...layout.placements].sort(
        (a, b) => rank(a) - rank(b) || (rank(a) === 1 ? a.box.x - b.box.x : 0),
      );
      const flows = layout.edges.filter((e) => !e.points);
      const middle = (b: { y?: number; height?: number }) => (b.y ?? 0) + (b.height ?? 0) / 2;
      for (const placement of order) {
        const symbol = symbols[placement.node];
        const free = vertices.filter((v) => !used.has(v.uuid ?? "") && id(v.symbol) === symbol);
        let vertex: (typeof vertices)[number] | undefined = free[0];
        // A satellite belongs to its activity: its arrow says which placement it is.
        const anchor = placement.activity ? chosen.get(placement.activity) : undefined;
        const near =
          anchor ??
          [
            ...flows.filter((e) => e.to === placement.key).map((e) => e.from),
            ...flows.filter((e) => e.from === placement.key).map((e) => e.to),
          ]
            .map((key) => chosen.get(key))
            .find((found) => found !== undefined);
        const dx = near ? (near.vertex.x ?? 0) - near.wanted.box.x : 0;
        const dy = near ? middle(near.vertex) - middle(near.wanted.box) : 0;
        if (placement.activity) {
          vertex = free.find((v) =>
            edges.some(
              (e) =>
                id(e.fromVertex) === v.uuid &&
                id(e.toVertex) === anchor?.vertex.uuid &&
                lightNormType(e.edgeType) === lightNormType(placement.relation),
            ),
          );
        }
        if (!vertex) {
          const at = (shift: number) => {
            const box = {
              ...placement.box,
              x: Math.round(placement.box.x + dx + shift),
              y: Math.max(8, Math.round(placement.box.y + dy)),
            };
            const labels: Record<string, Box> = {};
            for (const [locale, language] of languages) {
              const label = placement.labels[locale];
              labels[language] = {
                ...label,
                x: label.x + dx + shift,
                y: Math.max(0, label.y + dy),
              };
            }
            return { box, labels };
          };
          // Left by an interrupted run: in one of the places tried and not yet connected.
          const left = (box: Box) =>
            free.find(
              (v) =>
                Math.abs((v.x ?? 0) - box.x) <= 2 &&
                Math.abs((v.y ?? 0) - box.y) <= 2 &&
                !edges.some((e) => id(e.fromVertex) === v.uuid || id(e.toVertex) === v.uuid),
            );
          const outside = (v: (typeof vertices)[number]) =>
            metrics.inside(lightNormType(v.objectType)) ? [] : Object.values(v.labels ?? {});
          const taken = ({ box, labels }: ReturnType<typeof at>) => {
            const mine = [
              box,
              ...(metrics.inside(placement.type) ? [] : Object.values(labels)),
            ] as Box[];
            return vertices.some((v) =>
              [v, ...outside(v)].some((other) => mine.some((m) => other && hit(m, other))),
            );
          };
          let place = at(0);
          for (const shift of SHIFTS) {
            const tried = at(shift);
            if (tried.box.x < 8) continue;
            vertex = placement.activity ? left(tried.box) : undefined;
            if (vertex) break;
            // With no free place in reach it stands where computed, and the read-back says so.
            if (!taken(tried)) {
              place = tried;
              break;
            }
          }
          if (!vertex) {
            const { box, labels } = place;
            const fallback = await this.defaultLanguageId(repositoryId);
            if (fallback) labels[fallback] ??= labels[languages.get(p.language) as string];
            const created = (await this.client.request({
              method: "POST",
              path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices",
              pathParams: { repositoryId, modelId },
              body: { ...box, symbol, centerLabel: false, labels },
            })) as { uuid?: string };
            if (!created.uuid) throw new Error("2c8 returned no vertex id");
            vertex = {
              ...box,
              uuid: created.uuid,
              symbol,
              objectType: toApiObjectType(placement.type),
              labels,
            };
            vertices.push(vertex);
            made.vertices++;
          }
        }
        used.add(vertex.uuid ?? "");
        chosen.set(placement.key, { vertex, wanted: placement });
      }

      const boxes = vertices.map((v) => ({
        ...v,
        x: v.x ?? 0,
        y: v.y ?? 0,
        width: v.width ?? 0,
        height: v.height ?? 0,
      }));
      const names = vertices.flatMap((v) =>
        metrics.inside(lightNormType(v.objectType))
          ? []
          : (Object.values(v.labels ?? {}).filter((l) => l?.width && l.height) as Box[]),
      );
      const drawnFlows = edges.filter((e) => lightNormType(e.edgeType) === "flow");
      const lines = drawnFlows.flatMap((e) => (e.points ? [e.points] : []));
      const boxOf = (uuid: string | undefined) => {
        const found = boxes.find((b) => b.uuid === uuid);
        if (!found) throw new Error(`No box for ${uuid}`);
        return found;
      };
      const bySatellite = (
        points: Array<{ x: number; y: number }>,
        from: { y?: number },
        to: { y?: number },
        size: { width: number; height: number },
      ) => ({
        x: points[0].x - Math.floor(size.width / 2),
        y: points[0].y + ((from.y ?? 0) < (to.y ?? 0) ? 4 : -4 - size.height),
      });
      // The conditions that are there, and those that will hang by the satellites.
      const said = edges
        .flatMap((e) => Object.values(e.labels ?? {}))
        .filter((l) => l?.title?.trim() && l.width && l.height) as Box[];
      for (const edge of layout.edges) {
        const from = chosen.get(edge.from);
        const to = chosen.get(edge.to);
        const condition = conditions.get(`${edge.from}>${edge.to}>${edge.type}`);
        if (!edge.points || !condition || !from || !to) continue;
        const size = conditionSize(condition);
        said.push({
          ...bySatellite(moved(edge.points, from, to), from.vertex, to.vertex, size),
          ...size,
        });
      }
      for (const edge of layout.edges) {
        const from = chosen.get(edge.from);
        const to = chosen.get(edge.to);
        if (!from || !to) throw new Error(`No placement for ${edge.from} or ${edge.to}`);
        const exists = edges.some(
          (e) =>
            id(e.fromVertex) === from.vertex.uuid &&
            id(e.toVertex) === to.vertex.uuid &&
            lightNormType(e.edgeType) === lightNormType(edge.type),
        );
        if (exists) continue;
        const points = edge.points
          ? moved(edge.points, from, to)
          : routeFlow(boxOf(from.vertex.uuid), boxOf(to.vertex.uuid), boxes, names, lines);
        if (!edge.points) lines.push(points);
        const condition = conditions.get(`${edge.from}>${edge.to}>${edge.type}`) ?? "";
        // On the arrow of a satellite the condition stands by the satellite, where there is room;
        // on a flow line it stands where it covers nothing.
        const variants = localLabels.get(`${edge.from}>${edge.to}>${edge.type}`) ?? {};
        const sizes = [condition, ...Object.values(variants)].map(conditionSize);
        const size = condition
          ? {
              width: Math.max(...sizes.map((s) => s.width)),
              height: Math.max(...sizes.map((s) => s.height)),
            }
          : { width: 40, height: 20 };
        const place = edge.points
          ? bySatellite(points, from.vertex, to.vertex, size)
          : placeCondition(points, size, condition ? [...boxes, ...names, ...said] : []);
        const label = {
          title: condition,
          rawTitle: condition,
          x: place.x,
          y: Math.max(0, place.y),
          ...size,
        };
        if (condition && !edge.points) said.push({ ...place, ...size });
        const fallback = await this.defaultLanguageId(repositoryId);
        const labels = Object.fromEntries(
          (await this.languageIds(repositoryId)).map((language) => [
            language,
            language === fallback ? label : { ...label, translated: true },
          ]),
        );
        for (const [locale, text] of Object.entries(variants)) {
          const id = languages.get(locale);
          if (id) labels[id] = { ...label, title: text, rawTitle: text, translated: true };
        }
        await this.client.request({
          method: "POST",
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/edges",
          pathParams: { repositoryId, modelId },
          body: {
            fromVertex: from.vertex.uuid,
            toVertex: to.vertex.uuid,
            edgeType: edge.type,
            points,
            labels,
          },
        });
        made.edges++;
      }
      const descriptions = describedBy
        ? await this.describe(
            repositoryId,
            p.activities.filter((a) => a.description),
            symbols,
            translated,
            args.previousDescriptions ?? {},
            languages,
            describedBy,
          )
        : 0;
      const check = checkImsModel({
        proposal: p,
        symbols,
        canvas: await this.canvas(repositoryId, modelId),
        inside: metrics.inside,
        languages,
        wanted: layout,
      });
      await this.checkTitles(repositoryId, p, symbols, languages, check);
      return {
        data: { modelId, revision: p.revision, symbols, created: made, descriptions, ...check },
        methodologyNotes: check.ok
          ? []
          : ["The model differs from the proposal. Nothing is corrected automatically."],
        nextSuggestedTools: ["check_ims_model"],
      };
    } catch (error) {
      // Running again with the model id completes what is missing.
      const message = error instanceof Error ? error.message : String(error);
      if (!modelId) throw error;
      throw new RecoveryError(`${message} (Run again with modelId ${modelId}.)`, {
        createdModelId: modelId,
      });
    }
  }

  private async checkTitles(
    repositoryId: string,
    p: ReturnType<typeof readImsProposal>,
    symbols: Record<string, string>,
    languages: Map<string, string>,
    check: ReturnType<typeof checkImsModel>,
  ) {
    const nodes = [
      { id: p.processId, titles: p.titles },
      ...p.activities,
      ...p.objects,
      ...(p.gateways ?? []),
    ];
    for (const node of nodes) {
      if (!node.titles || !Object.keys(node.titles).length) continue;
      const symbolId = symbols[node.id];
      // SIMPLE returns only uuid and objectType. Only ALL includes the language slots.
      const actual = symbolId
        ? await symbolResource.get(this.client, repositoryId, symbolId, "ALL")
        : undefined;
      for (const [locale, expected] of Object.entries(node.titles)) {
        const id = languages.get(locale);
        const title = id ? actual?.titles?.[id]?.title : undefined;
        if (!title || stripSoftBreaks(title).trim() !== stripSoftBreaks(expected).trim()) {
          check.findings.push({ code: "unexpected-title", node: node.id, detail: locale });
          check.ok = false;
        }
      }
    }
  }

  /** Read a model back and compare it with the proposal. Writes nothing. */
  async check(args: DrawImsArgs & { modelId: string; symbols: Record<string, string> }) {
    const metrics = await this.metrics(args.repositoryId);
    const p = readImsProposal(args.proposal);
    const nodes = [p, ...p.activities, ...p.objects, ...(p.gateways ?? [])];
    const locales = new Set([
      p.language,
      ...nodes.flatMap((n) => Object.keys(n.titles ?? {})),
      ...p.relations.flatMap((r) => Object.keys(r.conditions ?? {})),
      ...p.activities.flatMap((a) => Object.keys(a.descriptions ?? {})),
    ]);
    const languages = await this.locales(args.repositoryId, [...locales]);
    const check = checkImsModel({
      proposal: p,
      languages,
      wanted: layoutIms(p, [...locales], metrics),
      symbols: args.symbols,
      canvas: await this.canvas(args.repositoryId, args.modelId),
      inside: metrics.inside,
    });
    await this.checkTitles(args.repositoryId, p, args.symbols, languages, check);
    return { data: check, methodologyNotes: [], nextSuggestedTools: [] };
  }

  private async descriptionType(repositoryId: string) {
    const types = (await this.client.request({
      path: "/api/v1/repositories/{repositoryId}/description-types",
      pathParams: { repositoryId },
    })) as { data?: Array<{ uuid?: string; titles?: Record<string, { title?: string }> }> };
    const type = types.data?.find((t) =>
      Object.values(t.titles ?? {}).some((v) => /^(beskrivning|description)$/i.test(v.title ?? "")),
    )?.uuid;
    if (!type)
      throw new Error(
        `${NOTHING_WRITTEN} The repository has no description type Beskrivning/Description.`,
      );
    return type;
  }

  /**
   * How the work is done goes into the activity's description, not into more symbols, in every
   * language given. A text that somebody has written there already is left alone.
   */
  private async describe(
    repositoryId: string,
    activities: ReadonlyArray<{ id: string; description?: string }>,
    symbols: Record<string, string>,
    others: Record<string, Record<string, string>>,
    previous: Record<string, Record<string, string>>,
    languages: Map<string, string>,
    type: string,
  ) {
    const [own, ...rest] = [...languages];
    type Described = { descriptionType?: string; content?: Record<string, { value?: string }> };
    let written = 0;
    for (const a of activities) {
      const pathParams = { repositoryId, symbolId: symbols[a.id] };
      const had = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}/descriptions",
        pathParams,
      })) as { data?: Described[] };
      const content = had.data?.find((d) => d.descriptionType === type)?.content ?? {};
      const text = (id: string) => plainText(content[id]?.value);
      const missing: Record<string, { value: string }> = {};

      const update = (locale: string, id: string, value: string) => {
        const html = asHtml(value);
        if (text(id) === plainText(html)) return;
        const old = previous[a.id]?.[locale];
        if (!text(id) || (old && text(id) === plainText(asHtml(old))))
          missing[id] = { value: html };
        else
          throw new Error(`Description conflict on ${a.id} (${locale}); preserved existing text`);
      };
      update(own[0], own[1], a.description as string);
      for (const [locale, id] of rest) {
        const said = others[a.id]?.[locale]?.trim();
        if (said) update(locale, id, said);
      }
      if (!Object.keys(missing).length) continue;
      const kept = Object.entries(content).flatMap(([id, v]) =>
        plainText(v?.value) ? [[id, { value: v.value as string }]] : [],
      );
      await this.client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}/descriptions/{descriptionTypeId}",
        pathParams: { ...pathParams, descriptionTypeId: type },
        body: { content: { ...Object.fromEntries(kept), ...missing } },
      });
      const read = (await this.client.request({
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}/descriptions",
        pathParams,
      })) as { data?: Described[] };
      const verified = read.data?.find((d) => d.descriptionType === type)?.content;
      for (const [id, value] of Object.entries(missing))
        if (plainText(verified?.[id]?.value) !== plainText(value.value))
          throw new Error(`Description readback failed on ${a.id} (${id})`);
      written++;
    }
    return written;
  }

  private async findOrCreate(
    repositoryId: string,
    node: { type: string; title: string; titles?: Record<string, string> },
    language: string,
    languages: Map<string, string>,
  ) {
    const objectType = toApiObjectType(node.type);
    const primary = languages.get(language) as string;
    const title = titleIn(node, language);
    const plain = stripSoftBreaks(title).trim();
    const search = await this.reader.searchSymbols({
      repositoryId,
      query: plain,
      objectType,
      maxResults: "20",
    });
    const exact = withTitle(search.symbols, title, primary);
    if (exact?.uuid) return { id: exact.uuid, created: false };
    const titles = await this.titlesForLanguages(repositoryId, primary, plain, title);
    const fallback = await this.defaultLanguageId(repositoryId);
    for (const [locale, id] of languages) {
      const said = node.titles?.[locale];
      if (said && locale !== language) {
        titles[id] = { title: stripSoftBreaks(said).trim(), rawTitle: applySoftBreaks(said) };
        // The default language is the proposal's own unless it has its own wording.
        if (fallback && id !== fallback) titles[fallback] ??= titles[primary];
      }
    }
    const alternative = alternativeSymbolFor(node.type);
    const symbol = (await this.client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/symbols",
      pathParams: { repositoryId },
      body: { objectType, ...(alternative ? { alternativeSymbol: alternative } : {}), titles },
    })) as { uuid?: string };
    if (!symbol.uuid) throw new Error(`Failed to create symbol '${plain}' (${objectType})`);
    return { id: symbol.uuid, created: true };
  }
}
