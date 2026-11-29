import dns from "node:dns/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertHttpUrlSafeForFetch,
  fetchDocumentBytes,
  filesystemPathsFromDocumentRootValues,
  isBlockedHostnameLiteral,
  isNonLoopbackBindHost,
  isPathInsideRoots,
  isPrivateOrLoopbackIp,
  parseDocumentReadRootsEnv,
} from "./document-fetch-guard.js";

describe("document-fetch-guard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("omits invalid URLs and URL-derived host data from validation errors", async () => {
    await expect(assertHttpUrlSafeForFetch("https://?token=synthetic-secret")).rejects.toThrow(
      /^Invalid document URL$/,
    );
    await expect(
      assertHttpUrlSafeForFetch("secret-scheme://host/?token=synthetic-secret"),
    ).rejects.toThrow(/^Unsupported document URL scheme$/);
    await expect(
      assertHttpUrlSafeForFetch("http://localhost/?token=synthetic-secret"),
    ).rejects.toThrow(/^Refusing to fetch private\/loopback host$/);
    vi.spyOn(dns, "lookup").mockRejectedValue(new Error("synthetic-secret DNS detail"));
    await expect(
      assertHttpUrlSafeForFetch("https://synthetic-secret.example/?token=secret"),
    ).rejects.toThrow(/^DNS lookup failed for document host$/);
  });

  it("still blocks a hostname resolving to a private address before fetch", async () => {
    vi.spyOn(dns, "lookup").mockResolvedValue([{ address: "10.0.0.1", family: 4 }]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      fetchDocumentBytes("https://synthetic-secret.example/?token=synthetic-secret"),
    ).rejects.toThrow(/^Refusing to fetch document host: resolves to private\/loopback address$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves status but hides URL, transport, and body-stream error details", async () => {
    const url = "https://user:password@8.8.8.8/private?token=synthetic-secret#fragment";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockRejectedValueOnce(new Error(`transport failed: ${url}`))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error(`read failed: ${url}`));
            },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchDocumentBytes(url)).rejects.toThrow(
      /^HTTP document fetch failed with status 403$/,
    );
    await expect(fetchDocumentBytes(url)).rejects.toThrow(/^HTTP document fetch failed$/);
    await expect(fetchDocumentBytes(url)).rejects.toThrow(/^HTTP document fetch failed$/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retains byte caps, successful bytes, and timeout errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("hello"))
        .mockResolvedValueOnce(new Response("too long", { headers: { "content-length": "8" } }))
        .mockResolvedValueOnce(new Response("too long"))
        .mockImplementationOnce(
          (_url: string, options: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () => reject(new Error("secret")), {
                once: true,
              });
            }),
        ),
    );
    const url = "https://8.8.8.8/doc?token=synthetic-secret";
    expect((await fetchDocumentBytes(url)).toString()).toBe("hello");
    await expect(fetchDocumentBytes(url, { maxBytes: 3 })).rejects.toThrow(
      "Refusing download: Content-Length 8 exceeds 3 bytes",
    );
    await expect(fetchDocumentBytes(url, { maxBytes: 3 })).rejects.toThrow(
      "Refusing download: body exceeds 3 bytes",
    );
    await expect(fetchDocumentBytes(url, { timeoutMs: 1 })).rejects.toThrow(
      /^HTTP document fetch timed out$/,
    );
  });

  it("reports cancellation failure without exposing its details when the body exceeds the limit", async () => {
    const url = "https://8.8.8.8/doc?token=synthetic-secret";
    const cancel = vi.fn().mockRejectedValue(new Error(`cancellation failed for ${url}`));
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("too long"));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    await expect(fetchDocumentBytes(url, { maxBytes: 3 })).rejects.toThrow(
      /^Refusing download: body exceeds 3 bytes; stream cancellation failed$/,
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("detects private and loopback IPv4", () => {
    expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("10.1.2.3")).toBe(true);
    expect(isPrivateOrLoopbackIp("192.168.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("172.16.5.5")).toBe(true);
    expect(isPrivateOrLoopbackIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackIp("8.8.8.8")).toBe(false);
  });

  it("blocks localhost hostname literals", () => {
    expect(isBlockedHostnameLiteral("localhost")).toBe(true);
    expect(isBlockedHostnameLiteral("127.0.0.1")).toBe(true);
    expect(isBlockedHostnameLiteral("example.com")).toBe(false);
  });

  it("checks path under roots", () => {
    expect(isPathInsideRoots("/docs/a/b.pdf", ["/docs"])).toBe(true);
    expect(isPathInsideRoots("/docs/a/b.pdf", ["/other"])).toBe(false);
    expect(isPathInsideRoots("/docs-evil/x", ["/docs"])).toBe(false);
  });

  it("parses file roots from document root values and env", () => {
    const paths = filesystemPathsFromDocumentRootValues([
      "file:///Users/jan/library/",
      "https://example.com/docs/",
    ]);
    expect(paths.some((p) => p.includes("library"))).toBe(true);
    expect(parseDocumentReadRootsEnv("/a,/b")).toEqual(["/a", "/b"]);
  });

  it("flags non-loopback bind hosts", () => {
    expect(isNonLoopbackBindHost("127.0.0.1")).toBe(false);
    expect(isNonLoopbackBindHost("0.0.0.0")).toBe(true);
    expect(isNonLoopbackBindHost("192.168.1.10")).toBe(true);
  });
});
