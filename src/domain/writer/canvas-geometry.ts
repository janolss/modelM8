import {
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  PROCESS_EDGE_INSET,
  PROCESS_ROUTE_STUB,
} from "./constants.js";

export type LayoutBox = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  objectType?: string;
};

export function boxCenter(b: { x?: number; y?: number; width?: number; height?: number }): {
  x: number;
  y: number;
} {
  const w = b.width ?? DEFAULT_WIDTH;
  const h = b.height ?? DEFAULT_HEIGHT;
  return {
    x: (b.x ?? 0) + Math.floor(w / 2),
    y: (b.y ?? 0) + Math.floor(h / 2),
  };
}

export function isProcessObjectType(objectType?: string): boolean {
  const t = (objectType ?? "").toLowerCase().replace(/[\s_-]/g, "");
  return t === "process" || t === "processmodel";
}

export function isActivityObjectType(objectType?: string): boolean {
  const t = (objectType ?? "").toLowerCase().replace(/[\s_-]/g, "");
  return t === "activity";
}

/** A choice or join (or/and): the one symbol a FLOW may also leave upward or downward. */
export function isGatewayObjectType(objectType?: string): boolean {
  const t = (objectType ?? "").toLowerCase().replace(/[\s_-]/g, "");
  return t === "decision" || t === "gateway" || t === "or" || t === "and";
}

export function isFlowEdgeType(edgeType?: string): boolean {
  if (!edgeType) return false;
  const key = edgeType
    .trim()
    .toLowerCase()
    .replace(/[_\s-]/g, "");
  return key === "flow" || key === "sequence";
}

/**
 * Attachment point on the box border facing a target point (2c8 style).
 */
export function borderAttachment(
  box: { x?: number; y?: number; width?: number; height?: number },
  toward: { x: number; y: number },
): { x: number; y: number; side: "top" | "bottom" | "left" | "right" } {
  const x = box.x ?? 0;
  const y = box.y ?? 0;
  const w = box.width ?? DEFAULT_WIDTH;
  const h = box.height ?? DEFAULT_HEIGHT;
  const cx = x + Math.floor(w / 2);
  const cy = y + Math.floor(h / 2);
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      return { x: x + w, y: cy, side: "right" };
    }
    return { x, y: cy, side: "left" };
  }
  if (dy >= 0) {
    return { x: cx, y: y + h, side: "bottom" };
  }
  return { x: cx, y, side: "top" };
}

/**
 * FLOW incoming attach on left. Process chevrons inset into body;
 * activities use the left AABB edge (no inset).
 */
export function flowLeftAttach(box: LayoutBox): { x: number; y: number; side: "left" } {
  const x = box.x ?? 0;
  const y = box.y ?? 0;
  const w = box.width ?? DEFAULT_WIDTH;
  const h = box.height ?? DEFAULT_HEIGHT;
  const inset = isProcessObjectType(box.objectType) ? Math.floor(w * PROCESS_EDGE_INSET) : 0;
  return {
    x: x + inset,
    y: y + Math.floor(h / 2),
    side: "left",
  };
}

/** FLOW outgoing attach on right edge (no inset — matches MT). */
export function flowRightAttach(box: { x?: number; y?: number; width?: number; height?: number }): {
  x: number;
  y: number;
  side: "right";
} {
  const x = box.x ?? 0;
  const y = box.y ?? 0;
  const w = box.width ?? DEFAULT_WIDTH;
  const h = box.height ?? DEFAULT_HEIGHT;
  return {
    x: x + w,
    y: y + Math.floor(h / 2),
    side: "right",
  };
}

type Point = { x: number; y: number };

/**
 * A FLOW line. The rule has no other cases: it enters a symbol in its left edge and leaves
 * in its right edge. Only an or/and gateway may also leave at its top or bottom.
 */
