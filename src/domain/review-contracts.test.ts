import { expect, it, vi } from "vitest";
import { SERVER_INSTRUCTIONS } from "../mcp/instructions.js";
import { registerMethodologyPrompts } from "../mcp/prompts.js";
import { loadMethodologyPack } from "../methodology/loader.js";
import { ProcessReader } from "./process-reader.js";
import { ProcessWriter } from "./process-writer.js";
import { QualityService } from "./quality.js";

const ids = { repositoryId: "repo", modelId: "model" };
function reader(modelType: string) {
  return new ProcessReader({
    request: async ({ path }: { path: string }) => {
      if (path.endsWith("/canvas"))
        return {
          vertices: [
            {
              uuid: "v",
              objectType: "process",
              labels: { sv: { title: "Test" } },
              x: 50,
              y: 50,
              width: 75,
              height: 50,
            },
          ],
          edges: [],
        };
      if (path.endsWith("/{modelId}"))
        return { uuid: "model", modelType, titles: { sv: { title: "Test" } } };
      return { data: [] };
    },
  } as never);
}
it("warns before describing other kinds and distinguishes unchecked scope", async () => {
  const r = reader("APPLICATION_MODEL");
  for (const result of [
    await r.describeProcess(ids),
    await r.describeProcessMap({ ...ids, detailModelIds: [] }),
  ]) {
    expect(Object.keys(result)[0]).toBe("warning");
    expect(result.warning).toContain("describe_model");
  }
  expect(await r.describeProcessMap(ids)).toMatchObject({ scopeChecked: false, scopeOk: null });
});
it("requires details for flow and asks for the kind on threeBand", async () => {
  const r = reader("PROCESS_MODEL");
  const flow = await r.reviewProcessModel({ ...ids, overviewKind: "flow" });
  expect(flow.ok).toBe(false);
  expect(flow.findings).toContainEqual(expect.objectContaining({ id: "flow-details-missing" }));
  expect((await r.reviewProcessModel({ ...ids, layoutMode: "threeBand" })).findings).toContainEqual(
    expect.objectContaining({ id: "overview-kind-missing", severity: "warning" }),
  );
  const checked = await r.describeProcessMap({ ...ids, detailModelIds: ["child"] });
  expect(checked).toMatchObject({
    scopeChecked: true,
    scopeChecks: expect.arrayContaining([expect.objectContaining({ detailModelId: "child" })]),
  });
  const grouped = await r.reviewProcessModel({ ...ids, overviewKind: "grouping" });
  expect(grouped.findings).not.toContainEqual(
    expect.objectContaining({ id: "flow-details-missing" }),
  );
});
it("distinguishes flow and grouping in policy and prompt", () => {
  const registerPrompt = vi.fn();
  registerMethodologyPrompts({ registerPrompt } as never);
  const [, meta, prompt] =
    registerPrompt.mock.calls.find(([name]) => name === "create_process_map_overview") ?? [];
  for (const text of [SERVER_INSTRUCTIONS, meta.description, prompt({}).messages[0].content.text]) {
    expect(text).toContain("grouping");
    expect(text).toContain("detailModelIds");
    expect(text).not.toMatch(/overviews.{0,30}must include detailModelIds/i);
  }
});
it("binds by ID across renames and suggests near titles only on misses", async () => {
  const q = new QualityService({} as never, {} as never, {} as never);
  vi.spyOn(q, "listAllModels").mockResolvedValue([
    { uuid: "1", title: "Sale" },
    { uuid: "2", title: "Order" },
  ]);
  const { data } = await q.verifyProcessCoverage({
    repositoryId: "r",
    expected: [{ modelId: "1", title: "Order" }, { title: "Orders" }],
  });
  expect(data.reachabilityChecked).toBe(false);
  expect(data.rows[0].matches.map((m) => m.modelId)).toEqual(["1"]);
  expect(data.rows[1].nearest?.[0].title).toBe("Order");
  vi.spyOn(q, "getNavigationTree").mockResolvedValue({
    data: { roots: [{ modelId: "1", children: [] }] },
  } as never);
  const checked = await q.verifyProcessCoverage({
    repositoryId: "r",
    rootModelId: "1",
    expected: [{ modelId: "1" }, { modelId: "2" }],
  });
  expect(checked.data.reachabilityChecked).toBe(true);
  expect(checked.data.rows.map((row) => row.reachableFromRoot)).toEqual([true, false]);
});
it("returns only failing coverage rows on request and still counts every row", async () => {
  const q = new QualityService({} as never, {} as never, {} as never);
  vi.spyOn(q, "listAllModels").mockResolvedValue([
    { uuid: "1", title: "Sale" },
    { uuid: "2", title: "Order" },
  ]);
  const { data } = await q.verifyProcessCoverage({
    repositoryId: "r",
    failingOnly: true,
    expected: [{ title: "Sale" }, { title: "Order" }, { title: "Billing" }],
  });
  expect(data.rows.map((row) => row.expected.title)).toEqual(["Billing"]);
  expect(data).toMatchObject({ passCount: 2, total: 3, allPass: false, failingOnly: true });
  expect(data.matchedModelIds).toEqual(["1", "2"]);
});
it("compares confirmed copies against the default language for symbols, models and edges", async () => {
  const titles = { sv: { title: "Test" }, en: { title: "Test", translated: true } };
  const client = {
    request: async ({ path }: { path: string }) =>
      path.endsWith("languages")
        ? { data: [{ uuid: "sv", defaultLanguage: true }] }
        : path.endsWith("canvas")
          ? { edges: [{ uuid: "e", labels: titles }] }
          : { data: [{ uuid: "1", titles }], total: 1 },
  };
  const q = new QualityService(
    client as never,
    {} as never,
    { defaultLanguageId: async () => "sv" } as never,
  );
  const args = { repositoryId: "r", languageId: "en" };
  expect((await q.listUntranslatedSymbols(args)).data.symbols).toHaveLength(1);
  const w = new ProcessWriter(client as never, loadMethodologyPack());
  expect((await w.confirmTranslations(args)).data.identicalTitles).toBe(3);
});

it("decides the process count before proposing and checks the result against the source", () => {
  const registerPrompt = vi.fn();
  registerMethodologyPrompts({ registerPrompt } as never);
  const prompt = registerPrompt.mock.calls.find(
    ([name]) => name === "document_to_process_model",
  )?.[2];
  expect(prompt({ documentText: "x" }).messages[0].content.text).toMatch(
    /document-to-model.*process-or-activity.*propose_model_from_document.*review_process_model.*against the source/s,
  );
});
