import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";

/**
 * A server whose tools refuse arguments they do not know. A plain argument shape drops them
 * without a word, and the caller then believes they were written.
 */
export function strictTools(server: McpServer): McpServer {
  const registerTool = (name: string, config: { inputSchema?: z.ZodRawShape }, handler: unknown) =>
    server.registerTool(
      name,
      { ...config, inputSchema: z.strictObject(config.inputSchema ?? {}) },
      handler as never,
    );
  return { registerTool } as unknown as McpServer;
}
