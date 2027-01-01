// K11. Compare a model as 2c8 returns it with the proposal it was drawn from.
// Identity is the symbol id from the drawing receipt, never a title.
import { lightNormType } from "../util/model-type-sets.js";
import { type Box, hit, type Layout } from "./ims-layout.js";
import type { ImsProposal } from "./ims-proposal.js";
import { flowSideFaults, segmentCrossesBox } from "./writer/canvas-geometry.js";

type Ref = string | { uuid?: string; objectType?: string };
export type ImsCanvas = {
  vertices?: Array<{
    uuid?: string;
    symbol?: Ref;
    objectType?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    labels?: Record<string, Partial<Box> | undefined>;
  }>;
  edges?: Array<{
    uuid?: string;
    fromVertex?: Ref;
    toVertex?: Ref;
    edgeType?: string;
    hideArrow?: boolean;
    points?: Array<{ x: number; y: number }>;
    labels?: Record<
      string,
      { title?: string; x?: number; y?: number; width?: number; height?: number } | undefined
    >;
  }>;
};

export type ImsFinding = { code: string; node: string; activity?: string; detail?: string };

const refId = (ref: Ref | undefined) => (typeof ref === "string" ? ref : (ref?.uuid ?? ""));

/** 2c8 type of a proposal type, compared without case and separators. */
export function symbolType(type: string): string {
  const key = lightNormType(type);
  return ["or", "and", "gateway"].includes(key) ? "decision" : key;
}

