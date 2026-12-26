import { describe, expect, it } from "vitest";
import { flowSideFaults, orthogonalPoints } from "./canvas-geometry.js";

const box = (x: number, y: number, objectType: string) => ({
  x,
  y,
  width: objectType === "activity" ? 75 : 30,
  height: objectType === "activity" ? 50 : 30,
  objectType,
});

const TYPES = ["activity", "businessObject", "DECISION", "or", "and", "process"];
const AT = [-200, -40, 0, 40, 200];

describe("FLOW in on the left, out on the right", () => {
  it("holds for every pair of types in every position", () => {
    for (const a of TYPES)
      for (const b of TYPES)
        for (const dx of AT)
          for (const dy of AT) {
            const from = box(400, 400, a);
            const to = box(400 + dx, 400 + dy, b);
            const points = orthogonalPoints(from, to, "FLOW");
            const where = `${a} to ${b} at ${dx},${dy}: ${JSON.stringify(points)}`;
            expect(flowSideFaults(from, to, points), where).toEqual({ out: false, in: false });
            // Only a gateway may start anywhere but the right edge.
            if (!["DECISION", "or", "and"].includes(a))
              expect(points[0].x, where).toBe(from.x + from.width);
            const last = points[points.length - 1];
            expect(last.y, where).toBe(to.y + to.height / 2);
          }
  });

  it("lets a gateway leave upward and downward", () => {
    const from = box(100, 100, "DECISION");
    expect(orthogonalPoints(from, box(300, 300, "activity"), "FLOW")[0]).toEqual({
      x: 115,
      y: 130,
    });
    expect(orthogonalPoints(from, box(300, 0, "activity"), "FLOW")[0]).toEqual({ x: 115, y: 100 });
  });

  it("finds a line into the top, out of the bottom or in from the right", () => {
    const from = box(100, 100, "businessObject");
    const to = box(300, 300, "activity");
    const down = [
      { x: 115, y: 130 },
      { x: 115, y: 325 },
      { x: 300, y: 325 },
    ];
    expect(flowSideFaults(from, to, down)).toEqual({ out: true, in: false });
    const top = [
      { x: 130, y: 115 },
      { x: 337, y: 115 },
      { x: 337, y: 300 },
    ];
    expect(flowSideFaults(from, to, top)).toEqual({ out: false, in: true });
    const fromRight = [
      { x: 130, y: 115 },
      { x: 420, y: 115 },
      { x: 420, y: 325 },
      { x: 375, y: 325 },
    ];
    expect(flowSideFaults(from, to, fromRight)).toEqual({ out: false, in: true });
  });
});
