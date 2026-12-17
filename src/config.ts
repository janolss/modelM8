import {
  DEFAULT_MAX_CONCURRENT_REQUESTS,
  DEFAULT_REQUEST_RETRIES,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from "./api/twoc8-client.js";

/**
 * A setting that stops the server. The message may quote the value; `setting` alone is safe to
 * print where values must not appear, as in `modelm8 doctor`.
 */
export class ConfigError extends Error {
  constructor(
    readonly setting: string,
    message: string,
  ) {
    super(message);
    this.name = "ConfigError";
  }
}

export type TransportMode = "stdio" | "http";
export type UnlockMode = "confirm_phrase" | "restart" | "open";

export interface AppConfig {
  baseUrl: string;
  apiKey: string;
  allowWrites: boolean;
  /** Separate gate for destructive model delete tools. */
  allowDeletes: boolean;
  /** Extra opt-in for delete_repository (also needs allowDeletes). */
  allowRepositoryDelete: boolean;
  /** Always direct since 3.0.0: models are written to the locked target repository. */
  writeMode: "direct";
  /** "env" when TWO_C8_WRITE_MODE=direct was set explicitly, "default" when unset. */
  writeModeSource: "env" | "default";
  transport: TransportMode;
  port: number;
  host: string;
  /**
   * When set, HTTP POST /mcp requires Authorization: Bearer <token>.
   * Strongly recommended whenever HOST is non-loopback (/mcp has no other auth).
   */
  httpAuthToken?: string;
  /**
   * Host header names accepted on HTTP (MCP_HTTP_ALLOWED_HOSTS). Empty: loopback HOST values get
   * the SDK's localhost check, other HOST values accept any Host header.
   */
  httpAllowedHosts: string[];
  /** Largest JSON body accepted on POST /mcp, in bytes (MCP_HTTP_MAX_BODY_BYTES). */
  httpMaxBodyBytes: number;
  knowledgeDir?: string;
  /** Require lock_write_repository (or auto-lock) before mutating repo calls. */
  requireLockBeforeWrite: boolean;
  /** After create_repository, lock scope to the new repo when unlocked. */
  autoLockOnCreate: boolean;
  unlockMode: UnlockMode;
  /** Operator phrase for unlockMode=confirm_phrase. Not shown in tool schemas. */
  unlockPhrase?: string;
  denyRepositoryIds: string[];
  allowUnknownRepositoryName?: boolean;
  denyRepositoryNames: string[];
  /** Limit for one 2c8 request in milliseconds (TWO_C8_REQUEST_TIMEOUT_MS). */
  requestTimeoutMs: number;
  /** Retries for 2c8 requests that only read (TWO_C8_REQUEST_RETRIES). */
  requestRetries: number;
  /** Cap on 2c8 requests in flight in this process (TWO_C8_MAX_CONCURRENT_REQUESTS). */
  maxConcurrentRequests: number;
}

function parseIntegerInRange(name: string, defaultValue: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return defaultValue;
  }
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(
      name,
      `Invalid ${name}: ${raw}. Use a whole number from ${min} to ${max}.`,
    );
  }
  return value;
}

function parseTimeoutMs(name: string, defaultValue: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return defaultValue;
  }
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1000 || value > 3_600_000) {
    throw new ConfigError(
      name,
      `Invalid ${name}: ${raw}. Use whole milliseconds from 1000 to 3600000.`,
    );
  }
  return value;
}

const TRUE_VALUES = ["1", "true", "yes", "on"];
const FALSE_VALUES = ["0", "false", "no", "off"];

/** Unset or empty gives the default; any value other than the listed ones stops the server. */
function parseBool(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return defaultValue;
  }
  const normalized = raw.toLowerCase();
  if (TRUE_VALUES.includes(normalized)) {
    return true;
  }
  if (FALSE_VALUES.includes(normalized)) {
    return false;
  }
  throw new ConfigError(name, `Invalid ${name}: ${raw}. Use true or false.`);
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new ConfigError(name, `Missing required environment variable: ${name}`);
  }
  return value;
}

function parseCsv(value: string | undefined): string[] {
  if (!value?.trim()) {
    return [];
  }
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseUnlockMode(value: string | undefined): UnlockMode {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return "confirm_phrase";
  }
  if (normalized === "restart" || normalized === "open" || normalized === "confirm_phrase") {
    return normalized;
  }
  throw new ConfigError(
    "TWO_C8_WRITE_UNLOCK_MODE",
    `Invalid TWO_C8_WRITE_UNLOCK_MODE: ${value?.trim()}. Use confirm_phrase, restart or open.`,
  );
}

