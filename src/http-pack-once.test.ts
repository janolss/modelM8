import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.js";
import { startHttpServer } from "./http.js";
import { loadMethodologyPack } from "./methodology/loader.js";

vi.mock("./methodology/loader.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./methodology/loader.js")>();
  return { ...original, loadMethodologyPack: vi.fn(original.loadMethodologyPack) };
});

it("reads the knowledge pack once for many HTTP requests", async () => {
  vi.stubEnv("TWO_C8_BASE_URL", "https://invalid.example");
  vi.stubEnv("TWO_C8_API_KEY", "test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = await startHttpServer({ ...loadConfig([]), host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "test", version: "1" });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing address");
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)),
    );
    for (let i = 0; i < 3; i++) {
      await client.listTools();
      await client.callTool({ name: "get_methodology", arguments: { topic: "naming" } });
    }
    expect(loadMethodologyPack).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
  }
});
