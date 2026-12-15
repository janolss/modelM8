import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it } from "vitest";
import { checkBackend } from "./doctor-backend.js";
import { DIAGNOSTIC_CAPABILITY_URI, removalGates } from "./mcp/diagnostic-capability.js";
import { getPackageMetadata } from "./package-metadata.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const apiKey = "synthetic-api-key";
const httpToken = "synthetic-mcp-token";

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    throw new Error("Expected an IPv4 loopback server");
  }
  return address.port;
}

it("reports the same local-only capability on STDIO and HTTP and rejects backend redirects", async () => {
  const requests: Array<{ method?: string; url?: string; key?: string | string[] }> = [];
  let destinationCalls = 0;
  let location = "";
  const destination = http.createServer((_req, res) => {
    destinationCalls++;
    res.end();
  });
  const backend = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers["x-api-key"] });
    res.writeHead(307, { Location: location }).end();
  });
  let stdio: Client | undefined;
  let httpClient: Client | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let childClosed: Promise<void> | undefined;
  try {
    const backendPort = await listen(backend);
    const destinationPort = await listen(destination);
    const backendUrl = `http://127.0.0.1:${backendPort}/backend`;
    const env = {
      PATH: process.env.PATH ?? "",
      MODELM8_ENV: "production",
      TWO_C8_BASE_URL: backendUrl,
      TWO_C8_API_KEY: apiKey,
      TWO_C8_ALLOW_WRITES: "false",
      TWO_C8_ALLOW_DELETES: "false",
    };
    const entry = path.join(root, "dist", "index.js");
    stdio = new Client({ name: "diagnostics-test", version: "1" });
    await stdio.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        cwd: root,
        env,
        stderr: "pipe",
      }),
      { timeout: 5000 },
    );

    const reservation = net.createServer();
    const port = await listen(reservation);
    await new Promise<void>((resolve, reject) =>
      reservation.close((error) => (error ? reject(error) : resolve())),
    );
    child = spawn(process.execPath, [entry, "--http"], {
      cwd: root,
      env: { ...env, PORT: String(port), HOST: "127.0.0.1", MCP_HTTP_AUTH_TOKEN: httpToken },
      stdio: ["ignore", "ignore", "pipe"],
    });
    childClosed = new Promise<void>((resolve, reject) => {
      child?.once("error", reject);
      child?.once("close", () => resolve());
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const deadline = Date.now() + 5000;
    while (!stderr.includes("modelM8 (HTTP) listening")) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw new Error("Synthetic HTTP server failed to start");
      }
      await sleep(20);
    }

    const mcpUrl = new URL(`http://127.0.0.1:${port}/mcp`);
    const unauthorized = await fetch(mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(5000),
    });
    expect(unauthorized.status).toBe(401);
    httpClient = new Client({ name: "diagnostics-test", version: "1" });
    await httpClient.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${httpToken}` } },
      }),
      { timeout: 5000 },
    );

    let firstCapability: unknown;
    for (const client of [stdio, httpClient]) {
      const version = client.getServerVersion();
      expect(version).toEqual({ name: "modelM8", version: getPackageMetadata().version });
      expect(await client.listResources(undefined, { timeout: 5000 })).toMatchObject({
        resources: expect.arrayContaining([
          expect.objectContaining({ uri: DIAGNOSTIC_CAPABILITY_URI, mimeType: "application/json" }),
        ]),
      });
      const result = await client.readResource(
        { uri: DIAGNOSTIC_CAPABILITY_URI },
        { timeout: 5000 },
      );
      expect(result.contents).toHaveLength(1);
      const content = result.contents[0];
      expect(content.mimeType).toBe("application/json");
      expect(typeof content.text).toBe("string");
      expect(content._meta?.["modelm8/removalGates"]).toEqual(removalGates);
      const capability = JSON.parse(content.text as string);
      expect(capability).toEqual({
        schemaVersion: 1,
        server: version,
        diagnostics: {
          offlineDoctor: { interface: "cli", default: true },
          backendCheck: { interface: "cli", optIn: true, method: "GET" },
          mcpBackendCheck: false,
        },
        backendRedirects: {
          scope: ["2c8-api-client", "cli-backend-check"],
          fetchMode: "manual",
          response: "reject-3xx",
        },
      });
      expect(JSON.stringify(result)).not.toContain(apiKey);
      expect(JSON.stringify(result)).not.toContain(httpToken);
      expect(JSON.stringify(result)).not.toContain(backendUrl);
      expect(requests).toHaveLength(0);
      if (firstCapability) expect(capability).toEqual(firstCapability);
      firstCapability = capability;
    }

    for (const client of [stdio, httpClient]) {
      for (const redirect of [
        `${backendUrl}/target`,
        `http://127.0.0.1:${destinationPort}/target`,
      ]) {
        location = redirect;
        const response = await client.callTool(
          { name: "list_repositories", arguments: {} },
          undefined,
          { timeout: 5000 },
        );
        expect(response.isError).toBe(true);
        expect(JSON.stringify(response)).toContain("not followed");
        expect(JSON.stringify(response)).not.toContain(apiKey);
      }
    }
    location = `http://127.0.0.1:${destinationPort}/target`;
    expect(await checkBackend(backendUrl, apiKey)).toContain("not followed");
    expect(requests).toHaveLength(5);
    expect(requests.every((request) => request.method === "GET" && request.key === apiKey)).toBe(
      true,
    );
    expect(destinationCalls).toBe(0);
  } finally {
    await stdio?.close();
    await httpClient?.close();
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await childClosed;
    backend.closeAllConnections();
    destination.closeAllConnections();
    if (backend.listening) await new Promise<void>((resolve) => backend.close(() => resolve()));
    if (destination.listening)
      await new Promise<void>((resolve) => destination.close(() => resolve()));
  }
}, 30000);
