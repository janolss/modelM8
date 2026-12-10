import { SPINE_START_X } from "./constants.js";

type Box = { x: number; y: number; width: number; height: number };

/**
 * Where core-band chevrons without a FLOW start. They go to the right of what already stands
 * on the core row (an existing FLOW spine), and at the left edge when that row is empty:
 * management above and support below it are other rows and do not push the core aside.
 */
export function coreBandStartX(
  reserved: readonly Box[],
  rowTop: number,
  rowHeight: number,
  gapX: number,
): number {
  let maxRight: number | null = null;
  for (const box of reserved) {
    const overlapsRow = box.y < rowTop + rowHeight && box.y + box.height > rowTop;
    if (overlapsRow) maxRight = Math.max(maxRight ?? SPINE_START_X, box.x + box.width);
  }
  return maxRight === null ? SPINE_START_X : Math.round(maxRight + gapX);
}
