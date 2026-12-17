import http from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TwoC8Client } from "./api/twoc8-client.js";
import { type AppConfig, loadConfig } from "./config.js";
import { startHttpServer } from "./http.js";

const servers: http.Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function start(overrides: Partial<AppConfig>) {
  vi.stubEnv("TWO_C8_BASE_URL", "https://invalid.example");
  vi.stubEnv("TWO_C8_API_KEY", "test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = await startHttpServer({
    ...loadConfig([]),
    host: "127.0.0.1",
    port: 0,
    ...overrides,
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

function send(
  port: number,
  options: {
    method?: string;
    path?: string;
    host?: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "POST",
        path: options.path ?? "/mcp",
        headers: {
          Host: options.host ?? `127.0.0.1:${port}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...options.headers,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

const listTools = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

describe("HTTP transport hardening", () => {
  it("accepts only the configured Host names on /mcp but keeps /health open", async () => {
    const port = await start({ host: "127.0.0.1", httpAllowedHosts: ["mcp.example"] });
    const refused = await send(port, { host: "evil.example", body: listTools });
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body).error.message).toMatch(/Invalid Host/);
    const allowed = await send(port, { host: "mcp.example", body: listTools });
    expect(allowed.status).toBe(200);
    const health = await send(port, { method: "GET", path: "/health" });
    expect(health).toEqual({ status: 200, body: '{"ok":true}' });
  });

  it("says at startup that state is shared by every client of the process", async () => {
    await start({});
    const log = vi
      .mocked(console.error)
      .mock.calls.map((call) => String(call[0]))
      .join("\n");
    expect(log).toContain("stateScope=process");
    expect(log).toContain("one process per operator");
  });

  it("keeps the localhost Host check without a list on a loopback HOST", async () => {
    const port = await start({ host: "127.0.0.1", httpAllowedHosts: [] });
    expect((await send(port, { host: "rebound.example", body: listTools })).status).toBe(403);
    expect((await send(port, { body: listTools })).status).toBe(200);
  });

  it("checks the bearer token", async () => {
    const port = await start({ httpAuthToken: "s3cret" });
    for (const authorization of ["", "Bearer s3cre", "Bearer s3cret2", "bearer s3cret"]) {
      const res = await send(port, { headers: { Authorization: authorization }, body: listTools });
      expect(res.status, authorization).toBe(401);
    }
    const ok = await send(port, { headers: { Authorization: "Bearer s3cret" }, body: listTools });
    expect(ok.status).toBe(200);
  });

  it("answers a body that is too large or not JSON with a JSON-RPC error", async () => {
    const port = await start({ httpMaxBodyBytes: 1_000 });
    const large = await send(port, {
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { pad: "x".repeat(2_000) },
      }),
    });
    expect(large.status).toBe(413);
    expect(JSON.parse(large.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32600 } });
    const broken = await send(port, { body: "{not json" });
    expect(broken.status).toBe(400);
    expect(JSON.parse(broken.body)).toMatchObject({ error: { code: -32700 } });
  });

  it("closes the MCP transport when the client disconnects mid-request", async () => {
    const port = await start({});
    vi.spyOn(TwoC8Client.prototype, "request").mockImplementation(() => new Promise(() => {}));
    const closed = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
    const req = http.request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
    });
    req.on("error", () => {});
    req.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_repositories", arguments: {} },
      }),
    );
    await vi.waitFor(() => expect(TwoC8Client.prototype.request).toHaveBeenCalled());
    req.destroy();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });
});
