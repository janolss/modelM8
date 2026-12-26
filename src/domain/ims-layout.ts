// K11. Where everything in a proposal graph goes, decided before anything is written.
// One column per step of the flow, one lane per branch, a row above each activity for
// what controls it and a row below for who does it and what it uses.
import type { ImsProposal } from "./ims-proposal.js";

export type Size = { width: number; height: number };
export type Box = Size & { x: number; y: number };
export type Gaps = { top: number; bottom: number; left: number; right: number };

export interface LayoutMetrics {
  size(objectType: string): Size;
  /** Whether the type shows its label inside the symbol. */
  inside(objectType: string): boolean;
  /** Box of a label outside a symbol. */
  label(title: string): Size;
  gaps: Gaps;
}

export interface Placement {
  /** Node id, or `object@activity:RELATION` for what hangs on an activity. */
  key: string;
  node: string;
  type: string;
  activity?: string;
  relation?: string;
  side?: "top" | "bottom";
  box: Box;
  /** Label box per locale. */
  labels: Record<string, Box>;
}

export interface LayoutEdge {
  from: string;
  to: string;
  type: string;
  condition?: string;
  points?: Array<{ x: number; y: number }>;
}

export type Layout = { placements: Placement[]; edges: LayoutEdge[] };

const MARGIN = 40;
const SATELLITE_GAP = 16;
const COLUMN_GAP = 40;
const LANE_GAP = 40;
const LABEL_GAP = 3;
const ROW_GAP = 24;
/** Above first, and below in reading order: performer, system, supporting document. */
const BELOW = ["RACI_RESPONSIBLE", "IS_USED_BY"];

type Node = { id: string; type: string; title: string; titles?: Record<string, string> };

export function titleIn(node: Pick<Node, "title" | "titles">, locale: string): string {
  return node.titles?.[locale] ?? node.title;
}

