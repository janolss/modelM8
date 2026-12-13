import { describe, expect, it } from "vitest";
import { describeCanvas } from "./describe-model.js";

const label = (title: string) => ({ sv: { title } });
const vertex = (uuid: string, title: string, x: number, y: number, size = 20, more = {}) => ({
  uuid,
  x,
  y,
  width: size,
  height: size,
  objectType: "APPLICATION",
  labels: label(title),
  ...more,
});

describe("describeCanvas", () => {
  it("tells placements with the same title apart by the box around them", () => {
    const { symbols, connections } = describeCanvas(
      {
        vertices: [
          vertex("prod", "Produktion", 0, 0, 100),
          vertex("dev", "Utveckling", 0, 200, 100),
          vertex("a", "nginx", 10, 10),
          vertex("b", "nginx", 10, 210),
          vertex("c", "Databas", 50, 10, 20, { layer: "l1" }),
          vertex("d", "Fri", 500, 500),
          vertex("e", "Fri", 540, 500),
        ],
        edges: [
          { fromVertex: "a", toVertex: "c", edgeType: "INTERRELATES_WITH", labels: label("SQL") },
          { fromVertex: "b", toVertex: "d", edgeType: "FLOW" },
        ],
      },
      new Map([["l1", "Teknik"]]),
    );
    expect(symbols.map((s) => s.name)).toEqual([
      "Produktion",
      "nginx (Produktion)",
      "Databas",
      "Utveckling",
      "nginx (Utveckling)",
      "Fri #1",
      "Fri #2",
    ]);
    expect(symbols[1]?.inside).toBe("Produktion");
    expect(symbols[2]?.layer).toBe("Teknik");
    expect(symbols[5]?.inside).toBeUndefined();
    expect(connections).toEqual([
      { from: "nginx (Produktion)", to: "Databas", relation: "INTERRELATES_WITH", label: "SQL" },
      { from: "nginx (Utveckling)", to: "Fri #1", relation: "FLOW", label: undefined },
    ]);
  });
});
