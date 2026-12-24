import { describe, expect, it } from "vitest";
import type { FlowStep } from "../../api/types.js";
import { scopeFromFlow } from "./scope-from-flow.js";

const step = (s: Partial<FlowStep> & { title: string; objectType: string }): FlowStep =>
  ({ inputs: [], outputs: [], x: 0, y: 0, ...s }) as FlowStep;

describe("scopeFromFlow on an overview", () => {
  it("does not take a process inside a grouped model for the model itself", () => {
    const scope = scopeFromFlow("m", {
      modelTitle: "Stödja inköp",
      steps: [step({ title: "Avropa från ramavtal", objectType: "process", symbolId: "child" })],
    });
    expect(scope.processTitle).toBe("Stödja inköp");
    expect(scope.processSymbolId).toBeUndefined();
  });

  it("keeps the corner process symbol of a detail flow", () => {
    const scope = scopeFromFlow("m", {
      modelTitle: "Köpa in",
      steps: [
        step({ title: "Köpa in", objectType: "process", symbolId: "own" }),
        step({ title: "Skriva avtal", objectType: "activity", x: 200 }),
      ],
    });
    expect(scope.processSymbolId).toBe("own");
  });
});
