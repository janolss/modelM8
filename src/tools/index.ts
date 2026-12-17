import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BASE_FOR_META, baseFor } from "../mcp/activities.js";
import { registerAnalysisTools } from "./analysis-tools.js";
import {
  registerConfigurationDeleteTools,
  registerConfigurationReadTools,
  registerConfigurationWriteTools,
} from "./configuration-tools.js";
import { registerConsumeTools } from "./consume-tools.js";
import type { ToolContext } from "./context.js";
import { registerDeleteTools } from "./delete-tools.js";
import { registerMethodologyTools } from "./methodology-tools.js";
import { registerProposeTools } from "./propose-tools.js";
import { registerQualityTools } from "./quality-tools.js";
import { registerScopeTools } from "./scope-tools.js";
import { strictTools, type ToolRegistrar } from "./strict.js";
import { registerWriteTools } from "./write-tools.js";

/** Adds to each tool, as it is registered, which activities it is a basic tool for. */
function markActivities(server: McpServer): ToolRegistrar {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  const marked = (name: string, config: Record<string, unknown>, handler: unknown) => {
    const activities = baseFor(name);
    const meta = { ...(config._meta as object | undefined), [BASE_FOR_META]: activities };
    return register(name, activities.length > 0 ? { ...config, _meta: meta } : config, handler);
  };
  return { registerTool: marked as ToolRegistrar["registerTool"] };
}

export function registerAllTools(mcpServer: McpServer, ctx: ToolContext): void {
  // Every tool refuses arguments it does not know, reads as well as writes.
  const server = strictTools(markActivities(mcpServer));
  registerMethodologyTools(server, ctx);
  registerConsumeTools(server, ctx);
  registerAnalysisTools(server, ctx);
  registerQualityTools(server, ctx);
  registerProposeTools(server, ctx);
  registerConfigurationReadTools(server, ctx);

  if (ctx.config.allowWrites || ctx.config.allowDeletes) {
    registerScopeTools(server, ctx);
  }
  if (ctx.config.allowWrites) {
    registerWriteTools(server, ctx);
    registerConfigurationWriteTools(server, ctx);
  }
  if (ctx.config.allowDeletes) {
    registerDeleteTools(server, ctx);
    registerConfigurationDeleteTools(server, ctx);
  }
}