export function flowPoints(from: LayoutBox, to: LayoutBox): Point[] {
  const end = flowLeftAttach(to);
  const out = flowRightAttach(from);
  const height = from.height ?? DEFAULT_HEIGHT;
  const top = from.y ?? 0;
  if (isGatewayObjectType(from.objectType) && Math.abs(end.y - out.y) > height / 2) {
    const x = boxCenter(from).x;
    if (end.x > x) {
      const y = end.y > out.y ? top + height : top;
      return [
        { x, y },
        { x, y: end.y },
        { x: end.x, y: end.y },
      ];
    }
  }
  const start = { x: out.x, y: out.y };
  const enter = { x: end.x, y: end.y };
  if (enter.x > start.x) {
    if (start.y === enter.y) return [start, enter];
    const middle = Math.floor((start.x + enter.x) / 2);
    return [start, { x: middle, y: start.y }, { x: middle, y: enter.y }, enter];
  }
  // The target is not to the right: round through a free band, still out right and in left.
  const bottom = top + height;
  const targetTop = to.y ?? 0;
  const targetBottom = targetTop + (to.height ?? DEFAULT_HEIGHT);
  const band =
    targetTop > bottom
      ? Math.floor((bottom + targetTop) / 2)
      : targetBottom < top
        ? Math.floor((targetBottom + top) / 2)
        : Math.max(bottom, targetBottom) + PROCESS_ROUTE_STUB;
  const right = start.x + PROCESS_ROUTE_STUB;
  const left = enter.x - PROCESS_ROUTE_STUB;
  return [
    start,
    { x: right, y: start.y },
    { x: right, y: band },
    { x: left, y: band },
    { x: left, y: enter.y },
    enter,
  ];
}

/**
 * Which ends of a drawn FLOW line break the rule above: `out` where it leaves, `in` where it
 * arrives. Read from the line's own segments, so a wrong direction counts as a wrong side.
 */
export function flowSideFaults(from: LayoutBox, to: LayoutBox, points: ReadonlyArray<Point>) {
  if (points.length < 2) return { out: false, in: false };
  const near = 8;
  const [first, second] = points;
  const last = points[points.length - 1];
  const before = points[points.length - 2];
  const top = from.y ?? 0;
  const bottom = top + (from.height ?? DEFAULT_HEIGHT);
  const right = (from.x ?? 0) + (from.width ?? DEFAULT_WIDTH);
  const level = (a: Point, b: Point) => Math.abs(a.y - b.y) <= 2;
  const rightOut = level(first, second) && second.x > first.x && first.x >= right - near;
  const vertical = Math.abs(first.x - second.x) <= 2;
  const gatewayOut =
    isGatewayObjectType(from.objectType) &&
    vertical &&
    ((first.y <= top + near && second.y < first.y) ||
      (first.y >= bottom - near && second.y > first.y));
  const leftIn = level(before, last) && last.x > before.x && last.x <= flowLeftAttach(to).x + near;
  return { out: !(rightOut || gatewayOut), in: !leftIn };
}

/** A line that is not a FLOW: between what is stacked above and below an activity. */
function stackedPoints(from: LayoutBox, to: LayoutBox): Point[] {
  const fy = from.y ?? 0;
  const fh = from.height ?? DEFAULT_HEIGHT;
  const ty = to.y ?? 0;
  const th = to.height ?? DEFAULT_HEIGHT;
  const fromCenter = boxCenter(from);
  const toCenter = boxCenter(to);
  const below = fy >= ty + th - 2;
  const above = fy + fh <= ty + 2;
  const p0 = below
    ? { x: fromCenter.x, y: fy, side: "top" }
    : above
      ? { x: fromCenter.x, y: fy + fh, side: "bottom" }
      : borderAttachment(from, toCenter);
  const pN = below
    ? { x: toCenter.x, y: ty + th }
    : above
      ? { x: toCenter.x, y: ty }
      : borderAttachment(to, fromCenter);
  const start = { x: p0.x, y: p0.y };
  const end = { x: pN.x, y: pN.y };
  if (start.x === end.x || start.y === end.y) return [start, end];
  if (p0.side === "left" || p0.side === "right") {
    const x = Math.floor((start.x + end.x) / 2);
    return [start, { x, y: start.y }, { x, y: end.y }, end];
  }
  const y = Math.floor((start.y + end.y) / 2);
  return [start, { x: start.x, y }, { x: end.x, y }, end];
}

