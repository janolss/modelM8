import { crc32, deflateRawSync } from "node:zlib";

// 2000-01-01 00:00:00 in MS-DOS time, so equal inputs always give equal archives.
const DOS_TIME = 0;
const DOS_DATE = ((2000 - 1980) << 9) | (1 << 5) | 1;
const MAX_ENTRIES = 0xfffe;
const MAX_SIZE = 0xffffffff;

function header(size, fields) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  for (const [bytes, value] of fields) {
    if (bytes === 2) buffer.writeUInt16LE(value, offset);
    else buffer.writeUInt32LE(value >>> 0, offset);
    offset += bytes;
  }
  return buffer;
}

/**
 * Deterministic ZIP writer (no zip64). `entries` are in archive order:
 * { name, directory, data, executable }. Directory names end with "/".
 */
export function writeZip(entries) {
  if (entries.length > MAX_ENTRIES) throw new Error("Too many entries for a zip archive");
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = entry.directory ? Buffer.alloc(0) : entry.data;
    const deflated = raw.length ? deflateRawSync(raw, { level: 9 }) : raw;
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);
    if (raw.length > MAX_SIZE || offset > MAX_SIZE) throw new Error("Archive too large for zip");
    // Flag bit 11: file names are UTF-8.
    const local = header(30, [
      [4, 0x04034b50], [2, 20], [2, 0x0800], [2, method], [2, DOS_TIME], [2, DOS_DATE],
      [4, checksum], [4, body.length], [4, raw.length], [2, name.length], [2, 0],
    ]);
    chunks.push(local, name, body);
    const mode = entry.directory ? 0o040755 : entry.executable ? 0o100755 : 0o100644;
    central.push(
      header(46, [
        [4, 0x02014b50], [2, (3 << 8) | 20], [2, 20], [2, 0x0800], [2, method], [2, DOS_TIME],
        [2, DOS_DATE], [4, checksum], [4, body.length], [4, raw.length], [2, name.length],
        [2, 0], [2, 0], [2, 0], [2, 0], [4, ((mode << 16) | (entry.directory ? 0x10 : 0)) >>> 0],
        [4, offset],
      ]),
      name,
    );
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = header(22, [
    [4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length],
    [4, directory.length], [4, offset], [2, 0],
  ]);
  return Buffer.concat([...chunks, directory, end]);
}
