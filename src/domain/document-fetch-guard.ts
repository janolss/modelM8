import dnsCallback, { type LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { realpath } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Agent } from "undici";

/** Cap download size before PDF/text parse (bytes). */
export const DOCUMENT_FETCH_MAX_BYTES = 5_000_000;
/** Abort hung HTTP fetches. */
export const DOCUMENT_FETCH_TIMEOUT_MS = 15_000;

/**
 * True when path is under one of the allowed root directories (after resolve).
 * Uses path.resolve; callers should prefer realpath when the path exists.
 */
export function isPathInsideRoots(filePath: string, allowedRoots: readonly string[]): boolean {
  if (!filePath || allowedRoots.length === 0) {
    return false;
  }
  const resolved = path.resolve(filePath);
  for (const root of allowedRoots) {
    if (!root?.trim()) continue;
    const rootResolved = path.resolve(root.trim());
    if (resolved === rootResolved || resolved.startsWith(`${rootResolved}${path.sep}`)) {
      return true;
    }
  }
  return false;
}

/** Convert file:// document-root values to filesystem paths for allowlisting. */
export function filesystemPathsFromDocumentRootValues(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const v = raw?.trim();
    if (!v) continue;
    if (/^file:/i.test(v)) {
      try {
        out.push(fileURLToPath(v.endsWith("/") ? v : `${v}/`));
      } catch {
        // skip unparsable
      }
      continue;
    }
    if (v.startsWith("/") || /^[A-Za-z]:[\\/]/.test(v)) {
      out.push(v);
    }
  }
  return out;
}

/**
 * The directories file:// reads may use: the repository's document roots (values as 2c8 stores
 * them) and TWO_C8_DOCUMENT_READ_ROOTS. get_document_content reads only under them, and
 * verify_document_links checks file existence only under them.
 */
export function allowedFileReadRoots(documentRootValues: readonly string[]): string[] {
  return [
    ...filesystemPathsFromDocumentRootValues(documentRootValues),
    ...parseDocumentReadRootsEnv(process.env.TWO_C8_DOCUMENT_READ_ROOTS),
  ];
}

export function parseDocumentReadRootsEnv(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Addresses a document URL must never reach: loopback, private, link-local, shared (CGNAT),
 * documentation, benchmarking, multicast and reserved networks. BlockList checks an IPv4-mapped
 * IPv6 address (::ffff:a.b.c.d, also in hex form) against the IPv4 rules. IPv6 forms that embed or
 * translate to an IPv4 address otherwise (IPv4-compatible, NAT64, 6to4, Teredo) are refused as a
 * whole, because the embedded address could be any of the above.
 */
const BLOCKED_ADDRESSES = (() => {
  const list = new net.BlockList();
  for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ] as const) {
    list.addSubnet(network, prefix, "ipv4");
  }
  for (const [network, prefix] of [
    ["::", 96],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 32],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
  ] as const) {
    list.addSubnet(network, prefix, "ipv6");
  }
  return list;
})();

/** True for any address a document fetch must not connect to (see BLOCKED_ADDRESSES). */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  const normalized = ip
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const family = net.isIP(normalized);
  if (family === 4) return BLOCKED_ADDRESSES.check(normalized, "ipv4");
  if (family === 6) return BLOCKED_ADDRESSES.check(normalized, "ipv6");
  return false;
}

export function isBlockedHostnameLiteral(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h === "metadata.google.internal") {
    return true;
  }
  if (net.isIP(h)) {
    return isPrivateOrLoopbackIp(h);
  }
  return false;
}

/** Resolve hostname and reject private/loopback targets (SSRF hardening). */
export async function assertHttpUrlSafeForFetch(urlString: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error("Invalid document URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Unsupported document URL scheme");
  }
  const host = url.hostname;
  if (isBlockedHostnameLiteral(host)) {
    throw new Error("Refusing to fetch private/loopback host");
  }
  if (!net.isIP(host)) {
    let addresses: string[];
    try {
      const lookup = await dns.lookup(host, { all: true, verbatim: true });
      addresses = lookup.map((a) => a.address);
    } catch {
      throw new Error("DNS lookup failed for document host");
    }
    for (const addr of addresses) {
      if (isPrivateOrLoopbackIp(addr)) {
        throw new Error("Refusing to fetch document host: resolves to private/loopback address");
      }
    }
  }
}

class DocumentFetchError extends Error {}

const PRIVATE_ADDRESS_REFUSED = "EMODELM8_PRIVATE_ADDRESS";

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * DNS lookup for document connections. It runs when the socket connects, so a name that resolved to
 * a public address during assertHttpUrlSafeForFetch and to a private one now (DNS rebinding) is
 * refused before any byte is sent.
 */
