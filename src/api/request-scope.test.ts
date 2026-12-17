import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestLimiter, withRequestScope } from "./request-scope.js";
import { TwoC8Client } from "./twoc8-client.js";

const canvas = {
  path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
  pathParams: { repositoryId: "r", modelId: "m" },
};

function countingFetch() {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL, init: RequestInit) => {
      calls.push(`${init.method} ${url.pathname}`);
      return new Response(JSON.stringify({ vertices: [{ uuid: "v" }] }), { status: 200 });
    }),
  );
  return calls;
}

describe("canvas reads within one tool call", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a canvas once per tool call and hands out separate copies", async () => {
    const calls = countingFetch();
    const client = new TwoC8Client("https://2c8.invalid", "k");
    const [a, b] = await withRequestScope(async () => [
      await client.request<{ vertices: unknown[] }>(canvas),
      await client.request<{ vertices: unknown[] }>(canvas),
    ]);
    expect(calls).toHaveLength(1);
    a.vertices.push("changed");
    expect(b.vertices).toHaveLength(1);
  });

  it("reads again after a change and in the next tool call", async () => {
    const calls = countingFetch();
    const client = new TwoC8Client("https://2c8.invalid", "k");
    await withRequestScope(async () => {
      await client.request(canvas);
      await client.request({
        method: "PATCH",
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        pathParams: { repositoryId: "r", modelId: "m" },
        body: { vertices: [] },
      });
      await client.request(canvas);
    });
    await withRequestScope(() => client.request(canvas));
    await client.request(canvas);
    expect(calls.filter((c) => c.startsWith("GET"))).toHaveLength(4);
  });
});

describe("RequestLimiter", () => {
  it("never runs more sections than its limit and runs them all", async () => {
    const limiter = new RequestLimiter(2);
    let running = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        limiter.run(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running--;
          return i;
        }),
      ),
    );
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(2);
    expect(limiter.running).toBe(0);
  });

  it("frees the slot when a section throws", async () => {
    const limiter = new RequestLimiter(1);
    await expect(limiter.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(limiter.run(async () => "next")).resolves.toBe("next");
  });

  it("caps requests from several clients that share it", async () => {
    let inFlight = 0;
    let peak = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return new Response("{}", { status: 200 });
      }),
    );
    const limiter = new RequestLimiter(3);
    const clients = [1, 2, 3].map(() => new TwoC8Client("https://2c8.invalid", "k", { limiter }));
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        clients[i % 3]?.request({ path: "/api/v1/repositories" }),
      ),
    );
    expect(peak).toBe(3);
    vi.unstubAllGlobals();
  });
});
