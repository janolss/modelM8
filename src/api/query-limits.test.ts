import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBody, limitQuery, UnknownBodyFieldsError, withIgnoredQuery } from "./query-limits.js";
import { TwoC8Client } from "./twoc8-client.js";

const MODELS = "/api/v1/repositories/{repositoryId}/models";
const VERTICES = "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices";

describe("limitQuery", () => {
  it("keeps accepted names, in the spec's case, and leaves out the others", () => {
    const { query, ignored } = limitQuery("GET", VERTICES, {
      fields: "UUID, x,symbolType,label",
      maxResults: 5,
    });
    expect(query).toEqual({ fields: "uuid,x", maxResults: 5 });
    expect(ignored).toEqual({ fields: ["symbolType", "label"] });
  });

  it("asks for the default fields when none is accepted", () => {
    const { query } = limitQuery("GET", VERTICES, { fields: "label" });
    expect(query?.fields).toBeUndefined();
  });

  it("leaves out a sort path and a projection that the endpoint does not know", () => {
    const { query, ignored } = limitQuery("GET", MODELS, {
      sortBy: "title",
      sortOrder: "ASC",
      projection: "TINY",
    });
    expect(query).toEqual({ sortBy: undefined, sortOrder: undefined, projection: undefined });
    expect(ignored).toEqual({ sortBy: "title", projection: "TINY" });
    expect(
      limitQuery("GET", MODELS, { sortBy: "TITLES.TITLE", projection: "simple" }).query,
    ).toEqual({
      sortBy: "titles.title",
      projection: "SIMPLE",
    });
  });

  it("leaves other endpoints and methods alone", () => {
    const query = { fields: "anything" };
    expect(limitQuery("GET", "/api/v1/repositories/{repositoryId}/lists", query)).toEqual({
      query,
      ignored: undefined,
    });
    expect(limitQuery("POST", MODELS, query)).toEqual({ query, ignored: undefined });
    expect(limitQuery("GET", MODELS, undefined).query).toBeUndefined();
  });
});

describe("withIgnoredQuery", () => {
  it("says what was left out in an object result only", () => {
    const result = withIgnoredQuery({ data: [] }, { fields: ["label"] }, VERTICES) as {
      note: string;
    };
    expect(result.note).toContain("label");
    expect(withIgnoredQuery({ data: [] }, undefined, VERTICES)).toEqual({ data: [] });
    expect(withIgnoredQuery(["a"], { fields: ["x"] }, VERTICES)).toEqual(["a"]);
  });
});

describe("TwoC8Client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not send a name that 2c8 would refuse, and tells the caller", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new TwoC8Client("https://example.test/mt-backend", "key");
    const result = (await client.request({
      path: VERTICES,
      pathParams: { repositoryId: "r", modelId: "m" },
      query: { fields: "uuid,symbolType" },
    })) as { ignoredQueryParameters: unknown };
    const url = new URL((fetchMock.mock.calls[0] as unknown as [URL])[0]);
    expect(url.searchParams.get("fields")).toBe("uuid");
    expect(result.ignoredQueryParameters).toEqual({ fields: ["symbolType"] });
  });
});

describe("checkBody", () => {
  const LANGUAGES = "/api/v1/repositories/{repositoryId}/languages";

  it("names the unknown fields and the allowed ones", () => {
    expect(() => checkBody("POST", LANGUAGES, { name: "x", locale: "sv" })).toThrow(
      UnknownBodyFieldsError,
    );
    try {
      checkBody("POST", LANGUAGES, { name: "x", locale: "sv" });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("unknown field(s) locale");
      expect(message).toContain("iso");
      expect(message).toContain("Nothing was sent");
    }
  });

  it("accepts known fields, undefined values, other methods and unlisted endpoints", () => {
    expect(() => checkBody("POST", LANGUAGES, { name: "x", iso: "sv" })).not.toThrow();
    expect(() => checkBody("POST", LANGUAGES, { name: "x", icon: undefined })).not.toThrow();
    expect(() => checkBody("DELETE", LANGUAGES, { anything: 1 })).not.toThrow();
    expect(() => checkBody("POST", "/api/v1/unknown", { anything: 1 })).not.toThrow();
    expect(() => checkBody("POST", LANGUAGES, [1])).not.toThrow();
  });

  it("stops the request before anything is sent", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const client = new TwoC8Client("https://example.invalid", "key");
    await expect(
      client.request({
        method: "POST",
        path: LANGUAGES,
        pathParams: { repositoryId: "r" },
        body: { bogus: 1 },
      }),
    ).rejects.toThrow(/Invalid request body for POST/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
