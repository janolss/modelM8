import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

it("serves MCP over stdio with bundled knowledge from another working directory", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-stdio-"));
  try {
    const app = path.join(temp, "app");
    const cwd = path.join(temp, "working");
    fs.mkdirSync(app);
    fs.mkdirSync(path.join(cwd, "knowledge"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, ".env"),
      "TWO_C8_BASE_URL=https://example.invalid/mt-backend\nTWO_C8_API_KEY=test-key\n",
    );
    fs.copyFileSync(path.join(root, "package.json"), path.join(app, "package.json"));
    fs.cpSync(path.join(root, "knowledge"), path.join(app, "knowledge"), { recursive: true });
    fs.symlinkSync(path.join(root, "node_modules"), path.join(app, "node_modules"), "junction");
    execFileSync(
      process.execPath,
      [
        path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        "-p",
        root,
        "--outDir",
        path.join(app, "dist"),
      ],
      { cwd: root, stdio: "pipe" },
    );

    const productionEnv = { PATH: process.env.PATH, MODELM8_ENV: "production" };
    for (const args of [[], ["--http"]]) {
      const missingEnv = spawnSync(
        process.execPath,
        [path.join(app, "dist", "index.js"), ...args],
        {
          cwd,
          env: productionEnv,
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(missingEnv.status).toBe(1);
      expect(missingEnv.stderr).toContain("Missing required environment variable: TWO_C8_BASE_URL");
      expect(missingEnv.stdout).toBe("");
    }

    const child = spawn(process.execPath, [path.join(app, "dist", "index.js")], {
      cwd,
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const closed = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", () => resolve());
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();

    async function request(id: number, method: string, params: object = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const line = await Promise.race([
          lines.next(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), 5000);
          }),
        ]);
        if (line.done) {
          throw new Error(`Server closed while waiting for ${method}: ${stderr}`);
        }
        const message = JSONRPCMessageSchema.parse(JSON.parse(line.value));
        if (!("result" in message) || message.id !== id) {
          throw new Error(`Unexpected MCP response to ${method}: ${line.value}`);
        }
        return message.result;
      } finally {
        clearTimeout(timer);
      }
    }

    try {
      const initialization = await request(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "modelm8-test", version: "1.0.0" },
      });
      expect(initialization).toMatchObject({ serverInfo: { name: "modelM8" } });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      const tools = await request(2, "tools/list");
      expect(tools).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ name: "list_repositories" })]),
      });
      const resource = await request(3, "resources/read", {
        uri: "methodology://object-types/index",
      });
      expect(resource).toMatchObject({
        contents: [
          {
            uri: "methodology://object-types/index",
            text: fs.readFileSync(
              path.join(app, "knowledge", "object-types", "index.yaml"),
              "utf8",
            ),
          },
        ],
      });
    } finally {
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
      }
      await closed;
    }

    expect(stderr).toContain("modelM8 (stdio) started");
    expect(stdout.endsWith("\n")).toBe(true);
    for (const line of stdout.trimEnd().split("\n")) {
      expect(() => JSONRPCMessageSchema.parse(JSON.parse(line))).not.toThrow();
    }

    const portServer = net.createServer();
    await new Promise<void>((resolve, reject) => {
      portServer.once("error", reject);
      portServer.listen(0, "127.0.0.1", resolve);
    });
    const address = portServer.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not allocate an HTTP test port");
    }
    await new Promise<void>((resolve, reject) => {
      portServer.close((error) => (error ? reject(error) : resolve()));
    });
    const http = spawn(process.execPath, [path.join(app, "dist", "index.js"), "--http"], {
      cwd,
      env: {
        PATH: process.env.PATH,
        PORT: String(address.port),
        HOST: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const httpClosed = new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.once("close", () => resolve());
    });
    let httpStderr = "";
    http.stderr.setEncoding("utf8");
    http.stderr.on("data", (chunk: string) => {
      httpStderr += chunk;
    });
    try {
      const deadline = Date.now() + 5000;
      while (!httpStderr.includes("modelM8 (HTTP) listening")) {
        if (http.exitCode !== null || http.signalCode !== null || Date.now() >= deadline) {
          throw new Error(`HTTP server failed to start: ${httpStderr}`);
        }
        await sleep(20);
      }
      const health = await fetch(`http://127.0.0.1:${address.port}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
      const client = new Client({ name: "modelm8-http-test", version: "1.0.0" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)),
          { timeout: 5000 },
        );
        expect(await client.listTools(undefined, { timeout: 5000 })).toMatchObject({
          tools: expect.arrayContaining([expect.objectContaining({ name: "list_repositories" })]),
        });
        expect(
          await client.readResource({ uri: "methodology://object-types/index" }, { timeout: 5000 }),
        ).toMatchObject({
          contents: [
            {
              text: fs.readFileSync(
                path.join(app, "knowledge", "object-types", "index.yaml"),
                "utf8",
              ),
            },
          ],
        });
      } finally {
        await client.close();
      }
    } finally {
      if (http.exitCode === null && http.signalCode === null) {
        http.kill("SIGTERM");
      }
      await httpClosed;
    }

    fs.renameSync(path.join(app, "knowledge"), path.join(temp, "knowledge"));
    const missing = spawnSync(process.execPath, [path.join(app, "dist", "index.js")], {
      cwd,
      env: {
        TWO_C8_BASE_URL: "https://example.invalid/mt-backend",
        TWO_C8_API_KEY: "test-key",
      },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(missing.error).toBeUndefined();
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Knowledge directory not found");
    expect(missing.stdout).toBe("");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}, 30000);
