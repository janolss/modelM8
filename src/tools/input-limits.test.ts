import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { registerConsumeTools } from "./consume-tools.js";
import type { ToolContext } from "./context.js";
import { registerProposeTools } from "./propose-tools.js";
import { MAX_DOCUMENT_CHARS, MAX_TEXT_CHARS } from "./schemas.js";

const REPO = "11111111-1111-4111-8111-111111111111";

async function connect() {
  const getDocumentContent = vi.fn().mockResolvedValue({ documents: [] });
  const ctx = {
    pack: loadMethodologyPack(),
    config: { allowWrites: false },
    documents: { getDocumentContent },
  } as unknown as ToolContext;
  const server = new McpServer({ name: "test", version: "1" });
  registerConsumeTools(server, ctx);
  registerProposeTools(server, ctx);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: result.isError === true,
      text: (result.content as Array<{ text: string }>)[0].text,
    };
  };
  return { call, getDocumentContent };
}

describe("input limits", () => {
  it("accepts maxChars from 1 to the cap and refuses the rest", async () => {
    const { call, getDocumentContent } = await connect();
    for (const maxChars of [0, -5, 1.5, MAX_DOCUMENT_CHARS + 1]) {
      const result = await call("get_document_content", {
        repositoryId: REPO,
        documentId: "d",
        maxChars,
      });
      expect(result.isError, String(maxChars)).toBe(true);
    }
    expect(getDocumentContent).not.toHaveBeenCalled();
    const ok = await call("get_document_content", {
      repositoryId: REPO,
      documentId: "d",
      maxChars: MAX_DOCUMENT_CHARS,
    });
    expect(ok.isError).toBe(false);
    expect(getDocumentContent).toHaveBeenCalledTimes(1);
  });

  it("refuses document text longer than the cap", async () => {
    const { call } = await connect();
    const long = "a".repeat(MAX_TEXT_CHARS + 1);
    for (const [name, args] of [
      ["propose_model_from_text", { text: long }],
      ["propose_model_from_document", { text: long }],
      ["propose_model_from_document", { documentText: long }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toMatch(/2000000|too big|too_big/i);
    }
  });
});
