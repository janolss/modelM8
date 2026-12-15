import { expect, it, vi } from "vitest";
import { ProcessReader } from "../domain/process-reader.js";
import { ProcessWriter } from "../domain/process-writer.js";
import { proposeModelFromText } from "../domain/proposals.js";
import { loadMethodologyPack } from "../methodology/loader.js";
import { runTool } from "../util/tool-result.js";
import { registerWriteTools } from "./write-tools.js";

it("returns the created ID if cleanup fails after a partial apply", async () => {
  const pack = loadMethodologyPack();
  const w = new ProcessWriter({} as never, pack);
  vi.spyOn(w, "createProcessModel").mockResolvedValue({ data: { uuid: "new-model" } } as never);
  vi.spyOn(
    w as unknown as { applyProposalOntoModel: () => Promise<never> },
    "applyProposalOntoModel",
  ).mockRejectedValue(new Error("populate failed"));
  vi.spyOn(w, "deleteModel").mockRejectedValue(new Error("cleanup failed"));
  const proposal = proposeModelFromText(
    pack,
    "Process: Sale\nInput: Order\nActivity: Deliver goods\nOutput: Delivery",
    "process",
  );
  const result = await runTool(() =>
    w.applyProposal({ repositoryId: "r", languageId: "sv", proposal }),
  );
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { createdModelId: "new-model" },
  });
  expect(JSON.stringify(result.content)).toContain("Failed to roll back");
});
it("reports actual repository languages on setup failure before auto-lock", async () => {
  const registerTool = vi.fn();
  const auto = vi.fn();
  registerWriteTools(
    { registerTool } as never,
    {
      writer: { createRepository: async () => ({ data: { uuid: "created" } }) },
      client: { request: async () => ({ data: [{ name: "English", uuid: "en" }] }) },
      writeScope: {
        assertCanCreateRepository: vi.fn(),
        isDeniedName: () => false,
        whileCreating: (_id: string, action: () => unknown) => action(),
        tryAutoLockOnCreate: auto,
      },
    } as never,
  );
  const handler = registerTool.mock.calls.find(([name]) => name === "create_repository")?.[2];
  const result = await handler({ name: "Test", languages: [{ name: "Svenska", locale: "sv_SE" }] });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      repositoryId: "created",
      languages: [{ uuid: "en" }],
      stage: "repositorySetup",
      defaultContent: { applied: false },
    },
  });
  expect(auto).not.toHaveBeenCalled();
});
it("identifies the usage result limit", async () => {
  const r = new ProcessReader({
    request: async ({ path }: { path: string }) =>
      path.endsWith("canvas")
        ? { vertices: [{ uuid: "v", symbol: "s", objectType: "role" }], edges: [] }
        : { data: [{ uuid: "1" }, { uuid: "2" }], total: 2 },
  } as never);
  expect(await r.findSymbolUsage({ repositoryId: "r", symbolId: "s", maxUsages: 1 })).toMatchObject(
    { stoppedBy: "maxUsages", truncated: true },
  );
});
