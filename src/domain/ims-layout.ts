// K11. Where everything in a proposal graph goes, decided before anything is written.
// The repository's configuration gives sizes and distances. The main way is one straight line,
// a side way goes below it, what controls an activity stands above it and who does it and what
// it uses below. A distance grows only where something would collide, and by no more than that.
import type { ImsProposal } from "./ims-proposal.js";
import {
  isGatewayObjectType,
  orthogonalPoints,
  segmentCrossesBox,
} from "./writer/canvas-geometry.js";
import { MIN_VERTEX_Y, SPINE_START_X, Y_ACTIVITY } from "./writer/constants.js";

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
  conditions?: Record<string, string>;
  points?: Array<{ x: number; y: number }>;
}

export type Layout = { placements: Placement[]; edges: LayoutEdge[] };

const MARGIN = 20;
/** Between symbols side by side under or over one activity, when their labels leave room. */
const SATELLITE_GAP = 16;
/** Between texts that would otherwise touch. */
const CLEAR = 4;
const LABEL_GAP = 3;
/** Below in reading order: performer, system, supporting document. */
const BELOW = ["RACI_RESPONSIBLE", "IS_USED_BY"];

/** Room for a condition on the arrow of something that hangs on an activity. */
export function conditionSize(condition: string | undefined): Size {
  if (!condition) return { width: 0, height: 0 };
  const width = Math.max(40, Math.min(120, condition.length * 6 + 12));
  return { width, height: Math.ceil((condition.length * 6) / (width - 12)) * 14 + 6 };
}

type Node = { id: string; type: string; title: string; titles?: Record<string, string> };

export function titleIn(node: Pick<Node, "title" | "titles">, locale: string): string {
  return node.titles?.[locale] ?? node.title;
}

