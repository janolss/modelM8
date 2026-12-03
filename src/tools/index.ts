import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
import { registerWriteTools } from "./write-tools.js";

export function registerAllTools(server: McpServer, ctx: ToolContext): void {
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