export function layoutIms(
  p: ImsProposal,
  locales: readonly string[],
  metrics: LayoutMetrics,
): Layout {
  const nodes = new Map<string, Node>();
  for (const a of p.activities) nodes.set(a.id, { ...a, type: "activity" });
  for (const o of p.objects) nodes.set(o.id, o);
  for (const g of p.gateways ?? []) nodes.set(g.id, g);
  const node = (id: string) => {
    const found = nodes.get(id);
    if (!found) throw new Error(`unknown-reference: ${id}`);
    return found;
  };

  const flow = p.relations.filter((r) => r.type === "FLOW");
  const spine = [...nodes.values()].filter(
    (n) =>
      n.type === "activity" ||
      n.type === "or" ||
      n.type === "and" ||
      flow.some((r) => r.from === n.id || r.to === n.id),
  );
  const layer = layers(
    spine.map((n) => n.id),
    flow,
  );
  const hanging = (activity: string, top: boolean) =>
    p.relations
      .filter((r) => r.to === activity && r.type !== "FLOW" && (r.type === "CONTROLS") === top)
      .sort((a, b) => BELOW.indexOf(a.type) - BELOW.indexOf(b.type));

  const widest = (n: Node) =>
    Math.max(
      metrics.size(n.type).width,
      ...(metrics.inside(n.type) ? [] : locales.map((l) => metrics.label(titleIn(n, l)).width)),
    );
  const tallest = (n: Node) =>
    Math.max(0, ...locales.map((l) => metrics.label(titleIn(n, l)).height));
  const rowWidth = (ids: string[]) =>
    ids.reduce((sum, id) => sum + widest(node(id)), 0) +
    SATELLITE_GAP * Math.max(0, ids.length - 1);
  const rowHeight = (ids: string[]) =>
    ids.length
      ? Math.max(
          ...ids.map((id) => {
            const n = node(id);
            const height = metrics.size(n.type).height;
            return metrics.inside(n.type) ? height : height + LABEL_GAP + tallest(n);
          }),
        )
      : 0;

  const above = Math.max(metrics.gaps.top, ROW_GAP);
  const below = Math.max(metrics.gaps.bottom, ROW_GAP);
  let up = 0;
  let down = 0;
  for (const n of spine) {
    const half = metrics.size(n.type).height / 2;
    const top = n.type === "activity" ? hanging(n.id, true).map((r) => r.from) : [];
    const bottom = n.type === "activity" ? hanging(n.id, false).map((r) => r.from) : [];
    const under = metrics.inside(n.type) ? 0 : LABEL_GAP + tallest(n);
    up = Math.max(up, half + (top.length ? above + rowHeight(top) : 0));
    down = Math.max(down, half + Math.max(under, bottom.length ? below + rowHeight(bottom) : 0));
  }

  const lane = lanes(spine, layer, flow);
  const columns = new Map<number, number>();
  for (const n of spine) {
    const width =
      n.type === "activity"
        ? Math.max(
            widest(n),
            rowWidth(hanging(n.id, true).map((r) => r.from)),
            rowWidth(hanging(n.id, false).map((r) => r.from)),
          )
        : widest(n);
    const at = layer.get(n.id) ?? 0;
    columns.set(at, Math.max(columns.get(at) ?? 0, width));
  }
  const gap = Math.max(COLUMN_GAP, metrics.gaps.left, metrics.gaps.right);
  const left = new Map<number, number>();
  let x = MARGIN;
  for (const at of [...columns.keys()].sort((a, b) => a - b)) {
    left.set(at, x);
    x += (columns.get(at) ?? 0) + gap;
  }

  // The process stands once, in the top-left corner, above the flow.
  const processSize = metrics.size("process");
  const processBox = { x: MARGIN, y: MARGIN, ...processSize };
  const processNode = { id: p.processId, title: p.title, titles: p.titles };
  const labelsFor = (n: Node, box: Box, side: "above" | "below") => {
    const out: Record<string, Box> = {};
    for (const locale of locales) {
      if (metrics.inside(n.type)) {
        out[locale] = {
          x: box.x + 2,
          y: box.y + 2,
          width: Math.max(20, box.width - 4),
          height: Math.max(16, box.height - 4),
        };
        continue;
      }
      const size = metrics.label(titleIn(n, locale));
      out[locale] = {
        x: Math.round(box.x + (box.width - size.width) / 2),
        y: side === "above" ? box.y - LABEL_GAP - size.height : box.y + box.height + LABEL_GAP,
        ...size,
      };
    }
    return out;
  };
  const placements: Placement[] = [
    {
      key: p.processId,
      node: p.processId,
      type: "process",
      box: processBox,
      labels: labelsFor({ ...processNode, type: "process" }, processBox, "below"),
    },
  ];
  const underProcess =
    processBox.y +
    processBox.height +
    (metrics.inside("process") ? 0 : LABEL_GAP + tallest({ ...processNode, type: "process" }));
  const first = underProcess + LANE_GAP + up;
  const pitch = up + down + LANE_GAP;
  const boxes = new Map<string, Box>();
  for (const n of spine) {
    const at = layer.get(n.id) ?? 0;
    const size = metrics.size(n.type);
    const middle = first + (lane.get(n.id) ?? 0) * pitch;
    const box = {
      x: Math.round((left.get(at) ?? MARGIN) + ((columns.get(at) ?? 0) - size.width) / 2),
      y: Math.round(middle - size.height / 2),
      ...size,
    };
    boxes.set(n.id, box);
    placements.push({
      key: n.id,
      node: n.id,
      type: n.type,
      box,
      labels: labelsFor(n, box, "below"),
    });
  }

  const edges: LayoutEdge[] = flow.map((r) => ({
    from: r.from,
    to: r.to,
    type: r.type,
    condition: r.condition,
  }));
  for (const activity of p.activities) {
    const target = boxes.get(activity.id);
    if (!target) continue;
    for (const top of [true, false]) {
      const row = hanging(activity.id, top);
      let at = Math.round(target.x + target.width / 2 - rowWidth(row.map((r) => r.from)) / 2);
      row.forEach((r, i) => {
        const n = node(r.from);
        const size = metrics.size(n.type);
        const slot = widest(n);
        const box = {
          x: Math.round(at + (slot - size.width) / 2),
          y: top ? target.y - above - size.height : target.y + target.height + below,
          ...size,
        };
        // A label inside stays inside; one outside is turned away from the arrow.
        const key = `${r.from}@${activity.id}:${r.type}`;
        placements.push({
          key,
          node: r.from,
          type: n.type,
          activity: activity.id,
          relation: r.type,
          side: top ? "top" : "bottom",
          box,
          labels: labelsFor(n, box, top ? "above" : "below"),
        });
        const start = {
          x: Math.round(box.x + box.width / 2),
          y: top ? box.y + box.height : box.y,
        };
        const end = {
          x: Math.round(target.x + ((i + 1) * target.width) / (row.length + 1)),
          y: top ? target.y : target.y + target.height,
        };
        const turn = Math.round(top ? target.y - above / 2 : target.y + target.height + below / 2);
        edges.push({
          from: key,
          to: activity.id,
          type: r.type,
          // 2c8 refuses a point that repeats, as when the arrow goes straight down.
          points:
            start.x === end.x
              ? [start, end]
              : [start, { x: start.x, y: turn }, { x: end.x, y: turn }, end],
        });
        at += slot + SATELLITE_GAP;
      });
    }
  }
  return { placements, edges };
}

