/**
 * A reader for the zip files that 2c8 keeps in a configuration (`exportdata`). It reads
 * stored and deflated entries and nothing else, never touches the disk, and refuses a file
 * that is larger than the limits say, so a damaged or hostile file cannot fill the memory.
 */
import { inflateRawSync } from "node:zlib";

export type ZipLimits = { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number };

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 1000,
  maxEntryBytes: 5 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
};

const END_OF_DIRECTORY = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;

function endOfDirectory(zip: Buffer): number {
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  for (let at = zip.length - 22; at >= lowest; at--) {
    if (zip.readUInt32LE(at) === END_OF_DIRECTORY) return at;
  }
  throw new Error("not a zip file");
}

/** The files of the zip by name; the entries that are folders are left out. */
export function readZip(zip: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Map<string, Buffer> {
  if (zip.length < 22) throw new Error("not a zip file");
  const end = endOfDirectory(zip);
  const count = zip.readUInt16LE(end + 10);
  if (count > limits.maxEntries) throw new Error("the zip file has too many entries");
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL_ENTRY) {
      throw new Error("the zip file is damaged");
    }
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (size > limits.maxEntryBytes) throw new Error(`the zip entry ${name} is too large`);
    total += size;
    if (total > limits.maxTotalBytes) throw new Error("the zip file is too large");
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL_ENTRY) {
      throw new Error("the zip file is damaged");
    }
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + compressed > zip.length) throw new Error("the zip file is damaged");
    const data = zip.subarray(start, start + compressed);
    if (method === 0) {
      files.set(name, Buffer.from(data));
    } else if (method === 8) {
      files.set(name, inflateRawSync(data, { maxOutputLength: limits.maxEntryBytes }));
    } else {
      throw new Error(`the zip entry ${name} uses an unsupported compression`);
    }
  }
  return files;
}
