import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool } from "../util/tool-result.js";
import { TwoC8ApiError, TwoC8Client, TwoC8ResponseError } from "./twoc8-client.js";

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

it("never follows same-origin or cross-origin 3xx responses for reads or mutations", async () => {
  const received: { method?: string; url?: string; key?: string | string[]; body: string }[] = [];
  let destinationCalls = 0;
  const destination = http.createServer((_req, res) => {
    destinationCalls++;
    res.end("unexpected");
  });
  let location = "";
  let status = 302;
  const source = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({ method: req.method, url: req.url, key: req.headers["x-api-key"], body });
      if (req.url === "/target") {
        res.end("unexpected");
      } else if (req.url === "/normal") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"result":"ok"}');
      } else {
        res.writeHead(status, { Location: location });
        res.end(`synthetic-response-${secret}`);
      }
    });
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
    const target = `http://127.0.0.1:${targetAddress.port}/target?token=${secret}`;
    const client = new TwoC8Client(base, secret);
    for (const [method, code] of [
      ["GET", 301],
      ["POST", 302],
      ["PUT", 303],
      ["PATCH", 307],
      ["DELETE", 308],
    ] as const) {
      for (const redirect of [`${base}/target?token=${secret}`, target]) {
        status = code;
        location = redirect;
        const error = await client
          .request({
            method,
            path: "/redirect",
            ...(method === "GET" ? {} : { body: { value: 1 } }),
          })
          .catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(TwoC8ApiError);
        expect((error as TwoC8ApiError).status).toBe(code);
        expect((error as Error).message).toContain(`HTTP ${code}`);
        expect((error as Error).message).toContain("not followed");
        if (method === "GET") {
          expect((error as Error).message).not.toContain("write outcome");
        } else {
          expect((error as Error).message).toContain("write outcome is unknown");
          expect((error as Error).message).toContain("origin server may already have applied");
          expect((error as Error).message).toContain("verify before retrying");
        }
        expect(JSON.stringify(error)).not.toContain(secret);
        expect((error as Error).stack).not.toContain(secret);
        expect((error as Error).message).not.toContain(base);
        expect((error as Error).message).not.toContain(target);
      }
    }
    expect(received).toHaveLength(10);
    expect(received.map((request) => request.method)).toEqual([
      "GET",
      "GET",
      "POST",
      "POST",
      "PUT",
      "PUT",
      "PATCH",
      "PATCH",
      "DELETE",
      "DELETE",
    ]);
    expect(received.every((request) => request.url === "/redirect" && request.key === secret)).toBe(
      true,
    );
    expect(destinationCalls).toBe(0);
    await expect(client.request({ path: "/normal" })).resolves.toEqual({ result: "ok" });
    await expect(
      client.request({ method: "POST", path: "/normal", body: { value: 1 } }),
    ).resolves.toEqual({ result: "ok" });
    expect(received.at(-1)).toMatchObject({ method: "POST", body: '{"value":1}', key: secret });
  } finally {
    source.closeAllConnections();
    destination.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => source.close(() => resolve())),
      new Promise<void>((resolve) => destination.close(() => resolve())),
    ]);
  }
});

describe("TwoC8Client errors", () => {
  it("propagates the unknown write outcome to MCP without exposing redirect data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        () =>
          new Response(secret, {
            status: 307,
            headers: { Location: `https://${secret}/destination` },
          }),
      ),
    );
    const client = new TwoC8Client(`https://${secret}.invalid`, secret);
    const result = await runTool(() =>
      client.request({ method: "PATCH", path: `/private-${secret}`, body: { value: secret } }),
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("write outcome is unknown");
    expect(JSON.stringify(result)).toContain("verify before retrying");
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("reports all 3xx statuses without exposing paths or cancellation errors", async () => {
    const response = new Response(secret, {
      status: 300,
      headers: { Location: `https://${secret}` },
    });
    vi.spyOn(response.body as ReadableStream, "cancel").mockRejectedValue(new Error(secret));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const client = new TwoC8Client("https://example.invalid", secret);
    const error = await client
      .request({ path: `/private-${secret}` })
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(TwoC8ApiError);
    expect((error as Error).message).toContain("HTTP 300");
    expect((error as Error).message).toContain("response cleanup failed");
    expect((error as Error).stack).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain(secret);
  });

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
    const mutation = { ...options, method: "PATCH" as const, body: { vertices: [] } };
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

  it("keeps JSON and the empty answer of a write", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response('{"ok":true}'))
        .mockResolvedValueOnce(new Response(null, { status: 204 })),
    );
    const client = new TwoC8Client("https://example.invalid", secret);
    await expect(client.request(options)).resolves.toEqual({ ok: true });
    await expect(client.request({ ...options, method: "PATCH" })).resolves.toEqual({ ok: true });
  });

  it("refuses an empty read and a body that is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response("", { status: 200 }))
        .mockResolvedValueOnce(
          new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } }),
        ),
    );
    const client = new TwoC8Client("https://example.invalid", secret, { retries: 0 });
    await expect(client.request(options)).rejects.toThrow(TwoC8ResponseError);
    await expect(client.request(options)).rejects.toThrow(/empty response \(HTTP 200\)/);
    const html = client.request(options);
    await expect(html).rejects.toThrow(/not JSON \(text\/html\)/);
    await expect(html).rejects.not.toThrow(/Sign in/);
  });

  it("returns the text of a text endpoint, even when empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response("rule x", { headers: { "Content-Type": "text/plain" } }),
        )
        .mockResolvedValueOnce(new Response("")),
    );
    const client = new TwoC8Client("https://example.invalid", secret);
    await expect(client.request({ ...options, responseType: "text" })).resolves.toBe("rule x");
    await expect(client.request({ ...options, responseType: "text" })).resolves.toBe("");
  });
});
