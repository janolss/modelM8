import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { getMethodologyTopic } from "../methodology/rules-engine.js";
import { ACTIVITIES, ACTIVITY_METHODS, BASE_TOOL_NAMES, baseFor } from "./activities.js";
import { activityIndex } from "./activity-index.js";
import { SERVER_INSTRUCTIONS } from "./instructions.js";

describe("activity index", () => {
  const index = activityIndex();

  it("holds the whole server instructions, in blocks that name known activities", () => {
    expect(index.instructionBlocks.map((block) => block.text).join("")).toBe(SERVER_INSTRUCTIONS);
    const ids = index.instructionBlocks.map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const block of index.instructionBlocks) {
      for (const activity of block.activities) {
        expect(Object.keys(ACTIVITIES), block.id).toContain(activity);
      }
    }
  });

  it("names only methodology topics that exist", () => {
    const pack = loadMethodologyPack();
    for (const method of ACTIVITY_METHODS) {
      expect((getMethodologyTopic(pack, method.topic) as { id?: string }).id).toBe(method.topic);
    }
  });

  it("does not name a topic for an activity that another topic already carries it to", () => {
    const pack = loadMethodologyPack();
    for (const activity of Object.keys(ACTIVITIES)) {
      const topics = ACTIVITY_METHODS.filter((m) => m.activities.includes(activity as never));
      const carried = topics.flatMap((m) =>
        ((getMethodologyTopic(pack, m.topic) as { parts?: Array<{ topic: string }> }).parts ?? [])
          .map((part) => part.topic)
          .filter((topic) => topic !== m.topic),
      );
      for (const { topic } of topics) expect(carried, activity).not.toContain(topic);
    }
  });

  it("keeps map and write-control rules out of the building of one model", () => {
    const given = (activities: string[]) =>
      activityIndex()
        .instructionBlocks.filter(
          (block) =>
            !block.activities.length || block.activities.some((a) => activities.includes(a)),
        )
        .map((block) => block.id);
    const maps = [
      "policy-0c",
      "policy-5d",
      "policy-13",
      "policy-14",
      "policy-22",
      "workflow-process-map",
      "workflow-top-map",
    ];
    const control = ["policy-0", "policy-19"];
    const one = given(["model", "documents", "review", "scoped"]);
    for (const id of [...maps, ...control]) expect(one).not.toContain(id);
    const several = given(["model", "documents", "review", "overview"]);
    for (const id of maps) expect(several).toContain(id);
    for (const id of control) expect(several).not.toContain(id);
    expect(given(["explore", "design"])).toEqual(
      expect.arrayContaining(["policy-13", "policy-14"]),
    );
  });

  it("marks basic tools by activity", () => {
    expect(baseFor("apply_model_proposal")).toEqual(["model"]);
    expect(baseFor("get_matrix")).toEqual([]);
    expect(BASE_TOOL_NAMES.length).toBeGreaterThan(10);
  });
});
