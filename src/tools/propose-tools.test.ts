import { describe, expect, it } from "vitest";
import { briefNamingChecks } from "./propose-tools.js";

describe("briefNamingChecks", () => {
  it("lists the failing checks in full and only counts the passing ones", () => {
    const brief = briefNamingChecks([
      { title: "Generera lead", objectType: "activity", pass: true, hint: "Infinitive verb + noun" },
      { title: "Godkänd order", objectType: "businessObject", pass: false, hint: "status echo", rule: "status-echo" },
      { title: "Order", objectType: "businessObject", pass: true, hint: "Noun" },
    ]);
    expect(brief.namingChecksPassed).toBe(2);
    expect(brief.namingChecks).toEqual([
      { title: "Godkänd order", objectType: "businessObject", pass: false, hint: "status echo", rule: "status-echo" },
    ]);
  });

  it("copes with a proposal that has no checks", () => {
    expect(briefNamingChecks(undefined)).toEqual({ namingChecks: [], namingChecksPassed: 0 });
  });
});