export function layoutIms(
  p: ImsProposal,
  locales: readonly string[],
  metrics: LayoutMetrics,
): Layout {
  const space = (r: ImsProposal["relations"][number]) => {
    const sizes = [r.condition, ...Object.values(r.conditions ?? {})].map(conditionSize);
    return {
      width: Math.max(...sizes.map((s) => s.width)),
      height: Math.max(...sizes.map((s) => s.height)),
    };
  };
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
  const { lane, stack } = lanes(spine, layer, flow);
  const isGateway = (n: { type: string }) => n.type === "or" || n.type === "and";
  const hanging = (activity: string, top: boolean) =>
    p.relations
      .filter((r) => r.to === activity && r.type !== "FLOW" && (r.type === "CONTROLS") === top)
      .sort((a, b) => BELOW.indexOf(a.type) - BELOW.indexOf(b.type));

  const labelsFor = (n: Omit<Node, "id">, box: Box, side: "above" | "below") => {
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

  // A step and all that hangs on it move as one. Its places count from the middle of the step.
  type Cluster = { places: Placement[]; edges: LayoutEdge[]; said: Box[] };
  const cluster = (n: Node): Cluster => {
    const size = metrics.size(n.type);
    const box = { x: -Math.round(size.width / 2), y: -Math.round(size.height / 2), ...size };
    const out: Cluster = {
      // A way out of a choice may go straight down, so its question stands above it.
      places: [
        {
          key: n.id,
          node: n.id,
          type: n.type,
          box,
          labels: labelsFor(n, box, isGateway(n) ? "above" : "below"),
        },
      ],
      edges: [],
      said: [],
    };
    if (n.type !== "activity") return out;
    for (const top of [true, false]) {
      const row = hanging(n.id, top);
      const end = { x: 0, y: top ? box.y : box.y + box.height };
      let symbolEdge = 0;
      let textEdge = 0;
      const middles = row.map((r, i) => {
        const what = node(r.from);
        const own = metrics.size(what.type).width;
        const text = Math.max(
          own,
          space(r).width,
          ...(metrics.inside(what.type)
            ? []
            : locales.map((l) => metrics.label(titleIn(what, l)).width)),
        );
        // The first stands right by the activity, the others beside it to the right.
        const middle = i
          ? Math.ceil(Math.max(symbolEdge + SATELLITE_GAP + own / 2, textEdge + CLEAR + text / 2))
          : 0;
        symbolEdge = middle + own / 2;
        textEdge = middle + text / 2;
        return middle;
      });
      const room = Math.max(0, ...row.map((r) => space(r).height));
      const usual = top ? metrics.gaps.top : metrics.gaps.bottom;
      let turnAt = room ? 6 : Math.round(usual / 2);
      // An arrow from the side passes under the name of the result it reaches in under.
      if (!top)
        for (const r of flow.filter((r) => r.from === n.id)) {
          const result = node(r.to);
          const place = metrics.size(result.type);
          for (const l of locales) {
            const name = metrics.label(titleIn(result, l));
            const from = box.x + box.width + metrics.gaps.right + (place.width - name.width) / 2;
            if ((middles.at(-1) ?? 0) > from - CLEAR)
              turnAt = Math.max(
                turnAt,
                Math.ceil(place.height / 2) + LABEL_GAP + name.height + CLEAR - end.y,
              );
          }
        }
      const away = room ? Math.max(usual, room + 12 + turnAt) : Math.max(usual, turnAt + 8);
      row.forEach((r, i) => {
        const what = node(r.from);
        const own = metrics.size(what.type);
        const middle = middles[i];
        const at = {
          x: middle - Math.round(own.width / 2),
          y: top ? end.y - away - own.height : end.y + away,
          ...own,
        };
        const key = `${r.from}@${n.id}:${r.type}`;
        out.places.push({
          key,
          node: r.from,
          type: what.type,
          activity: n.id,
          relation: r.type,
          side: top ? "top" : "bottom",
          box: at,
          labels: labelsFor(what, at, top ? "above" : "below"),
        });
        const start = { x: middle, y: top ? at.y + at.height : at.y };
        const turn = top ? end.y - turnAt : end.y + turnAt;
        out.edges.push({
          from: key,
          to: n.id,
          type: r.type,
          condition: r.condition,
          conditions: r.conditions,
          // 2c8 refuses a point that repeats, as when the arrow goes straight.
          points:
            start.x === end.x
              ? [start, end]
              : [start, { x: start.x, y: turn }, { x: end.x, y: turn }, end],
        });
        if (r.condition) {
          const said = space(r);
          out.said.push({
            x: middle - Math.floor(said.width / 2),
            y: top ? start.y + 4 : start.y - 4 - said.height,
            ...said,
          });
        }
      });
    }
    return out;
  };
  const clusters = new Map(spine.map((n) => [n.id, cluster(n)]));
  /** The arrows of what stands beside, thin as they are: no text of a neighbour may lie on them. */
  const arrows = (c: Cluster) =>
    c.edges.flatMap((e) =>
      (e.points ?? []).slice(1).map((q, i) => {
        const o = (e.points ?? [])[i];
        return {
          x: Math.min(o.x, q.x),
          y: Math.min(o.y, q.y),
          width: Math.abs(o.x - q.x) + 1,
          height: Math.abs(o.y - q.y) + 1,
        };
      }),
    );
  const solid = (c: Cluster) => [
    ...c.places.flatMap((v) => [v.box, ...(metrics.inside(v.type) ? [] : Object.values(v.labels))]),
    ...c.said,
    ...arrows(c),
  ];
  const shift = (box: Box, dx: number, dy: number) => ({ ...box, x: box.x + dx, y: box.y + dy });

  // Several inputs or results by one step stand in a stack, each clear of the one above.
  const down = new Map<string, number>();
  for (const n of [...spine].sort((a, b) => (stack.get(a.id) ?? 0) - (stack.get(b.id) ?? 0))) {
    const above = spine.find(
      (o) =>
        layer.get(o.id) === layer.get(n.id) &&
        lane.get(o.id) === lane.get(n.id) &&
        (stack.get(o.id) ?? 0) === (stack.get(n.id) ?? 0) - 1,
    );
    const foot = (id: string) =>
      Math.max(...solid(clusters.get(id) as Cluster).map((b) => b.y + b.height));
    const head = Math.min(...solid(clusters.get(n.id) as Cluster).map((b) => b.y));
    down.set(n.id, above ? (down.get(above.id) ?? 0) + foot(above.id) + CLEAR * 2 - head : 0);
  }

  // Columns stand at the configured distance. Only a real collision moves one, and then only
  // as far as it takes. Lanes are kept apart in height, so a column is held up in its own lane.
  const columns = Map.groupBy(spine, (n) => layer.get(n.id) ?? 0);
  const middles = new Map<string, number>();
  const standing = new Map<number, Box[]>();
  let edge = 0;
  let before: number | undefined;
  for (const at of [...columns.keys()].sort((a, b) => a - b)) {
    const here = columns.get(at) ?? [];
    const width = Math.max(...here.map((n) => metrics.size(n.type).width));
    const said = flow
      .filter((r) => layer.get(r.from) === before && layer.get(r.to) === at && r.condition)
      .map((r) => space(r).width + CLEAR);
    const usual = Math.max(metrics.gaps.right, ...said);
    let middle = (before === undefined ? SPINE_START_X : edge + usual) + Math.round(width / 2);
    for (let again = true; again; ) {
      again = false;
      for (const n of here) {
        for (const box of solid(clusters.get(n.id) as Cluster)) {
          const mine = shift(box, middle, down.get(n.id) ?? 0);
          for (const other of standing.get(lane.get(n.id) ?? 0) ?? []) {
            if (!hit({ ...mine, x: mine.x - CLEAR }, other)) continue;
            middle += other.x + other.width + CLEAR - mine.x;
            mine.x = other.x + other.width + CLEAR;
            again = true;
          }
        }
      }
    }
    for (const n of here) {
      middles.set(n.id, middle);
      const row = lane.get(n.id) ?? 0;
      standing.set(row, [
        ...(standing.get(row) ?? []),
        ...solid(clusters.get(n.id) as Cluster).map((b) => shift(b, middle, down.get(n.id) ?? 0)),
      ]);
    }
    edge = middle - Math.round(width / 2) + width;
    before = at;
  }

  // The process stands once, in the top-left corner. The flow keeps its usual height unless
  // something above an activity would reach the edge or the process.
  const processNode = { type: "process", title: p.title, titles: p.titles };
  const processBox = { x: MARGIN, y: MARGIN, ...metrics.size("process") };
  const processLabels = labelsFor(processNode, processBox, "below");
  const corner = [processBox, ...(metrics.inside("process") ? [] : Object.values(processLabels))];
  const rows = [...standing.keys()].sort((a, b) => a - b);
  const heights = new Map<number, number>();
  let floor = 0;
  for (const row of rows) {
    const boxes = standing.get(row) ?? [];
    const head = Math.min(...boxes.map((b) => b.y));
    let y = Y_ACTIVITY + Math.round(metrics.size("activity").height / 2);
    if (row === rows[0]) {
      y = Math.max(y, MIN_VERTEX_Y - head);
      for (const box of boxes)
        for (const c of corner)
          if (hit(shift(box, 0, y), c)) y = Math.max(y, c.y + c.height + CLEAR - box.y);
    } else y = floor + metrics.gaps.bottom - head;
    heights.set(row, y);
    floor = y + Math.max(...boxes.map((b) => b.y + b.height));
  }

  const placements: Placement[] = [
    {
      key: p.processId,
      node: p.processId,
      type: "process",
      box: processBox,
      labels: processLabels,
    },
  ];
  const edges: LayoutEdge[] = flow.map((r) => ({
    from: r.from,
    to: r.to,
    type: r.type,
    condition: r.condition,
    conditions: r.conditions,
  }));
  for (const n of spine) {
    const dx = middles.get(n.id) ?? 0;
    const dy = (heights.get(lane.get(n.id) ?? 0) ?? 0) + (down.get(n.id) ?? 0);
    const c = clusters.get(n.id) as Cluster;
    for (const v of c.places)
      placements.push({
        ...v,
        box: shift(v.box, dx, dy),
        labels: Object.fromEntries(
          Object.entries(v.labels).map(([locale, box]) => [locale, shift(box, dx, dy)]),
        ),
      });
    for (const e of c.edges)
      edges.push({ ...e, points: e.points?.map((q) => ({ x: q.x + dx, y: q.y + dy })) });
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
  // What comes in from outside stands right before the step that needs it.
  for (const id of ids) {
    const uses = (next.get(id) ?? []).map((to) => layer.get(to) ?? 0);
    if (!targets.has(id) && uses.length) layer.set(id, Math.max(0, Math.min(...uses) - 1));
  }
  return layer;
}

/**
 * The way with the most left to do goes straight on; a side way takes the lane below. Further
 * inputs from outside, and further results nobody goes on from, stand in a stack by their step.
 */
function lanes(
  spine: Node[],
  layer: Map<string, number>,
  flow: Array<{ from: string; to: string }>,
) {
  const lane = new Map<string, number>();
  const stack = new Map<string, number>();
  const taken = new Map<string, number>();
  const at = (id: string) => layer.get(id) ?? 0;
  const typeOf = new Map(spine.map((n) => [n.id, n.type]));
  const gives = (id: string) => flow.filter((r) => r.from === id).map((r) => r.to);
  const gets = (id: string) => flow.filter((r) => r.to === id).map((r) => r.from);
  const left = new Map<string, number>();
  for (const n of [...spine].sort((a, b) => at(b.id) - at(a.id)))
    left.set(
      n.id,
      Math.max(
        0,
        ...gives(n.id)
          .filter((to) => at(to) > at(n.id))
          .map((to) => (left.get(to) ?? 0) + 1),
      ),
    );
  const input = (n: Node) => at(n.id) > 0 && !gets(n.id).length;
  const put = (id: string, row: number) => {
    const key = `${at(id)}:${row}`;
    lane.set(id, row);
    stack.set(id, taken.get(key) ?? 0);
    taken.set(key, (taken.get(key) ?? 0) + 1);
  };
  const columns = Map.groupBy(spine, (n) => at(n.id));
  for (const column of [...columns.keys()].sort((a, b) => a - b)) {
    const wanted = (columns.get(column) ?? [])
      .filter((n) => !input(n))
      .map((n) => {
        const rows = gets(n.id).flatMap((id) => lane.get(id) ?? []);
        return { n, first: rows.length ? Math.min(...rows) : 0 };
      })
      .sort((a, b) => a.first - b.first || (left.get(b.n.id) ?? 0) - (left.get(a.n.id) ?? 0));
    for (const { n, first } of wanted) {
      const ends = n.type === "businessObject" && !gives(n.id).length;
      let row = first;
      if (!ends) while (taken.has(`${column}:${row}`)) row++;
      put(n.id, row);
    }
  }
  for (const n of spine.filter(input)) {
    const rows = gives(n.id).map((id) => lane.get(id) ?? 0);
    const row = Math.min(...rows);
    // Nothing stands under a choice: that is where its side way goes down.
    const under = spine.some(
      (o) =>
        at(o.id) === at(n.id) && lane.get(o.id) === row && typeOf.get(o.id) !== "businessObject",
    );
    if (under && at(n.id) > 0) layer.set(n.id, at(n.id) - 1);
    put(n.id, row);
  }
  return { lane, stack };
}

export function hit(a: Partial<Box>, b: Partial<Box>): boolean {
  return (
    Math.min((a.x ?? 0) + (a.width ?? 0), (b.x ?? 0) + (b.width ?? 0)) >
      Math.max(a.x ?? 0, b.x ?? 0) &&
    Math.min((a.y ?? 0) + (a.height ?? 0), (b.y ?? 0) + (b.height ?? 0)) >
      Math.max(a.y ?? 0, b.y ?? 0)
  );
}

type Point = { x: number; y: number };

/**
 * A FLOW line out on the right and in on the left. The plain line is kept when it is free;
 * otherwise it goes round, in the nearest free row, first clear of labels and other lines.
 */
export function routeFlow(
  from: Box & { objectType?: string },
  to: Box & { objectType?: string },
  symbols: readonly Box[],
  labels: readonly Box[] = [],
  drawn: ReadonlyArray<readonly Point[]> = [],
): Point[] {
  const crosses = (points: readonly Point[], boxes: readonly Box[]) =>
    points.slice(1).some((p, i) => boxes.some((box) => segmentCrossesBox(points[i], p, box)));
  const others = symbols.filter((s) => s !== from && s !== to);
  const plain = orthogonalPoints(from, to, "FLOW");
  const start = { x: from.x + from.width, y: Math.round(from.y + from.height / 2) };
  const end = { x: to.x, y: Math.round(to.y + to.height / 2) };
  const straight = plain.length === 2 && !crosses(plain, others);
  if (straight) return plain;
  const choice = isGatewayObjectType(from.objectType);
  const near: Point[][] = [plain];
  // One turn on the way: close to the receiver first, where nothing else stands.
  if (plain.length === 4 && end.x > start.x)
    for (const x of [end.x - 20, start.x + 20, end.x - 12, start.x + 28])
      if (x > start.x && x < end.x) near.unshift([start, { x, y: start.y }, { x, y: end.y }, end]);
  near.sort((a, b) => Number(b[1].x === end.x - 20) - Number(a[1].x === end.x - 20));
  const rows = [
    ...new Set([...symbols, ...labels].flatMap((b) => [b.y - 10, b.y + b.height + 10])),
  ].filter((y) => y > 0);
  const rounds: Point[][] = [];
  const middle = Math.round(from.x + from.width / 2);
  for (const into of [20, 12, 28, 34])
    for (const y of rows.map(Math.round)) {
      for (const out of [20, 12, 28, 34])
        rounds.push([
          start,
          { x: start.x + out, y: start.y },
          { x: start.x + out, y },
          { x: end.x - into, y },
          { x: end.x - into, y: end.y },
          end,
        ]);
      // A choice may also be left upward or downward.
      if (choice && (y > from.y + from.height || y < from.y))
        rounds.push([
          { x: middle, y: y < from.y ? from.y : from.y + from.height },
          { x: middle, y },
          { x: end.x - into, y },
          { x: end.x - into, y: end.y },
          end,
        ]);
    }
  const length = (points: readonly Point[]) =>
    points
      .slice(1)
      .reduce((sum, p, i) => sum + Math.abs(p.x - points[i].x) + Math.abs(p.y - points[i].y), 0);
  // Lines to the same receiver, or from the same symbol, may run together.
  const same = (p: Point, q: Point) => p.x === q.x && p.y === q.y;
  const along = (points: readonly Point[]) =>
    drawn.some(
      (line) =>
        !same(line[line.length - 1], points[points.length - 1]) &&
        !same(line[0], points[0]) &&
        line.slice(1).some((q, j) => {
          const p = line[j];
          return points.slice(1).some((b, i) => {
            const a = points[i];
            const level = a.y === b.y && p.y === q.y && Math.abs(a.y - p.y) < 6;
            const upright = a.x === b.x && p.x === q.x && Math.abs(a.x - p.x) < 6;
            const share = (m: number, n: number, k: number, l: number) =>
              Math.min(Math.max(m, n), Math.max(k, l)) - Math.max(Math.min(m, n), Math.min(k, l)) >
              6;
            return (level && share(a.x, b.x, p.x, q.x)) || (upright && share(a.y, b.y, p.y, q.y));
          });
        }),
    );
  // 2c8 refuses a point that repeats.
  const clean = (points: Point[]) =>
    points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  // Fewest turns, then shortest.
  const free = [
    ...near.map(clean).filter((r) => !crosses(r, others)),
    ...rounds
      .map(clean)
      .filter((r) => !crosses(r, symbols))
      .sort((a, b) => a.length - b.length || length(a) - length(b)),
  ];
  return (
    free.find((r) => !crosses(r, labels) && !along(r)) ??
    free.find((r) => !crosses(r, labels)) ??
    free[0] ??
    plain
  );
}

/**
 * Where the condition of a FLOW line stands: above a level stretch or beside an upright one, longest
 * stretch first, at the first place that covers nothing.
 */
export function placeCondition(points: readonly Point[], size: Size, taken: readonly Box[]): Point {
  const stretches = points
    .slice(1)
    .map((b, i) => ({ a: points[i], b }))
    .sort(
      (p, q) =>
        Math.abs(q.a.x - q.b.x) +
        Math.abs(q.a.y - q.b.y) -
        Math.abs(p.a.x - p.b.x) -
        Math.abs(p.a.y - p.b.y),
    );
  const places = stretches.flatMap(({ a, b }) =>
    [0.5, 0.35, 0.65, 0.2, 0.8].flatMap((part) => {
      const x = Math.round(a.x + (b.x - a.x) * part - size.width / 2);
      const y = Math.round(a.y + (b.y - a.y) * part);
      return a.y === b.y
        ? [
            { x, y: y - size.height - 2 },
            { x, y: y + 4 },
          ]
        : [
            { x: a.x + 4, y: Math.round(y - size.height / 2) },
            { x: a.x - 4 - size.width, y: Math.round(y - size.height / 2) },
          ];
    }),
  );
  const free = places.find(
    (at) => at.x >= 0 && at.y >= 0 && !taken.some((box) => hit({ ...at, ...size }, box)),
  );
  return free ?? places[0];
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