/** Orthogonal polyline with endpoints on symbol borders (not centers). */
export function orthogonalPoints(from: LayoutBox, to: LayoutBox, edgeType?: string): Point[] {
  return !edgeType || isFlowEdgeType(edgeType) ? flowPoints(from, to) : stackedPoints(from, to);
}

/** True when the segment passes through the inside of the box (touching the border is fine). */
export function segmentCrossesBox(
  a: { x: number; y: number },
  b: { x: number; y: number },
  box: { x: number; y: number; width: number; height: number },
  inset = 3,
): boolean {
  const left = box.x + inset;
  const right = box.x + box.width - inset;
  const top = box.y + inset;
  const bottom = box.y + box.height - inset;
  if (right <= left || bottom <= top) return false;
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - left],
    [dx, right - a.x],
    [-dy, a.y - top],
    [dy, bottom - a.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 < t1;
}

export function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  pad = 6,
): boolean {
  return !(
    a.x + a.width + pad <= b.x ||
    b.x + b.width + pad <= a.x ||
    a.y + a.height + pad <= b.y ||
    b.y + b.height + pad <= a.y
  );
}

/**
 * Nudge down first, then right — avoids turning multi-I/O stacks into a
 * horizontal sequence. Never leave two symbols on the same coordinates.
 */
export function findFreePlacement(
  occupied: Array<{ x: number; y: number; width: number; height: number }>,
  x: number,
  y: number,
  width: number,
  height: number,
  stepX = 24,
  stepY = 24,
): { x: number; y: number; shifted: boolean } {
  const collides = (cx: number, cy: number) =>
    occupied.some((o) => boxesOverlap({ x: cx, y: cy, width, height }, o));
  const cx0 = Math.round(x);
  const cy0 = Math.round(y);
  if (!collides(cx0, cy0)) {
    return { x: cx0, y: cy0, shifted: false };
  }
  for (let i = 1; i <= 100; i++) {
    const downY = cy0 + i * stepY;
    if (!collides(cx0, downY)) {
      return { x: cx0, y: downY, shifted: true };
    }
    const rightX = cx0 + i * stepX;
    if (!collides(rightX, cy0)) {
      return { x: rightX, y: cy0, shifted: true };
    }
    if (!collides(rightX, downY)) {
      return { x: rightX, y: downY, shifted: true };
    }
  }
  return {
    x: cx0,
    y: cy0 + 100 * stepY,
    shifted: true,
  };
}

/**
 * Group consecutive FLOW business objects so only the first stays on the
 * spine; extras are stacked below (multi input/output layout).
 */
export function groupSpineNodes<T extends { kind: string }>(
  nodes: T[],
): Array<{ type: "bo-group"; items: T[] } | { type: "step"; item: T }> {
  const groups: Array<{ type: "bo-group"; items: T[] } | { type: "step"; item: T }> = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (node.kind === "businessObject") {
      const items: T[] = [];
      while (i < nodes.length && nodes[i].kind === "businessObject") {
        items.push(nodes[i]);
        i += 1;
      }
      groups.push({ type: "bo-group", items });
    } else {
      groups.push({ type: "step", item: node });
      i += 1;
    }
  }
  return groups;
}

/**
 * FLOW spine placement: only nudge horizontally so BO and process stay on
 * the same vertical midline (never shift Y independently).
 */
export function findFreePlacementOnSpine(
  occupied: Array<{ x: number; y: number; width: number; height: number }>,
  x: number,
  y: number,
  width: number,
  height: number,
  stepX = 24,
): { x: number; y: number; shifted: boolean } {
  const collides = (cx: number) =>
    occupied.some((o) => boxesOverlap({ x: cx, y: Math.round(y), width, height }, o));
  const cy = Math.round(y);
  const cx = Math.round(x);
  if (!collides(cx)) {
    return { x: cx, y: cy, shifted: false };
  }
  for (let i = 1; i <= 200; i++) {
    const rightX = Math.round(x) + i * stepX;
    if (!collides(rightX)) {
      return { x: rightX, y: cy, shifted: true };
    }
  }
  return { x: Math.round(x) + 200 * stepX, y: cy, shifted: true };
}
