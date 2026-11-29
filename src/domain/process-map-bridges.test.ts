import { describe, expect, it, vi } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { ProcessReader } from "./process-reader.js";

type Bo = { title: string; symbolId?: string };

function fixture(overview: Bo, previous: Bo, next: Bo) {
  const reader = new ProcessReader({} as TwoC8Client);
  const scope = (modelId: string, inputs: Bo[], outputs: Bo[]) => ({
    modelId,
    processTitle: modelId,
    inputs,
    outputs,
    secondaryOutputs: [],
    rule: "",
    methodologyNotes: [],
    nextSuggestedTools: [],
  });
  vi.spyOn(reader, "getDetailProcessScope").mockImplementation(async ({ modelId }) =>
    modelId === "previous" ? scope(modelId, [], [previous]) : scope(modelId, [next], []),
  );
  return reader.validateProcessMapBoBridges({
    repositoryId: "synthetic",
    chain: [
      { kind: "process", title: "Previous", detailModelId: "previous" },
      { kind: "businessObject", ...overview },
      { kind: "process", title: "Next", detailModelId: "next" },
    ],
  });
}

describe("process map bridge identity", () => {
  it("accepts the same symbol UUID even when titles differ", async () => {
    const result = await fixture(
      { title: "Overview", symbolId: "shared" },
      { title: "Output", symbolId: "shared" },
      { title: "Input", symbolId: "shared" },
    );
    expect(result.ok).toBe(true);
    expect(result.checks.find((check) => check.kind === "handoff")).toMatchObject({
      ok: true,
      inPreviousOutputs: { hit: true, by: "symbolId" },
      inNextInputs: { hit: true, by: "symbolId" },
    });
  });

  it("rejects matching titles with distinct symbol UUIDs", async () => {
    const result = await fixture(
      { title: "Order", symbolId: "overview" },
      { title: "Order", symbolId: "previous" },
      { title: "Order", symbolId: "next" },
    );
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.kind === "handoff")).toMatchObject({ ok: false });
    expect(result.errors.some((error) => error.startsWith("HANDOFF:"))).toBe(true);
  });

  it.each(["previous", "next"])(
    "requires the %s detail to share the overview UUID",
    async (side) => {
      const shared = { title: "Order", symbolId: "shared" };
      const different = { title: "Order", symbolId: "different" };
      const result = await fixture(
        shared,
        side === "previous" ? different : shared,
        side === "next" ? different : shared,
      );
      expect(result.ok).toBe(false);
      expect(result.checks.find((check) => check.kind === "handoff")).toMatchObject({
        ok: false,
        inPreviousOutputs: { hit: side !== "previous" },
        inNextInputs: { hit: side !== "next" },
      });
    },
  );

  it.each([
    [
      { title: "Order" },
      { title: "Order", symbolId: "shared" },
      { title: "Order", symbolId: "shared" },
    ],
    [
      { title: "Order", symbolId: "shared" },
      { title: "Order" },
      { title: "Order", symbolId: "shared" },
    ],
    [
      { title: "Order", symbolId: "shared" },
      { title: "Order", symbolId: "shared" },
      { title: "Order" },
    ],
  ])("does not verify a bridge when a symbol UUID is missing", async (overview, previous, next) => {
    const result = await fixture(overview, previous, next);
    expect(result.ok).toBe(false);
    expect(result.checks.find((check) => check.kind === "handoff")).toMatchObject({ ok: false });
    expect(result.errors.find((error) => error.startsWith("HANDOFF:"))).toContain("missing");
  });
});
