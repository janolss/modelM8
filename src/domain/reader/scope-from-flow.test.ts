import { describe, expect, it } from "vitest";
import type { FlowStep } from "../../api/types.js";
import { scopeFromFlow } from "./scope-from-flow.js";

const step = (s: Partial<FlowStep> & { title: string; objectType: string }): FlowStep =>
  ({ inputs: [], outputs: [], x: 0, y: 0, ...s }) as FlowStep;

describe("scopeFromFlow", () => {
  it("never reads a styrdokument or mall without a FLOW edge as a process input", () => {
    const act = step({ title: "Ta fram offert", objectType: "activity", x: 200 });
    const steps: FlowStep[] = [
      step({ title: "Förfrågan", objectType: "businessObject", x: 100, outputs: [act] }),
      act,
      step({
        title: "Offert",
        objectType: "businessObject",
        x: 300,
        inputs: [act],
      }),
      // satellites: attached by CONTROLS / IS_USED_BY only, so no FLOW inputs or outputs
      step({ title: "Prispolicy", objectType: "core_document", x: 200, y: -80 }),
      step({ title: "Offertmall", objectType: "core_document", x: 200, y: 80 }),
    ];
    const scope = scopeFromFlow("m1", { steps });
    expect(scope.inputs.map((i) => i.title)).toEqual(["Förfrågan"]);
    expect(scope.outputs.map((o) => o.title)).toEqual(["Offert"]);
  });

  it("still reads a document that really sits on the FLOW spine", () => {
    const act = step({ title: "Ta fram offert", objectType: "activity", x: 200 });
    const steps: FlowStep[] = [
      step({ title: "Prislista", objectType: "document", x: 100, outputs: [act] }),
      act,
      step({ title: "Offert", objectType: "businessObject", x: 300, inputs: [act] }),
    ];
    expect(scopeFromFlow("m1", { steps }).inputs.map((i) => i.title)).toEqual(["Prislista"]);
  });
});
