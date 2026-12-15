import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BACKEND_REDIRECT_MODE } from "../api/redirect-policy.js";

export const DIAGNOSTIC_CAPABILITY_URI = "modelm8://diagnostics/capabilities";

export const removalGates = {
  TWO_C8_ALLOW_WRITES: [
    "delete_canvas_edge",
    "delete_canvas_vertex",
    "delete_layer",
    "delete_breakdown",
  ],
  TWO_C8_ALLOW_DELETES: [
    "delete_model",
    "delete_symbol",
    "delete_mt_document",
    "delete_relation",
    "delete_matrix",
    "delete_model_context",
    "delete_document_type",
    "delete_document_root",
    "delete_description_type",
  ],
  "TWO_C8_ALLOW_DELETES+TWO_C8_ALLOW_REPOSITORY_DELETE": ["delete_repository"],
};
export function registerDiagnosticCapability(server: McpServer, version: string): void {
  server.registerResource(
    "diagnostic-capabilities",
    DIAGNOSTIC_CAPABILITY_URI,
    {
      description:
        "Read-only diagnostics and redirect policy. See content _meta modelm8/removalGates for removal flags.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          // JAIne 0.6 rejects additional fields inside the v1 JSON declaration.
          _meta: { "modelm8/removalGates": removalGates },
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
