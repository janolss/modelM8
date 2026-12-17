import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TwoC8Client } from "../api/twoc8-client.js";
import { loadConfig } from "../config.js";
import { createServer } from "../server.js";

const REPO = "11111111-1111-4111-8111-111111111111";
const MODEL = "22222222-2222-4222-8222-222222222222";
const SYMBOL = "33333333-3333-4333-8333-333333333333";
const INVALID_INPUT = /Input validation error|Invalid arguments|Unrecognized key/i;

async function connect() {
  vi.stubEnv("TWO_C8_BASE_URL", "https://invalid.example");
  vi.stubEnv("TWO_C8_API_KEY", "test");
  vi.stubEnv("TWO_C8_ALLOW_WRITES", "true");
  vi.stubEnv("TWO_C8_ALLOW_DELETES", "true");
  const request = vi
    .spyOn(TwoC8Client.prototype, "request")
    .mockResolvedValue({ data: [], total: 0 });
  const server = createServer(loadConfig([]));
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      text: (result.content as Array<{ text: string }>)[0]?.text ?? "",
    };
  };
  return { client, call, request };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("strict tools", () => {
  it("declares every tool closed to unknown arguments", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(100);
    const open = tools.filter((tool) => tool.inputSchema.additionalProperties !== false);
    expect(open.map((tool) => tool.name)).toEqual([]);
  });

  it("refuses an unknown argument to a read tool before calling 2c8", async () => {
    const { call, request } = await connect();
    const result = await call("list_repositories", { maxResults: "5", repositoryName: "x" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(INVALID_INPUT);
    expect(request).not.toHaveBeenCalled();
  });

  it("passes projection on to the repository list", async () => {
    const { call, request } = await connect();
    expect(
      (await call("list_repositories", { maxResults: "50", projection: "SIMPLE" })).isError,
    ).toBe(false);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ query: { maxResults: "50", projection: "SIMPLE" } }),
    );
  });

  // The calls JAIne 0.7 makes with arguments it builds itself (agent-rs/src: chat.rs,
  // grounded.rs, simple_web.rs, ims_run/provision.rs, ims_run/languages.rs, ims_run/agent.rs).
  it.each([
    ["list_repositories", { maxResults: "200", projection: "SIMPLE" }],
    ["find_models", { repositoryId: REPO, maxResults: "500" }],
    ["find_models", { repositoryId: REPO, query: "Kund", maxResults: "500" }],
    [
      "list_canvas_vertices",
      { repositoryId: REPO, modelId: MODEL, fields: "uuid,symbol", maxResults: "500" },
    ],
    ["list_languages", { repositoryId: REPO }],
    ["list_languages", { repositoryId: REPO, startAt: 0, maxResults: 100 }],
    ["resolve_symbols", { repositoryId: REPO, symbolIds: [SYMBOL] }],
    ["find_symbol_usage", { repositoryId: REPO, symbolId: SYMBOL }],
    ["find_symbol_usage", { repositoryId: REPO, symbolId: SYMBOL, maxModels: 300 }],
    ["resolve_documents", { repositoryId: REPO, documentKeys: ["d1"] }],
    ["get_write_scope", {}],
    [
      "search_symbols",
      { repositoryId: REPO, query: "Kund", objectType: "role", maxResults: "500" },
    ],
    ["get_roles_and_responsibilities", { repositoryId: REPO, modelId: MODEL }],
    ["describe_process", { repositoryId: REPO, modelId: MODEL }],
    ["review_process_model", { repositoryId: REPO, modelId: MODEL }],
    ["review_process_model", { repositoryId: REPO, modelId: MODEL, unchangedTitles: ["Cinode"] }],
    ["list_description_types", { repositoryId: REPO }],
    [
      "create_repository",
      {
        name: "Sandbox",
        languages: [
          { name: "Svenska", locale: "sv", default: true },
          { name: "English", locale: "en" },
        ],
      },
    ],
  ] as const)("accepts the arguments JAIne sends to %s", async (name, args) => {
    const { call } = await connect();
    const result = await call(name, args as Record<string, unknown>);
    expect(result.text).not.toMatch(INVALID_INPUT);
  });
});
