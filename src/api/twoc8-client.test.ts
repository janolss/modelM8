import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../util/tool-result.js";
import { TwoC8ApiError, TwoC8Client } from "./twoc8-client.js";

const secret = "synthetic-secret";
const path = "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas";
const options = {
  path,
  pathParams: { repositoryId: secret, modelId: "model" },
  query: { token: secret },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TwoC8Client errors", () => {
  it.each([401, 404, 500])("omits untrusted HTTP response data for status %s", async (status) => {
    const response = new Response(JSON.stringify({ error: secret }), {
      status,
      statusText: secret,
    });
    const read = vi.spyOn(response, "text");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const client = new TwoC8Client("https://example.invalid", secret);

    const error = await client.request(options).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(TwoC8ApiError);
    expect(error).toMatchObject({
      name: "TwoC8ApiError",
      status,
      body: "[omitted]",
      message: `2c8 API GET ${path} failed with ${status} (response body omitted)`,
    });
    expect(JSON.stringify(error)).not.toContain(secret);
    expect((error as Error).stack).not.toContain(secret);
    expect(read).not.toHaveBeenCalled();
  });

  it("awaits a failed response cancellation without exposing its details", async () => {
    const response = new Response(secret, { status: 503 });
    const cancellation = Promise.withResolvers<void>();
    const cancel = vi
      .spyOn(response.body as ReadableStream, "cancel")
      .mockReturnValue(cancellation.promise);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const client = new TwoC8Client("https://example.invalid", secret);
    let settled = false;
    const result = client.request(options).catch((error: unknown) => {
      settled = true;
      return error;
    });

    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    cancellation.reject(new Error(secret));
    const error = await result;
    expect(error).toBeInstanceOf(TwoC8ApiError);
    expect(error).toMatchObject({
      status: 503,
      body: "[omitted]",
      message: `2c8 API GET ${path} failed with 503 (response body omitted); response cleanup failed`,
    });
    expect(JSON.stringify(error)).not.toContain(secret);
    expect((error as Error).stack).not.toContain(secret);
    expect((error as Error).cause).toBeUndefined();
  });

  it.each([new TypeError(secret), new Error(secret)])(
    "omits transport failure details without changing its error class",
    async (failure) => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));
      const client = new TwoC8Client(`https://${secret}@example.invalid`, secret);

      const error = await client.request(options).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(failure.constructor);
      expect((error as Error).message).toBe(
        `2c8 API GET ${path} request failed (connection or response read error)`,
      );
      expect((error as Error).stack).not.toContain(secret);
      expect((error as Error).cause).toBeUndefined();
      const result = await runTool(() => client.request(options));
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(JSON.stringify(result)).toContain(`GET ${path}`);
    },
  );

  it("omits a malformed URL containing credentials", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const client = new TwoC8Client(`not-a-url-${secret}`, secret);
    const error = await client.request(options).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(`GET ${path}`);
    expect((error as Error).stack).not.toContain(secret);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("omits response-read failures and preserves the write guard", async () => {
    const response = new Response("success");
    vi.spyOn(response, "text").mockRejectedValue(new TypeError(secret));
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetch);
    const client = new TwoC8Client("https://example.invalid", secret);
    const guard = vi.fn();
    client.setBeforeMutatingRequest(guard);
    const mutation = { ...options, method: "PATCH" as const, body: { value: "test" } };
    const error = await client.request(mutation).catch((err: unknown) => err);
    expect(guard).toHaveBeenCalledWith(mutation);
    expect((error as Error).message).toBe(
      `2c8 API PATCH ${path} request failed (connection or response read error)`,
    );
    expect((error as Error).stack).not.toContain(secret);

    guard.mockImplementation(() => {
      throw new Error("write denied");
    });
    await expect(client.request(mutation)).rejects.toThrow("write denied");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps successful JSON, text and empty responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{"ok":true}'))
        .mockResolvedValueOnce(new Response("plain text"))
        .mockResolvedValueOnce(new Response(null, { status: 204 })),
    );
    const client = new TwoC8Client("https://example.invalid", secret);
    await expect(client.request(options)).resolves.toEqual({ ok: true });
    await expect(client.request(options)).resolves.toBe("plain text");
    await expect(client.request(options)).resolves.toEqual({ ok: true });
  });
});
