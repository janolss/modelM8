import { describe, expect, it } from "vitest";
import { layoutHandovers } from "./handover-layout.js";

const p = (id: string) => ({ id, input: `${id} in`, output: `${id} out` });
const out = (layout: ReturnType<typeof layoutHandovers>, from: string) =>
  layout.edges
    .filter((e) => e.from === from)
    .map((e) => e.to)
    .toSorted();

describe("layoutHandovers", () => {
  it("draws one business object per handover, out of the creator and into the receiver", () => {
    const layout = layoutHandovers(
      [p("inc"), p("kris"), p("impr"), p("risk")],
      [
        { from: "inc", to: "impr", object: "Avvikelse" },
        { from: "kris", to: "impr", object: "Lärdom" },
      ],
    );
    expect(out(layout, "p:inc")).toEqual(["b:Avvikelse"]);
    expect(out(layout, "b:Avvikelse")).toEqual(["p:impr"]);
    expect(out(layout, "b:Lärdom")).toEqual(["p:impr"]);
    expect(out(layout, "b:inc in")).toEqual(["p:inc"]);
    expect(out(layout, "p:impr")).toEqual(["b:impr out"]);
    expect(layout.beside).toEqual(["risk"]);
    expect(layout.edges.some((e) => e.from === "p:risk" || e.to === "p:risk")).toBe(false);
    const at = (key: string) => layout.nodes.find((n) => n.key === key)!;
    expect(at("p:inc").column).toBeLessThan(at("b:Avvikelse").column);
    expect(at("b:Avvikelse").column).toBeLessThan(at("p:impr").column);
    const cells = layout.nodes.map((n) => `${n.column}:${n.row}`);
    expect(new Set(cells).size).toBe(cells.length);
  });

  it("shares one object between several receivers and survives a circle", () => {
    const layout = layoutHandovers(
      [p("a"), p("b"), p("c")],
      [
        { from: "a", to: "b", object: "Enhet" },
        { from: "a", to: "c", object: "Enhet" },
        { from: "c", to: "a", object: "Behov" },
      ],
    );
    expect(layout.nodes.filter((n) => n.ref === "Enhet")).toHaveLength(1);
    expect(out(layout, "b:Enhet")).toEqual(["p:b", "p:c"]);
    expect(out(layout, "b:Behov")).toEqual(["p:a"]);
  });
});
