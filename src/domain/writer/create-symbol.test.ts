import { describe, expect, it, vi } from "vitest";
import { loadMethodologyPack } from "../../methodology/loader.js";
import { ProcessWriter } from "./process-writer.js";

const role = {
  uuid: "existing",
  objectType: "ROLE",
  titles: { en: { title: "Case worker" }, sv: { title: "Handläggare" } },
};

describe("createSymbol in a repository with several languages", () => {
  it("reuses the symbol that has the title in the requested language", async () => {
    const request = vi.fn(async (options: { method?: string; path: string }) => {
      if (options.method === "POST") throw new Error("created a duplicate");
      if (options.path.endsWith("/symbols")) return { total: 1, data: [role] };
      return { total: 0, data: [] };
    });
    const writer = new ProcessWriter({ request } as never, loadMethodologyPack());
    const result = await writer.createSymbol({
      repositoryId: "repo",
      title: "Handläggare",
      languageId: "sv",
      objectType: "role",
    });
    expect(result.data).toEqual({ symbolId: "existing", created: false });
  });
});
