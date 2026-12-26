import { describe, expect, it } from "vitest";
import { repeatedBusinessObjects } from "./repeated-objects.js";
import type { ModelProposal } from "./types.js";

const proposal = (titles: string[], more: Partial<ModelProposal> = {}) =>
  ({
    chain: titles.map((title) => ({
      title,
      kind: title.startsWith("Göra") ? "activity" : "businessObject",
    })),
    ...more,
  }) as ModelProposal;

describe("a business object stands once in an activity flow", () => {
  it("names the object that comes again after an activity", () => {
    expect(
      repeatedBusinessObjects(proposal(["Kontoplan", "Göra A", "kontoplan", "Göra B", "Avtal"])),
    ).toEqual(["kontoplan"]);
    expect(
      repeatedBusinessObjects(
        proposal(["Lead", "Göra A", "Offert"], { secondaryOutputs: ["Lead"] }),
      ),
    ).toEqual(["Lead"]);
  });

  it("accepts an answer that leads on along the chain", () => {
    const branches = [
      { fromTitle: "Godkänd?", toTitle: "Offert", toKind: "businessObject" as const },
    ];
    expect(repeatedBusinessObjects(proposal(["Lead", "Göra A", "Offert"], { branches }))).toEqual(
      [],
    );
  });
});