function parseTransport(argv: string[]): TransportMode {
  const raw = process.env.MCP_TRANSPORT?.trim();
  const value = raw?.toLowerCase();
  if (value && value !== "stdio" && value !== "http") {
    throw new ConfigError("MCP_TRANSPORT", `Invalid MCP_TRANSPORT: ${raw}. Use stdio or http.`);
  }
  return argv.includes("--http") || value === "http" ? "http" : "stdio";
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * The API key travels in every request, so plain http is only for a 2c8 on this machine, or when
 * the operator says so with TWO_C8_ALLOW_INSECURE_BASE_URL=true.
 */
function parseBaseUrl(): string {
  const raw = requireEnv("TWO_C8_BASE_URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      "TWO_C8_BASE_URL",
      "Invalid TWO_C8_BASE_URL: not an absolute URL such as https://host/mt-backend.",
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError(
      "TWO_C8_BASE_URL",
      "Invalid TWO_C8_BASE_URL: remove the user name, password, query and fragment from the URL.",
    );
  }
  if (url.protocol === "http:") {
    if (!isLoopbackHostname(url.hostname) && !parseBool("TWO_C8_ALLOW_INSECURE_BASE_URL", false)) {
      throw new ConfigError(
        "TWO_C8_BASE_URL",
        `Invalid TWO_C8_BASE_URL: http is only allowed for localhost, and ${url.hostname} would receive the API key unencrypted. Use https, or set TWO_C8_ALLOW_INSECURE_BASE_URL=true.`,
      );
    }
  } else if (url.protocol !== "https:") {
    throw new ConfigError(
      "TWO_C8_BASE_URL",
      `Invalid TWO_C8_BASE_URL: ${url.protocol} is not supported. Use https.`,
    );
  }
  return raw.replace(/\/+$/, "");
}

/**
 * TWO_C8_WRITE_MODE is obsolete: modelM8 always writes to the locked target
 * repository. Unset or "direct" is accepted for older launch configurations;
 * any other value (such as the removed "draft") stops the server.
 */
function assertSupportedWriteMode(raw: string | undefined): "env" | "default" {
  const value = raw?.trim().toLowerCase();
  if (!value) {
    return "default";
  }
  if (value === "direct") {
    return "env";
  }
  if (value === "draft") {
    throw new ConfigError(
      "TWO_C8_WRITE_MODE",
      "TWO_C8_WRITE_MODE=draft was removed in modelM8 3.0.0: models are written to the locked target repository. Remove TWO_C8_WRITE_MODE.",
    );
  }
  throw new ConfigError(
    "TWO_C8_WRITE_MODE",
    `Invalid TWO_C8_WRITE_MODE: ${raw}. Remove TWO_C8_WRITE_MODE.`,
  );
}

export function loadConfig(argv: string[] = process.argv.slice(2)): AppConfig {
  const transport = parseTransport(argv);
  const baseUrl = parseBaseUrl();
  const apiKey = requireEnv("TWO_C8_API_KEY");
  const allowWrites = parseBool("TWO_C8_ALLOW_WRITES", false);
  const allowDeletes = parseBool("TWO_C8_ALLOW_DELETES", false);
  const allowRepositoryDelete = parseBool("TWO_C8_ALLOW_REPOSITORY_DELETE", false);
  const writeModeSource = assertSupportedWriteMode(process.env.TWO_C8_WRITE_MODE);
  const port = parseIntegerInRange("PORT", 3000, 1, 65_535);
  const host = process.env.HOST?.trim() || "127.0.0.1";
  const httpAuthToken = process.env.MCP_HTTP_AUTH_TOKEN?.trim() || undefined;
  const httpAllowedHosts = parseCsv(process.env.MCP_HTTP_ALLOWED_HOSTS);
  const httpMaxBodyBytes = parseIntegerInRange(
    "MCP_HTTP_MAX_BODY_BYTES",
    2_000_000,
    1_000,
    50_000_000,
  );
  const knowledgeDir = process.env.KNOWLEDGE_DIR?.trim() || undefined;
  // Default true when mutating tools may be on; explicit false still wins.
  const requireLockBeforeWrite = parseBool("TWO_C8_WRITE_REQUIRE_LOCK", true);
  const autoLockOnCreate = parseBool("TWO_C8_WRITE_AUTO_LOCK_ON_CREATE", true);
  const unlockMode = parseUnlockMode(process.env.TWO_C8_WRITE_UNLOCK_MODE);
  const unlockPhrase = process.env.TWO_C8_WRITE_UNLOCK_PHRASE?.trim() || undefined;
  const denyRepositoryIds = parseCsv(process.env.TWO_C8_WRITE_DENY_REPOSITORY_IDS);
  const denyRepositoryNames = parseCsv(process.env.TWO_C8_WRITE_DENY_REPOSITORY_NAMES);

  return {
    baseUrl,
    apiKey,
    allowWrites,
    allowDeletes,
    allowRepositoryDelete,
    writeMode: "direct",
    writeModeSource,
    transport,
    port,
    host,
    httpAuthToken,
    httpAllowedHosts,
    httpMaxBodyBytes,
    knowledgeDir,
    requireLockBeforeWrite,
    autoLockOnCreate,
    unlockMode,
    unlockPhrase,
    denyRepositoryIds,
    allowUnknownRepositoryName: parseBool("TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME", false),
    denyRepositoryNames,
    requestTimeoutMs: parseTimeoutMs("TWO_C8_REQUEST_TIMEOUT_MS", DEFAULT_REQUEST_TIMEOUT_MS),
    requestRetries: parseIntegerInRange("TWO_C8_REQUEST_RETRIES", DEFAULT_REQUEST_RETRIES, 0, 5),
    maxConcurrentRequests: parseIntegerInRange(
      "TWO_C8_MAX_CONCURRENT_REQUESTS",
      DEFAULT_MAX_CONCURRENT_REQUESTS,
      1,
      64,
    ),
  };
}
