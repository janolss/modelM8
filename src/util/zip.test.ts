import { describe, expect, it } from "vitest";
import { makeZip } from "../test-support/zip.js";
import { readZip } from "./zip.js";

describe("readZip", () => {
  it("reads stored and deflated entries and leaves folders out", () => {
    const zip = makeZip({ "a/": "", "a/one.xml": "<one/>", "two.txt": "två".repeat(50) }, [
      "two.txt",
    ]);
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(["a/one.xml", "two.txt"]);
    expect(files.get("a/one.xml")?.toString()).toBe("<one/>");
    expect(files.get("two.txt")?.toString()).toBe("två".repeat(50));
  });

  it("refuses what is not a zip file, what is damaged and what is too large", () => {
    expect(() => readZip(Buffer.from("not a zip file at all, really"))).toThrow(/not a zip/);
    const zip = makeZip({ "x.txt": "hello" });
    expect(() => readZip(zip.subarray(0, zip.length - 30))).toThrow();
    expect(() => readZip(zip, { maxEntries: 10, maxEntryBytes: 3, maxTotalBytes: 100 })).toThrow(
      /too large/,
    );
    expect(() => readZip(zip, { maxEntries: 0, maxEntryBytes: 100, maxTotalBytes: 100 })).toThrow(
      /too many/,
    );
  });
});
