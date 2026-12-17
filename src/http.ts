import { createHash, timingSafeEqual } from "node:crypto";
import {
  hostHeaderValidation,
  localhostHostValidation,
} from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AppConfig } from "./config.js";
import { isNonLoopbackBindHost } from "./domain/document-fetch-guard.js";
import { createWriteScopeFromConfig } from "./domain/write-scope.js";
import { loadMethodologyPack } from "./methodology/loader.js";
import { createServer } from "./server.js";
import { ProposalStore } from "./tools/propose-tools.js";

const LOCALHOST_HOSTS = ["127.0.0.1", "localhost", "::1"];

function jsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/** Compares digests, so neither the token nor its length shows in the response time. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function assertHttpAuth(req: Request, config: AppConfig, res: Response): boolean {
  const token = config.httpAuthToken;
  if (!token) {
    return true;
  }
  const header = req.header("authorization") ?? "";
  if (!sameSecret(header, `Bearer ${token}`)) {
    jsonRpcError(res, 401, -32001, "Unauthorized");
    return false;
  }
  return true;
}

/**
 * Express app for /mcp. Built here rather than with the SDK's createMcpExpressApp so that the
 * allowed Host names and the body limit can be configured. /health is registered before the Host
 * check, so a container health check on 127.0.0.1 keeps working with MCP_HTTP_ALLOWED_HOSTS.
 */
function createApp(config: AppConfig): express.Express {
  const app = express();

  // Minimal public health — do not expose write-scope or policy flags.
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const allowedHosts = config.httpAllowedHosts ?? [];
  if (allowedHosts.length) {
    app.use(hostHeaderValidation(allowedHosts));
  } else if (LOCALHOST_HOSTS.includes(config.host)) {
    app.use(localhostHostValidation());
  }
  app.use(express.json({ limit: config.httpMaxBodyBytes ?? 2_000_000 }));
  return app;
}

/** Body parser errors as JSON-RPC errors instead of Express's HTML page. */
function bodyErrors(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  const type = (error as { type?: string } | null)?.type;
  if (type === "entity.too.large") {
    jsonRpcError(res, 413, -32600, "Request body too large (MCP_HTTP_MAX_BODY_BYTES).");
    return;
  }
  if (type === "entity.parse.failed") {
    jsonRpcError(res, 400, -32700, "Parse error: the request body is not valid JSON.");
    return;
  }
  next(error);
}

export async function startHttpServer(config: AppConfig) {
  const app = createApp(config);
  // One WriteScope for the process — createServer() is called per HTTP request.
  const proposals = new ProposalStore();
  const writeScope = createWriteScopeFromConfig(config);
  // Read the knowledge files once: createServer() runs for every POST /mcp.
  const pack = loadMethodologyPack(config.knowledgeDir);

  if (isNonLoopbackBindHost(config.host) && !config.httpAuthToken) {
    console.error(
      "SECURITY WARNING: HOST binds beyond loopback and MCP_HTTP_AUTH_TOKEN is unset. " +
        "POST /mcp has no authentication — set MCP_HTTP_AUTH_TOKEN or put a reverse proxy/auth in front " +
        "before exposing this port on untrusted networks.",
    );
  } else if (isNonLoopbackBindHost(config.host) && config.httpAuthToken) {
    console.error(
      "modelM8 HTTP: non-loopback HOST with MCP_HTTP_AUTH_TOKEN enabled (Bearer required on /mcp).",
    );
  }
  if (isNonLoopbackBindHost(config.host) && !(config.httpAllowedHosts ?? []).length) {
    console.error(
      "SECURITY WARNING: HOST binds beyond loopback and MCP_HTTP_ALLOWED_HOSTS is unset. " +
        "Any Host header is accepted, so a web page can reach /mcp through DNS rebinding. " +
        "Set MCP_HTTP_ALLOWED_HOSTS to the names clients use.",
    );
  }

  app.post("/mcp", async (req, res) => {
    if (!assertHttpAuth(req, config, res)) {
      return;
    }
    const server = createServer(config, { writeScope, proposals, pack });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    // Registered before handling, so a client that disconnects mid-request still closes both.
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("Error handling MCP request:", error);
      if (!res.headersSent) {
        jsonRpcError(res, 500, -32603, "Internal server error");
      }
    }
  });

  app.get("/mcp", (_req, res) => {
    jsonRpcError(res, 405, -32000, "Method not allowed.");
  });

  app.delete("/mcp", (_req, res) => {
    jsonRpcError(res, 405, -32000, "Method not allowed.");
  });

  app.use(bodyErrors);

  return new Promise<import("node:http").Server>((resolve, reject) => {
    const httpServer = app.listen(config.port, config.host, (error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      console.error(
        `modelM8 (HTTP) listening on http://${config.host}:${config.port}/mcp (writes=${config.allowWrites}, deletes=${config.allowDeletes}, requireLock=${config.requireLockBeforeWrite}, unlockMode=${config.unlockMode}, httpAuth=${config.httpAuthToken ? "bearer" : "off"}, allowedHosts=${(config.httpAllowedHosts ?? []).length ? (config.httpAllowedHosts ?? []).join(",") : LOCALHOST_HOSTS.includes(config.host) ? "localhost" : "any"}, stateScope=process)`,
      );
      // Write lock, proposals and request cap live in this process and are shared by every client.
      console.error(
        "modelM8 (HTTP): one process serves one operator. Every client shares its write lock and proposals; run one process per operator and do not load-balance across processes.",
      );
      resolve(httpServer);
    });
    httpServer.on("error", reject);
  });
}
