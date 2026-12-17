import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KeyedAsyncMutex } from "../util/keyed-async-mutex.js";
import { TwoC8Client, TwoC8TimeoutError } from "./twoc8-client.js";

describe("2c8 request timeout", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url?.includes("/stalled-body")) {
        // Headers and part of the body, then nothing more.
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"data": [');
        return;
      }
      // Never answers.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("stops a read that gets no answer and says so", async () => {
    const client = new TwoC8Client(baseUrl, "synthetic-key", { timeoutMs: 100 });
    const error = await client
      .request({ path: "/api/v1/repositories/{repositoryId}", pathParams: { repositoryId: "r" } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TwoC8TimeoutError);
    expect((error as Error).message).toBe(
      "2c8 API GET /api/v1/repositories/{repositoryId} timed out after 100 ms",
    );
  });

  it("stops a response whose body stalls", async () => {
    const client = new TwoC8Client(baseUrl, "synthetic-key", { timeoutMs: 150 });
    await expect(client.request({ path: "/api/v1/stalled-body" })).rejects.toBeInstanceOf(
      TwoC8TimeoutError,
    );
  });

  it("reports an unknown outcome for a write", async () => {
    const client = new TwoC8Client(baseUrl, "synthetic-key", { timeoutMs: 100 });
    await expect(
      client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
        pathParams: { repositoryId: "r", symbolId: "s" },
        body: { titles: {} },
      }),
    ).rejects.toThrow(/timed out after 100 ms; write outcome is unknown/);
  });

  it("releases a keyed lock when the request times out", async () => {
    const client = new TwoC8Client(baseUrl, "synthetic-key", { timeoutMs: 100 });
    const mutex = new KeyedAsyncMutex();
    await expect(
      mutex.runExclusive("repo:symbol", () => client.request({ path: "/api/v1/repositories" })),
    ).rejects.toBeInstanceOf(TwoC8TimeoutError);
    await expect(mutex.runExclusive("repo:symbol", async () => "next")).resolves.toBe("next");
    expect(mutex.pendingKeyCount()).toBe(0);
  });
});
