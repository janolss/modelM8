import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BACKEND_REDIRECT_MODE } from "../api/redirect-policy.js";

export const DIAGNOSTIC_CAPABILITY_URI = "modelm8://diagnostics/capabilities";

export function registerDiagnosticCapability(server: McpServer, version: string): void {
  server.registerResource(
    "diagnostic-capabilities",
    DIAGNOSTIC_CAPABILITY_URI,
    {
      description: "Read-only modelM8 diagnostic and 2c8 API redirect policy declarations",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            schemaVersion: 1,
            server: { name: "modelM8", version },
            diagnostics: {
              offlineDoctor: { interface: "cli", default: true },
              backendCheck: { interface: "cli", optIn: true, method: "GET" },
              mcpBackendCheck: false,
            },
            backendRedirects: {
              scope: ["2c8-api-client", "cli-backend-check"],
              fetchMode: BACKEND_REDIRECT_MODE,
              response: "reject-3xx",
            },
          }),
        },
      ],
    }),
  );
}
