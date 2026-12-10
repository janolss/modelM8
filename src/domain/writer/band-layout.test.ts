import { describe, expect, it } from "vitest";
import { coreBandStartX } from "./band-layout.js";
import { SPINE_START_X } from "./constants.js";

const chevron = (x: number, y: number) => ({ x, y, width: 120, height: 50 });

describe("coreBandStartX", () => {
  it("starts at the left edge when only management and support rows are placed", () => {
    const management = [0, 1, 2, 3].map((i) => chevron(80 + i * 130, 40));
    const support = [0, 1].map((i) => chevron(80 + i * 130, 400));
    expect(coreBandStartX([...management, ...support], 200, 50, 10)).toBe(SPINE_START_X);
  });

  it("starts to the right of what already stands on the core row", () => {
    const spine = [chevron(80, 200), chevron(210, 210)];
    const management = [chevron(80, 40), chevron(900, 40)];
    expect(coreBandStartX([...management, ...spine], 200, 50, 10)).toBe(210 + 120 + 10);
  });

  it("starts at the left edge when nothing is placed", () => {
    expect(coreBandStartX([], 200, 50, 10)).toBe(SPINE_START_X);
  });
});
