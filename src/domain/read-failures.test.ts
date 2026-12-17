import { describe, expect, it } from "vitest";
import { isClientError, TwoC8ApiError, type TwoC8Client } from "../api/twoc8-client.js";
import { loadRepoConfiguration } from "../methodology/rules-engine.js";
import { QualityService } from "./quality.js";

const fail = (status: number) => new TwoC8ApiError(status, "", "GET", "/x");

/** Two models; the canvas of "b" fails with the given error. */
function client(canvasError: unknown): TwoC8Client {
  return {
    request: async (options: { path: string; pathParams?: Record<string, string> }) => {
      if (options.path.endsWith("/symbols")) {
        return { data: [{ uuid: "s-a" }, { uuid: "s-b" }], total: 2 };
      }
      if (options.path.endsWith("/models")) {
        return { data: [{ uuid: "a" }, { uuid: "b" }], total: 2 };
      }
      if (options.path.endsWith("/broken-down-from")) return { data: [] };
      if (options.path.endsWith("/canvas")) {
        if (options.pathParams?.modelId === "b") throw canvasError;
        return { vertices: [{ symbol: "s-a" }] };
      }
      throw new Error(`unexpected ${options.path}`);
    },
  } as unknown as TwoC8Client;
}

describe("canvas reads that fail", () => {
  it("treats a 404 canvas as empty and the orphan list as complete", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService(client(fail(404)), {} as any, {} as any);
    const result = await service.listOrphanSymbols({ repositoryId: "r" });
    expect(result.data).toMatchObject({ complete: true, orphanCount: 1 });
    expect(result.data).not.toHaveProperty("unreadModels");
  });

  it.each([fail(500), new Error("timed out")])(
    "marks the orphan list incomplete after %s",
    async (error) => {
      // biome-ignore lint/suspicious/noExplicitAny: focused service double
      const service = new QualityService(client(error), {} as any, {} as any);
      const result = await service.listOrphanSymbols({ repositoryId: "r" });
      expect(result.data).toMatchObject({ complete: false, unreadModels: ["b"] });
      expect(result.methodologyNotes[0]).toMatch(/Do not delete from this list/);
    },
  );

  it("marks the navigation tree incomplete when a canvas cannot be read", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: focused service double
    const service = new QualityService(client(fail(503)), {} as any, {} as any);
    const result = await service.getNavigationTree({ repositoryId: "r" });
    expect(result.data).toMatchObject({ complete: false, unreadModels: ["b"] });
  });
});

describe("repository configuration", () => {
  const configClient = (error: unknown) =>
    ({
      request: async () => {
        throw error;
      },
    }) as unknown as TwoC8Client;

  it("uses defaults when 2c8 has no configuration, and fails on an outage", async () => {
    expect(isClientError(fail(404))).toBe(true);
    expect(isClientError(fail(500))).toBe(false);
    expect(isClientError(new Error("x"))).toBe(false);
    await expect(loadRepoConfiguration(configClient(fail(404)), "r")).resolves.toBeNull();
    await expect(loadRepoConfiguration(configClient(fail(502)), "r")).rejects.toThrow(/502/);
  });
});
