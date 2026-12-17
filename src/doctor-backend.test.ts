import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { checkBackend } from "./doctor-backend.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

it("checks a backend only on explicit request and never exposes response or credentials", async () => {
  const fixture = fs.mkdtempSync(path.join(root, ".doctor-test-"));
  const secret = "synthetic-api-key-very-secret";
  const bodySecret = "synthetic-response-secret";
  const requests: { method?: string; url?: string; key?: string | string[] }[] = [];
  let mode = "success";
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers["x-api-key"] });
    if (mode === "timeout") return;
    if (mode === "stream") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write(bodySecret);
      return;
    }
    if (mode === "redirect") {
      res.writeHead(302, { Location: `/leak?token=${secret}` });
    } else {
      res.writeHead(mode === "success" ? 200 : Number(mode), {
        "Content-Type": "application/json",
      });
    }
    res.end(`${bodySecret} ${secret}`);
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
      throw new Error("Test server must bind to IPv4 loopback");
    }
    const base = `http://127.0.0.1:${address.port}/mt-backend`;
    execFileSync(
      process.execPath,
      [
        path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        "-p",
        root,
        "--outDir",
        path.join(fixture, "dist"),
      ],
      { cwd: root, env: {}, stdio: "pipe" },
    );
    fs.copyFileSync(path.join(root, "package.json"), path.join(fixture, "package.json"));
    fs.symlinkSync(path.join(root, "node_modules"), path.join(fixture, "node_modules"), "junction");
    fs.cpSync(path.join(root, "knowledge"), path.join(fixture, "knowledge"), { recursive: true });

    async function run(args: string[], baseUrl = base, invalidPort = false) {
      const url = new URL(baseUrl);
      if (
        baseUrl !== "file:///example" &&
        (url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          url.port !== String(address.port))
      ) {
        throw new Error("Test URL must target the synthetic loopback server");
      }
      const child = spawn(process.execPath, [path.join(fixture, "dist", "index.js"), ...args], {
        cwd: fixture,
        env: {
          MODELM8_ENV: "production",
          TWO_C8_BASE_URL: baseUrl,
          TWO_C8_API_KEY: secret,
          ...(invalidPort ? { PORT: "invalid" } : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      expect(output).not.toContain(secret);
      expect(output).not.toContain(bodySecret);
      expect(output).not.toContain(base);
      return { code, output };
    }

    expect((await run(["doctor"])).code).toBe(0);
    expect(requests).toHaveLength(0);
    expect((await run(["doctor", "--check-connection", "extra"])).code).toBe(1);
    const skipped = await run(["doctor", "--check-connection"], base, true);
    expect(skipped.code).toBe(1);
    expect(skipped.output).toContain("backend check skipped");
    expect(skipped.output).toContain("check PORT");
    expect(requests).toHaveLength(0);
    const success = await run(["doctor", "--check-connection"]);
    expect(success.code).toBe(0);
    expect(success.output).toContain("OK backend returned HTTP success");
    expect(requests).toEqual([
      { method: "GET", url: "/mt-backend/api/v1/repositories?maxResults=1", key: secret },
    ]);
    mode = "stream";
    expect((await run(["doctor", "--check-connection"])).code).toBe(0);

    for (const status of [401, 403, 500]) {
      mode = String(status);
      const result = await run(["doctor", "--check-connection"]);
      expect(result.code).toBe(1);
      expect(result.output).toContain(`HTTP ${status}`);
    }
    mode = "redirect";
    const beforeRedirect = requests.length;
    expect((await run(["doctor", "--check-connection"])).output).toContain("not followed");
    expect(requests).toHaveLength(beforeRedirect + 1);

    for (const badUrl of [
      `http://user:${secret}@127.0.0.1:${address.port}`,
      `${base}?token=${secret}`,
      `${base}#${secret}`,
      "file:///example",
    ]) {
      const before = requests.length;
      const invalid = await run(["doctor", "--check-connection"], badUrl);
      expect(invalid.code).toBe(1);
      expect(invalid.output).toContain("check TWO_C8_BASE_URL");
      expect(invalid.output).toContain("backend check skipped");
      expect(requests).toHaveLength(before);
    }

    mode = "timeout";
    const timeout = await run(["doctor", "--check-connection"]);
    expect(timeout.code).toBe(1);
    expect(timeout.output).toContain("timed out after 3 seconds");
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    const disconnected = await run(["doctor", "--check-connection"]);
    expect(disconnected.code).toBe(1);
    expect(disconnected.output).toContain("backend request failed");
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);

it("doctor does not follow a cross-origin backend redirect", async () => {
  let destinationCalls = 0;
  const destination = http.createServer((_req, res) => {
    destinationCalls++;
    res.end("unexpected");
  });
  let location = "";
  const source = http.createServer((_req, res) => {
    res.writeHead(307, { Location: location });
    res.end("synthetic-body-secret");
  });
  try {
    await Promise.all([
      new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve)),
      new Promise<void>((resolve) => destination.listen(0, "127.0.0.1", resolve)),
    ]);
    const sourceAddress = source.address();
    const targetAddress = destination.address();
    if (
      !sourceAddress ||
      typeof sourceAddress === "string" ||
      sourceAddress.address !== "127.0.0.1" ||
      !targetAddress ||
      typeof targetAddress === "string" ||
      targetAddress.address !== "127.0.0.1"
    ) {
      throw new Error("Test servers must bind to IPv4 loopback");
    }
    const base = `http://127.0.0.1:${sourceAddress.port}`;
    location = `http://127.0.0.1:${targetAddress.port}/synthetic-url-secret`;
    const result = await checkBackend(base, "synthetic-api-secret");
    expect(result).toBe("backend returned a redirect (HTTP 307); not followed");
    expect(result).not.toContain("synthetic");
    expect(result).not.toContain(base);
    expect(destinationCalls).toBe(0);
  } finally {
    source.closeAllConnections();
    destination.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => source.close(() => resolve())),
      new Promise<void>((resolve) => destination.close(() => resolve())),
    ]);
  }
});
