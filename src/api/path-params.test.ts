import { afterEach, describe, expect, it, vi } from "vitest";
import { TwoC8Client } from "./twoc8-client.js";

describe("2c8 path parameters", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["..", ".", "", "a/b", "a\\b", "%2e%2e"])(
    "refuses %j before any request, for reads and writes",
    async (value) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const client = new TwoC8Client("https://example.invalid/mt", "key");
      for (const method of ["GET", "PATCH"] as const) {
        await expect(
          client.request({
            method,
            path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
            pathParams: { repositoryId: value, symbolId: "s" },
            ...(method === "PATCH" ? { body: {} } : {}),
          }),
        ).rejects.toThrow(/path parameter repositoryId must be a single path segment/);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("refuses a template with a parameter left out", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new TwoC8Client("https://example.invalid/mt", "key");
    await expect(
      client.request({
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
        pathParams: { repositoryId: "r" },
      }),
    ).rejects.toThrow(/missing path parameter \{modelId\}/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps ordinary segments such as mt.documents", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new TwoC8Client("https://example.invalid/mt", "key");
    await client.request({
      path: "/api/v1/repositories/{repositoryId}/documents/sources/{sourceId}/documents/keys",
      pathParams: { repositoryId: "r", sourceId: "mt.documents" },
    });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/sources/mt.documents/");
  });
});
