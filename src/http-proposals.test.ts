import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, vi } from "vitest";
import { TwoC8Client } from "./api/twoc8-client.js";
import { loadConfig } from "./config.js";
import { ProcessWriter } from "./domain/process-writer.js";
import type { ModelProposal } from "./domain/proposals.js";
import { startHttpServer } from "./http.js";
import { ProposalStore } from "./tools/propose-tools.js";

it("expires proposals and evicts the oldest after 20", () => {
  const store = new ProposalStore();
  const proposal = {} as ModelProposal;
  const first = store.keep(proposal);
  for (let i = 0; i < 19; i++) store.keep(proposal);
  expect(store.get(first.proposalId)).toBe(proposal);
  const last = store.keep(proposal);
  expect(store.get(first.proposalId)).toBeUndefined();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1800000);
  try {
    expect(store.get(last.proposalId)).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});
it.each([false, true])(
  "shares proposals across HTTP POSTs, unknown name override %s",
  async (override) => {
    vi.stubEnv("TWO_C8_BASE_URL", "https://invalid.example");
    vi.stubEnv("TWO_C8_API_KEY", "test");
    vi.stubEnv("TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME", String(override));
    const repo = crypto.randomUUID();
    // 2c8 is offline until repositoryName is set; then only the repository lookup answers.
    let repositoryName: string | undefined;
    vi.spyOn(TwoC8Client.prototype, "request").mockImplementation(async (options) => {
      if (repositoryName && options.path === "/api/v1/repositories/{repositoryId}") {
        return { name: repositoryName };
      }
      throw new Error("offline");
    });
    const apply = vi.spyOn(ProcessWriter.prototype, "applyProposal").mockResolvedValue({} as never);
    const server = await startHttpServer({
      ...loadConfig([]),
      allowWrites: true,
      requireLockBeforeWrite: true,
      denyRepositoryNames: ["protected"],
      host: "127.0.0.1",
      port: 0,
      httpAuthToken: undefined,
    });
    const c = new Client({ name: "test", version: "1" });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Missing address");
      await c.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${addr.port}/mcp`)),
      );
      const call = (name: string, args: Record<string, unknown>) =>
        c.callTool({ name, arguments: args });
      const lock = await call("lock_write_repository", { repositoryId: repo });
      expect(Boolean(lock.isError)).toBe(!override);
      if (!override) {
        expect(JSON.stringify(lock.content)).toContain("name_unknown");
        // A name from the caller does not replace the name 2c8 could not give.
        const named = await call("lock_write_repository", {
          repositoryId: repo,
          repositoryName: "test",
        });
        expect(named.isError).toBe(true);
        expect(JSON.stringify(named.content)).toContain("name_unknown");
        repositoryName = "test";
        expect((await call("lock_write_repository", { repositoryId: repo })).isError).toBeFalsy();
      }
      const result = await call("propose_model_from_text", {
        text: "Process: Sale\nInput: Order\nActivity: Deliver goods\nOutput: Delivery",
      });
      const { proposalId } = JSON.parse((result.content as [{ text: string }])[0].text);
      const response = await call("apply_model_proposal", {
        repositoryId: repo,
        languageId: crypto.randomUUID(),
        proposalId,
      });
      expect(response.isError).toBeFalsy();
      expect(apply).toHaveBeenCalledOnce();
    } finally {
      await c.close();
      server.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  },
);

it("declares the actual removal tools under every gate combination", async () => {
  const { createServer } = await import("./server.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { removalGates } = await import("./mcp/diagnostic-capability.js");
  vi.stubEnv("TWO_C8_BASE_URL", "https://invalid.example");
  vi.stubEnv("TWO_C8_API_KEY", "test");
  const config = loadConfig([]);
  vi.unstubAllEnvs();
  for (const allowWrites of [true, false])
    for (const allowDeletes of [true, false])
      for (const allowRepositoryDelete of [true, false]) {
        const server = createServer({
          ...config,
          allowWrites,
          allowDeletes,
          allowRepositoryDelete,
        });
        const [a, b] = InMemoryTransport.createLinkedPair();
        const c = new Client({ name: "test", version: "1" });
        await server.connect(a);
        await c.connect(b);
        const { tools } = await c.listTools();
        expect(
          tools
            .map((t) => t.name)
            .filter((n) => n.startsWith("delete_"))
            .sort(),
        ).toEqual(
          [
            ...(allowWrites ? removalGates.TWO_C8_ALLOW_WRITES : []),
            ...(allowDeletes ? removalGates.TWO_C8_ALLOW_DELETES : []),
            ...(allowDeletes && allowRepositoryDelete ? ["delete_repository"] : []),
          ].sort(),
        );
        await c.close();
      }
});
