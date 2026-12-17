import dnsCallback, { type LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchDocumentBytes,
  guardedLookup,
  isBlockedHostnameLiteral,
} from "./document-fetch-guard.js";

describe("SSRF guard: address forms", () => {
  it.each([
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[::]/",
    "http://[::1]/",
    "http://[::127.0.0.1]/",
    "http://100.64.0.1/",
    "http://[64:ff9b::7f00:1]/",
    "http://[2002:7f00:1::]/",
    "http://[fec0::1]/",
    "http://[fd00::1]/",
    "http://[ff02::1]/",
    "http://0x7f.1/",
    "http://2130706433/",
    "http://198.18.0.1/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
  ])("blocks %s", (url) => {
    expect(isBlockedHostnameLiteral(new URL(url).hostname)).toBe(true);
  });

  it.each([
    "http://8.8.8.8/",
    "http://1.1.1.1/",
    "http://[2606:4700::1111]/",
    "http://[::ffff:8.8.8.8]/",
    "http://example.com/",
  ])("allows %s", (url) => {
    expect(isBlockedHostnameLiteral(new URL(url).hostname)).toBe(false);
  });
});

describe("SSRF guard: lookup at connect time", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function stubConnectLookup(address: string, family: number) {
    return vi
      .spyOn(dnsCallback, "lookup")
      .mockImplementation(((
        _host: string,
        _options: unknown,
        callback: (error: null, addresses: LookupAddress[]) => void,
      ) => callback(null, [{ address, family }])) as never);
  }

  it("refuses a name that resolves to a public address first and to loopback at connect", async () => {
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      res.end("secret");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      vi.spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
      const connectLookup = stubConnectLookup("127.0.0.1", 4);
      await expect(
        fetchDocumentBytes(`http://rebind.example.test:${port}/doc.txt`),
      ).rejects.toThrow(/^Refusing to fetch document host: resolves to private\/loopback address$/);
      expect(connectLookup).toHaveBeenCalled();
      expect(requests).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("passes public addresses on in both callback forms", async () => {
    stubConnectLookup("93.184.216.34", 4);
    const all = await new Promise((resolve, reject) =>
      guardedLookup("example.test", { all: true }, (error, addresses) =>
        error ? reject(error) : resolve(addresses),
      ),
    );
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }]);
    const single = await new Promise((resolve, reject) =>
      guardedLookup("example.test", {}, (error, address, family) =>
        error ? reject(error) : resolve([address, family]),
      ),
    );
    expect(single).toEqual(["93.184.216.34", 4]);
  });

  it("refuses when any resolved address is private", async () => {
    vi.spyOn(dnsCallback, "lookup").mockImplementation(((
      _host: string,
      _options: unknown,
      callback: (error: null, addresses: LookupAddress[]) => void,
    ) =>
      callback(null, [
        { address: "93.184.216.34", family: 4 },
        { address: "::ffff:10.0.0.1", family: 6 },
      ])) as never);
    await expect(
      new Promise((resolve, reject) =>
        guardedLookup("example.test", { all: true }, (error, addresses) =>
          error ? reject(error) : resolve(addresses),
        ),
      ),
    ).rejects.toThrow(/private\/loopback/);
  });
});