export function checkImsModel(args: {
  proposal: ImsProposal;
  /** Node id (and the process id) to symbol id. */
  symbols: Record<string, string>;
  canvas: ImsCanvas;
  languages?: Map<string, string>;
  /** Whether the type shows its label inside the symbol. */
  inside: (type: string) => boolean;
  /** Where the configured distances put everything. Without it distances are not judged. */
  wanted?: Layout;
}) {
  const { proposal: p, symbols, canvas, inside } = args;
  const vertices = canvas.vertices ?? [];
  const edges = canvas.edges ?? [];
  const byId = new Map(vertices.map((v) => [v.uuid ?? "", v]));
  const symbolOf = (vertex: string) => refId(byId.get(vertex)?.symbol);
  const findings: ImsFinding[] = [];
  const add = (code: string, node: string, activity?: string, detail?: string) =>
    findings.push({ code, node, activity, detail });

  const types = new Map<string, string>([[p.processId, "process"]]);
  for (const a of p.activities) types.set(a.id, "activity");
  for (const o of p.objects) types.set(o.id, o.type);
  for (const g of p.gateways ?? []) types.set(g.id, g.type);
  const flow = p.relations.filter((r) => r.type === "FLOW");
  const spine = [
    p.processId,
    ...p.activities.map((a) => a.id),
    ...(p.gateways ?? []).map((g) => g.id),
    ...p.objects.filter((o) => flow.some((r) => r.from === o.id || r.to === o.id)).map((o) => o.id),
  ];

  const checkType = (vertex: string, node: string, activity?: string) => {
    const v = byId.get(vertex);
    const found =
      (typeof v?.symbol === "object" ? v.symbol.objectType : undefined) ?? v?.objectType ?? "";
    const wanted = symbolType(types.get(node) ?? "");
    if (symbolType(found) !== wanted) add("wrong-type", node, activity, found);
  };

  // Steps of the flow stand once each. Equal names share a symbol and take turns.
  const placed = new Map<string, string>();
  const used = new Set<string>();
  for (const node of spine) {
    const vertex = vertices.find(
      (v) => !used.has(v.uuid ?? "") && refId(v.symbol) === symbols[node],
    )?.uuid;
    if (!vertex) {
      add("missing-symbol", node);
      continue;
    }
    used.add(vertex);
    placed.set(node, vertex);
    checkType(vertex, node);
  }

  const expected = new Set<string>();
  const accept = (from: string, to: string, type: string) =>
    expected.add(`${from}>${to}>${lightNormType(type)}`);
  const between = (from: string, to: string) =>
    edges.filter((e) => refId(e.fromVertex) === from && refId(e.toVertex) === to);
  const said = (edge: (typeof edges)[number], r: ImsProposal["relations"][number]) => {
    if (!r.condition) return true;
    const label = (locale: string, text: string) => {
      const id = args.languages?.get(locale);
      return id
        ? edge.labels?.[id]?.title?.trim() === text.trim()
        : Object.values(edge.labels ?? {}).some((l) => l?.title?.trim() === text.trim());
    };
    return (
      label(p.language, r.condition) &&
      Object.entries(r.conditions ?? {}).every(([locale, text]) => label(locale, text))
    );
  };
  for (const r of p.relations) {
    const activity = r.type === "FLOW" ? undefined : r.to;
    const target = placed.get(r.to);
    if (r.type === "FLOW") {
      const source = placed.get(r.from);
      if (!source || !target) continue;
      const found = between(source, target).filter((e) => lightNormType(e.edgeType) === "flow");
      if (!found.length)
        add(between(target, source).length ? "reversed" : "missing-relation", r.from, r.to, r.type);
      else {
        if (found.length > 1) add("duplicate-relation", r.from, r.to, r.type);
        if (found.some((e) => e.hideArrow)) add("hidden-arrow", r.from, r.to);
        if (!found.some((e) => said(e, r))) add("missing-condition", r.from, r.to, r.condition);
        accept(source, target, r.type);
      }
      continue;
    }
    if (!target) continue;
    const symbol = symbols[r.from];
    const arriving = edges.filter(
      (e) => refId(e.toVertex) === target && symbolOf(refId(e.fromVertex)) === symbol,
    );
    const found = arriving.filter((e) => lightNormType(e.edgeType) === lightNormType(r.type));
    if (!found.length) {
      const backwards = edges.some(
        (e) => refId(e.fromVertex) === target && symbolOf(refId(e.toVertex)) === symbol,
      );
      // An arrow of another type from the same symbol may belong to another relation.
      const other = arriving.length
        ? !p.relations.some((x) => x !== r && x.from === r.from && x.to === r.to)
        : false;
      add(
        backwards ? "reversed" : other ? "wrong-relation" : "missing-relation",
        r.from,
        activity,
        r.type,
      );
      continue;
    }
    if (found.length > 1) add("duplicate-relation", r.from, activity, r.type);
    const vertex = refId(found[0].fromVertex);
    used.add(vertex);
    accept(vertex, target, r.type);
    checkType(vertex, r.from, activity);
    if (found[0].hideArrow) add("hidden-arrow", r.from, activity);
    if (!found.some((e) => said(e, r))) add("missing-condition", r.from, activity, r.condition);
    const a = byId.get(target);
    const v = byId.get(vertex);
    const above = (v?.y ?? 0) + (v?.height ?? 0) <= (a?.y ?? 0);
    const below = (v?.y ?? 0) >= (a?.y ?? 0) + (a?.height ?? 0);
    if (r.type === "CONTROLS" ? !above : !below) add("wrong-side", r.from, activity, r.type);
  }

  const nodeOf = (symbol: string) => Object.keys(symbols).find((node) => symbols[node] === symbol);
  for (const v of vertices) {
    const node = nodeOf(refId(v.symbol));
    if (!node && !used.has(v.uuid ?? ""))
      add("unexpected-placement", v.uuid ?? "", undefined, refId(v.symbol));
    if (node && !used.has(v.uuid ?? "")) add("duplicate-placement", node, undefined, v.uuid);
  }
  for (const e of edges) {
    const from = refId(e.fromVertex);
    const to = refId(e.toVertex);
    if (!nodeOf(symbolOf(from)) || !nodeOf(symbolOf(to))) {
      add("unexpected-relation", from, to, e.uuid);
      continue;
    }
    if (!used.has(from) || !used.has(to)) continue;
    if (!expected.has(`${from}>${to}>${lightNormType(e.edgeType)}`))
      add("unexpected-relation", nodeOf(symbolOf(from)) ?? from, nodeOf(symbolOf(to)), e.edgeType);
  }

  const name = (vertex: string) => nodeOf(symbolOf(vertex)) ?? vertex;
  // FLOW goes in on the left and out on the right, and never through another symbol.
  for (const e of edges) {
    if (lightNormType(e.edgeType) !== "flow" || !e.points) continue;
    const from = byId.get(refId(e.fromVertex));
    const to = byId.get(refId(e.toVertex));
    if (!from || !to) continue;
    const a = name(from.uuid ?? "");
    const b = name(to.uuid ?? "");
    const fault = flowSideFaults(from, to, e.points);
    if (fault.out) add("flow-wrong-exit", a, undefined, b);
    if (fault.in) add("flow-wrong-entry", b, undefined, a);
    const points = e.points;
    for (const other of vertices) {
      if (other === from || other === to) continue;
      const box = {
        x: other.x ?? 0,
        y: other.y ?? 0,
        width: other.width ?? 0,
        height: other.height ?? 0,
      };
      if (points.slice(1).some((point, i) => segmentCrossesBox(points[i], point, box)))
        add("flow-through-symbol", a, undefined, name(other.uuid ?? ""));
    }
  }
  // Steps next to each other stand as near as the configuration says, on a straight line.
  const wide = new Map(args.wanted?.placements.map((v) => [v.key, v.box]));
  for (const r of flow) {
    const [a, b] = [byId.get(placed.get(r.from) ?? ""), byId.get(placed.get(r.to) ?? "")];
    const [from, to] = [wide.get(r.from), wide.get(r.to)];
    if (!a || !b || !from || !to) continue;
    const gap = (left: Partial<Box>, right: Partial<Box>) =>
      (right.x ?? 0) - (left.x ?? 0) - (left.width ?? 0);
    if (gap(a, b) > gap(from, to) + 2) add("too-far-apart", r.from, undefined, r.to);
    const level = (left: Partial<Box>, right: Partial<Box>) =>
      Math.abs((left.y ?? 0) + (left.height ?? 0) / 2 - (right.y ?? 0) - (right.height ?? 0) / 2);
    const line = between(a.uuid ?? "", b.uuid ?? "").find((e) => e.points)?.points;
    const beside =
      level(from, to) <= 1 &&
      !spine.some((n) => {
        const box = wide.get(n);
        return box && level(box, from) <= 1 && box.x > from.x && box.x < to.x;
      });
    if (beside && (level(a, b) > 1 || (line?.length ?? 2) > 2))
      add("bent-flow", r.from, undefined, r.to);
  }
  const outside = (v: (typeof vertices)[number], language: string) =>
    inside(lightNormType(v.objectType)) ? undefined : v.labels?.[language];
  const languages = new Set(vertices.flatMap((v) => Object.keys(v.labels ?? {})));
  for (const [i, a] of vertices.entries()) {
    for (const b of vertices.slice(i + 1)) {
      const pair = name(b.uuid ?? "");
      if (hit(a, b)) add("symbol-overlap", name(a.uuid ?? ""), undefined, pair);
      for (const language of languages) {
        const x = outside(a, language);
        const y = outside(b, language);
        if ((x && y && hit(x, y)) || (x && hit(x, b)) || (y && hit(y, a)))
          add("label-overlap", name(a.uuid ?? ""), language, pair);
      }
    }
  }
  return { ok: findings.length === 0, findings };
}