export function guardedLookup(
  hostname: string,
  options: dnsCallback.LookupOptions,
  callback: LookupCallback,
): void {
  dnsCallback.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, []);
      return;
    }
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((entry) => isPrivateOrLoopbackIp(entry.address))) {
      const refused: NodeJS.ErrnoException = new Error(
        "Refusing to fetch document host: resolves to private/loopback address",
      );
      refused.code = PRIVATE_ADDRESS_REFUSED;
      callback(refused, []);
      return;
    }
    if (options.all) {
      callback(null, list);
    } else {
      const [first] = list as [LookupAddress];
      callback(null, first.address, first.family);
    }
  });
}

let documentDispatcher: Agent | undefined;

/** One connection pool for document fetches, with the guarded lookup. */
function guardedDispatcher(): Agent {
  documentDispatcher ??= new Agent({ connect: { lookup: guardedLookup } });
  return documentDispatcher;
}

function refusedAtConnect(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if ((current as NodeJS.ErrnoException).code === PRIVATE_ADDRESS_REFUSED) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Fetch URL with timeout, no redirects, and hard byte cap.
 * Returns buffer or throws / returns structured refusal via Error message.
 */
export async function fetchDocumentBytes(
  urlString: string,
  options?: { maxBytes?: number; timeoutMs?: number },
): Promise<Buffer> {
  const maxBytes = options?.maxBytes ?? DOCUMENT_FETCH_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? DOCUMENT_FETCH_TIMEOUT_MS;
  await assertHttpUrlSafeForFetch(urlString);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(urlString, {
      signal: controller.signal,
      redirect: "error",
      headers: { Accept: "*/*" },
      // Node's fetch takes an undici dispatcher; the DOM RequestInit type does not list it.
      dispatcher: guardedDispatcher(),
    } as RequestInit);
    if (!res.ok) {
      throw new DocumentFetchError(`HTTP document fetch failed with status ${res.status}`);
    }
    const declared = res.headers.get("content-length");
    if (declared) {
      const n = Number(declared);
      if (Number.isFinite(n) && n > maxBytes) {
        throw new DocumentFetchError(
          `Refusing download: Content-Length ${n} exceeds ${maxBytes} bytes`,
        );
      }
    }
    if (!res.body) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) {
        throw new DocumentFetchError(
          `Refusing download: body ${buf.length} exceeds ${maxBytes} bytes`,
        );
      }
      return buf;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          throw new DocumentFetchError(
            `Refusing download: body exceeds ${maxBytes} bytes; stream cancellation failed`,
          );
        }
        throw new DocumentFetchError(`Refusing download: body exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
  } catch (error) {
    if (error instanceof DocumentFetchError) throw error;
    if (refusedAtConnect(error)) {
      throw new Error("Refusing to fetch document host: resolves to private/loopback address");
    }
    throw new Error(
      controller.signal.aborted ? "HTTP document fetch timed out" : "HTTP document fetch failed",
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The real path of filePath, or for a file that does not exist the real path of its nearest
 * existing parent with the rest appended. Roots are compared as real paths, so a missing file
 * under a root reached through a symlink (/var → /private/var) still counts as inside it.
 */
async function realpathOfNearestParent(filePath: string): Promise<string> {
  const missing: string[] = [];
  for (let current = filePath; ; ) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return filePath;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** Ensure file path is readable only under allowlisted roots (realpath when possible). */
export async function assertFilePathAllowed(
  filePath: string,
  allowedRoots: readonly string[],
): Promise<string> {
  if (allowedRoots.length === 0) {
    throw new Error(
      "file:// reads require an allowlist: configure repository document roots (file:///…) " +
        "or set TWO_C8_DOCUMENT_READ_ROOTS to comma-separated absolute directories.",
    );
  }
  const candidate = await realpathOfNearestParent(path.resolve(filePath));
  const normalizedRoots: string[] = [];
  for (const root of allowedRoots) {
    try {
      normalizedRoots.push(await realpath(path.resolve(root)));
    } catch {
      normalizedRoots.push(path.resolve(root));
    }
  }
  if (!isPathInsideRoots(candidate, normalizedRoots)) {
    throw new Error(
      `file:// path is outside allowed document roots: ${candidate}. ` +
        "Add a matching document root or TWO_C8_DOCUMENT_READ_ROOTS entry.",
    );
  }
  return candidate;
}

export function isNonLoopbackBindHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!h || h === "127.0.0.1" || h === "::1" || h === "localhost") {
    return false;
  }
  return true;
}
