import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "../../methodology/loader.js";
import { ProcessWriter } from "./process-writer.js";

const patches: unknown[] = [];
const client = {
  request: async (req: {
    method?: string;
    pathParams?: Record<string, string>;
    body?: unknown;
  }) => {
    if (req.method === "PATCH") {
      patches.push(req.body);
      return {};
    }
    // A symbol that is called "ATS" in Swedish and English.
    return { titles: { sv: { title: "ATS" }, en: { title: "ATS" } } };
  },
};
const writer = new ProcessWriter(client as never, loadMethodologyPack());
const repo = "11111111-1111-4111-8111-111111111111";
const symbol = "22222222-2222-4222-8222-222222222222";

describe("update_titles currentTitle guard", () => {
  it("refuses a symbol write without currentTitle", async () => {
    patches.length = 0;
    await expect(
      writer.updateTitles({
        repositoryId: repo,
        languageId: "en",
        items: [{ symbolId: symbol, title: "HR system" }],
      }),
    ).rejects.toThrow(/currentTitle is required/);
    expect(patches).toHaveLength(0);
  });
  it("refuses a title for another symbol and names the actual title", async () => {
    patches.length = 0;
    await expect(
      writer.updateTitles({
        repositoryId: repo,
        languageId: "en",
        items: [{ symbolId: symbol, currentTitle: "Managing Director", title: "ATS" }],
      }),
    ).rejects.toThrow(/is titled "ATS", not "Managing Director"/);
    expect(patches).toHaveLength(0);
  });
  it("writes when currentTitle matches the symbol", async () => {
    patches.length = 0;
    const result = await writer.updateTitles({
      repositoryId: repo,
      languageId: "en",
      items: [{ symbolId: symbol, currentTitle: "ats", title: "Applicant tracking system" }],
    });
    expect(result.data.okCount).toBe(1);
    expect(patches).toHaveLength(1);
  });
});