/** Longest path from a start. An arrow that closes a loop does not push its target on. */
function layers(ids: string[], flow: Array<{ from: string; to: string }>) {
  const next = new Map(ids.map((id) => [id, flow.filter((r) => r.from === id).map((r) => r.to)]));
  const state = new Map<string, "open" | "done">();
  const back = new Set<string>();
  const order: string[] = [];
  const visit = (id: string) => {
    state.set(id, "open");
    for (const to of next.get(id) ?? []) {
      if (state.get(to) === "open") back.add(`${id}>${to}`);
      else if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
    order.unshift(id);
  };
  const targets = new Set(flow.map((r) => r.to));
  for (const id of [...ids.filter((id) => !targets.has(id)), ...ids]) if (!state.has(id)) visit(id);
  const layer = new Map(ids.map((id) => [id, 0]));
  for (const id of order)
    for (const to of next.get(id) ?? [])
      if (!back.has(`${id}>${to}`))
        layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1));
  return layer;
}

/** A node keeps its predecessor's lane when it can; a second branch takes the next one. */
function lanes(
  spine: Node[],
  layer: Map<string, number>,
  flow: Array<{ from: string; to: string }>,
) {
  const lane = new Map<string, number>();
  const taken = new Set<string>();
  for (const n of [...spine].sort((a, b) => (layer.get(a.id) ?? 0) - (layer.get(b.id) ?? 0))) {
    const at = layer.get(n.id) ?? 0;
    const from = flow
      .filter((r) => r.to === n.id && lane.has(r.from))
      .map((r) => lane.get(r.from) ?? 0);
    let row = from.length ? Math.min(...from) : 0;
    while (taken.has(`${at}:${row}`)) row++;
    taken.add(`${at}:${row}`);
    lane.set(n.id, row);
  }
  return lane;
}

export function hit(a: Partial<Box>, b: Partial<Box>): boolean {
  return (
    Math.min((a.x ?? 0) + (a.width ?? 0), (b.x ?? 0) + (b.width ?? 0)) >
      Math.max(a.x ?? 0, b.x ?? 0) &&
    Math.min((a.y ?? 0) + (a.height ?? 0), (b.y ?? 0) + (b.height ?? 0)) >
      Math.max(a.y ?? 0, b.y ?? 0)
  );
}

/** Symbols and outside labels that cover each other, per locale. Nothing may. */
export function overlaps(layout: Layout, inside: (type: string) => boolean): string[] {
  const found: string[] = [];
  const locales = Object.keys(layout.placements[0]?.labels ?? {});
  for (const [i, a] of layout.placements.entries()) {
    for (const b of layout.placements.slice(i + 1)) {
      if (hit(a.box, b.box)) found.push(`symbol:${a.key}:${b.key}`);
      for (const locale of locales) {
        const x = inside(a.type) ? undefined : a.labels[locale];
        const y = inside(b.type) ? undefined : b.labels[locale];
        if ((x && y && hit(x, y)) || (x && hit(x, b.box)) || (y && hit(y, a.box)))
          found.push(`label:${locale}:${a.key}:${b.key}`);
      }
    }
  }
  return found;
}
