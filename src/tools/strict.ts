import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";

/** What tool modules need from the server: registering tools, nothing else. */
export type ToolRegistrar = Pick<McpServer, "registerTool">;

const strict = new WeakSet<ToolRegistrar>();

/**
 * A registrar whose tools refuse arguments they do not know. A plain argument shape drops them
 * without a word, and the caller then believes they were used. Wrapping twice is harmless.
 */
export function strictTools(server: ToolRegistrar): ToolRegistrar {
  if (strict.has(server)) return server;
  const registerTool = ((name: string, config: { inputSchema?: z.ZodRawShape }, handler: never) =>
    server.registerTool(
      name,
      { ...config, inputSchema: z.strictObject(config.inputSchema ?? {}) },
      handler,
    )) as ToolRegistrar["registerTool"];
  const wrapped: ToolRegistrar = { registerTool };
  strict.add(wrapped);
  return wrapped;
}
