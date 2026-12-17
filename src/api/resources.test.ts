import { describe, expect, it } from "vitest";
import { IncompleteListingError } from "./paginate.js";
import { models, symbols } from "./resources.js";
import type { RequestOptions, TwoC8Client } from "./twoc8-client.js";

function fake(answer: (options: RequestOptions) => unknown) {
  const seen: RequestOptions[] = [];
  const client = {
    request: async (options: RequestOptions) => {
      seen.push(options);
      return answer(options);
    },
  } as unknown as TwoC8Client;
  return { client, seen };
}

describe("2c8 resource helpers", () => {
  it("lists every model with all titles, page by page", async () => {
    const { client, seen } = fake((o) => {
      const start = Number(o.query?.startAt);
      return { data: start === 0 ? [{ uuid: "a" }, { uuid: "b" }] : [{ uuid: "c" }], total: 3 };
    });
    expect((await models.list(client, "r", { pageSize: 2 })).map((m) => m.uuid)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(seen.map((o) => [o.path, o.pathParams, o.query])).toEqual([
      [
        "/api/v1/repositories/{repositoryId}/models",
        { repositoryId: "r" },
        { startAt: "0", maxResults: "2", projection: "ALL" },
      ],
      [
        "/api/v1/repositories/{repositoryId}/models",
        { repositoryId: "r" },
        { startAt: "2", maxResults: "2", projection: "ALL" },
      ],
    ]);
  });

  it("refuses a symbol listing that stops before its total", async () => {
    const { client } = fake(() => ({ data: [], total: 5 }));
    await expect(symbols.list(client, "r")).rejects.toBeInstanceOf(IncompleteListingError);
  });

  it("reads a canvas, breakdowns and one symbol at their endpoints", async () => {
    const { client, seen } = fake(() => ({}));
    await models.canvas(client, "r", "m");
    await models.breakdowns(client, "r", "m");
    await symbols.get(client, "r", "s", "SIMPLE");
    expect(seen.map((o) => [o.path, o.pathParams, o.query])).toEqual([
      [
        "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas",
        { repositoryId: "r", modelId: "m" },
        undefined,
      ],
      [
        "/api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from",
        { repositoryId: "r", modelId: "m" },
        undefined,
      ],
      [
        "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
        { repositoryId: "r", symbolId: "s" },
        { projection: "SIMPLE" },
      ],
    ]);
  });
});
