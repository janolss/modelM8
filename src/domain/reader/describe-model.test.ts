import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../../api/twoc8-client.js";
import { ProcessReader } from "../process-reader.js";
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

describe("describeModel", () => {
  it("names each symbol's layer by its layer type, and says what it could not read", async () => {
    const reader = (layers: unknown) =>
      new ProcessReader({
        request: async ({ path }: { path: string }) => {
          if (path.endsWith("/canvas")) {
            return {
              vertices: [
                vertex("a", "Ekonom", 0, 0, 20, {
                  layer: "type-1",
                  hasDocument: true,
                  symbol: "s",
                }),
              ],
              edges: [],
            };
          }
          if (path.endsWith("/layers")) {
            if (!layers) throw new Error("503");
            return layers;
          }
          if (path.includes("/symbols/")) throw new Error("503");
          return { uuid: "m", modelType: "PROCESS_MODEL", titles: {} };
        },
      } as unknown as TwoC8Client);
    const args = { repositoryId: "r", modelId: "m" };

    const read = await reader({
      total: 1,
      data: [{ layerType: "type-1", titles: label("Ansvar") }],
    }).describeModel(args);
    expect(read.symbols).toMatchObject([{ name: "Ekonom", layer: "Ansvar" }]);
    expect(read.methodologyNotes).toContain(
      "Documents could not be read for 1 symbol(s) that have them.",
    );

    const unread = await reader(null).describeModel(args);
    expect(unread.methodologyNotes).toContain("Layer names could not be read.");
  });
});

describe("describeCanvas", () => {
  it("does not give a number that a title already has", () => {
    const { symbols } = describeCanvas(
      {
        vertices: [
          vertex("a", "Server", 0, 0),
          vertex("b", "Server", 40, 0),
          vertex("c", "Server #1", 80, 0),
        ],
        edges: [],
      },
      new Map(),
    );
    expect(new Set(symbols.map((s) => s.name)).size).toBe(3);
  });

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
