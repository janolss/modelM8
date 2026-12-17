import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { TwoC8ApiError, TwoC8Client, TwoC8TimeoutError } from "./twoc8-client.js";

let server: http.Server | undefined;

afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

/** A server that answers each request with the next entry of `script`, then 200. */
async function scripted(
  script: Array<number | "hang" | "drop">,
  headers: Record<string, string> = {},
) {
  const seen: string[] = [];
  server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const step = script.shift() ?? 200;
    if (step === "hang") return;
    if (step === "drop") {
      req.socket.destroy();
      return;
    }
    res.writeHead(step, { "Content-Type": "application/json", ...headers });
    res.end(step === 200 ? '{"ok":"yes"}' : "{}");
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, base };
}

const fast = { retryBaseDelayMs: 1 };

describe("2c8 retries", () => {
  it("retries a read after 503 and 429", async () => {
    const { base, seen } = await scripted([503, 429]);
    const client = new TwoC8Client(base, "k", fast);
    await expect(client.request({ path: "/api/v1/repositories" })).resolves.toEqual({ ok: "yes" });
    expect(seen).toHaveLength(3);
  });

  it("retries a read after a dropped connection", async () => {
    const { base, seen } = await scripted(["drop"]);
    const client = new TwoC8Client(base, "k", fast);
    await expect(client.request({ path: "/api/v1/repositories" })).resolves.toEqual({ ok: "yes" });
    expect(seen).toHaveLength(2);
  });

  it("retries a POST that only reads", async () => {
    const { base, seen } = await scripted([502]);
    const client = new TwoC8Client(base, "k", fast);
    await client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/queries/execute",
      pathParams: { repositoryId: "r" },
      body: {},
    });
    expect(seen).toHaveLength(2);
  });

  it("never sends a write twice", async () => {
    const { base, seen } = await scripted([503]);
    const client = new TwoC8Client(base, "k", fast);
    await expect(
      client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
        pathParams: { repositoryId: "r", symbolId: "s" },
        body: { titles: {} },
      }),
    ).rejects.toBeInstanceOf(TwoC8ApiError);
    expect(seen).toHaveLength(1);
  });

  it("gives up after the configured retries and does not retry other errors", async () => {
    const busy = await scripted([503, 503, 503, 503]);
    await expect(
      new TwoC8Client(busy.base, "k", { ...fast, retries: 2 }).request({
        path: "/api/v1/repositories",
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(busy.seen).toHaveLength(3);
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    const missing = await scripted([404]);
    await expect(
      new TwoC8Client(missing.base, "k", fast).request({ path: "/api/v1/repositories" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(missing.seen).toHaveLength(1);
  });

  it("does not retry a timeout", async () => {
    const { base, seen } = await scripted(["hang", "hang"]);
    const client = new TwoC8Client(base, "k", { ...fast, timeoutMs: 100 });
    await expect(client.request({ path: "/api/v1/repositories" })).rejects.toBeInstanceOf(
      TwoC8TimeoutError,
    );
    expect(seen).toHaveLength(1);
  });

  it("waits as long as Retry-After asks", async () => {
    const { base } = await scripted([503], { "Retry-After": "1" });
    const client = new TwoC8Client(base, "k", fast);
    const started = Date.now();
    await client.request({ path: "/api/v1/repositories" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
  });
});
