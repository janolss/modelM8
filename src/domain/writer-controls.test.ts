import { describe, expect, it, vi } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { ProcessWriter } from "./process-writer.js";

/** The write steps below the public method, replaced so that only the typing is seen. */
function writer(typeOfGiven: string | undefined) {
  const w = new ProcessWriter({} as never, loadMethodologyPack());
  const made = vi.fn().mockResolvedValue("made");
  const linked = vi.fn().mockResolvedValue({ data: { alreadyLinked: false } });
  Object.assign(w, {
    resolveOrCreateSymbol: made,
    resolveSymbolObjectType: vi.fn().mockResolvedValue(typeOfGiven),
    linkActivitySatellite: linked,
  });
  return { w, made, linked };
}

const AT = { repositoryId: "r", modelId: "m", activityVertexId: "a", languageId: "l" };

describe("the type of what controls an activity", () => {
  it("makes a requirement from a title, and a document when no type is given", async () => {
    const one = writer(undefined);
    await one.w.setActivityControls({ ...AT, controlsTitle: "K", objectType: "requirement" });
    expect(one.made.mock.calls[0][0].objectType).toBe("requirement");
    expect(one.linked.mock.calls[0][0].objectType).toBe("requirement");

    const other = writer(undefined);
    await other.w.setActivityControls({ ...AT, controlsTitle: "D" });
    expect(other.made.mock.calls[0][0].objectType).toBe("core_document");
  });

  it("keeps the type of a given symbol", async () => {
    const { w, made, linked } = writer("REQUIREMENT");
    await w.setActivityControls({ ...AT, controlsSymbolId: "s", objectType: "core_document" });
    expect(made).not.toHaveBeenCalled();
    expect(linked.mock.calls[0][0].objectType).toBe("REQUIREMENT");
  });
});
