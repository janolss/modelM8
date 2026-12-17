import {
  DEFAULT_MAX_CONCURRENT_REQUESTS,
  DEFAULT_REQUEST_RETRIES,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from "./api/twoc8-client.js";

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
    throw new Error(`Invalid ${name}: ${raw}. Use a whole number from ${min} to ${max}.`);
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
    throw new Error(`Invalid ${name}: ${raw}. Use whole milliseconds from 1000 to 3600000.`);
  }
  return value;
}

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === "") {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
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
  if (normalized === "restart" || normalized === "open" || normalized === "confirm_phrase") {
    return normalized;
  }
  return "confirm_phrase";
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
    throw new Error(
      "TWO_C8_WRITE_MODE=draft was removed in modelM8 3.0.0: models are written to the locked target repository. Remove TWO_C8_WRITE_MODE.",
    );
  }
  throw new Error(`Invalid TWO_C8_WRITE_MODE: ${raw}. Remove TWO_C8_WRITE_MODE.`);
}

export function loadConfig(argv: string[] = process.argv.slice(2)): AppConfig {
  const wantsHttp =
    argv.includes("--http") || process.env.MCP_TRANSPORT?.trim().toLowerCase() === "http";

  const baseUrl = requireEnv("TWO_C8_BASE_URL").replace(/\/+$/, "");
  const apiKey = requireEnv("TWO_C8_API_KEY");
  const allowWrites = parseBool(process.env.TWO_C8_ALLOW_WRITES, false);
  const allowDeletes = parseBool(process.env.TWO_C8_ALLOW_DELETES, false);
  const allowRepositoryDelete = parseBool(process.env.TWO_C8_ALLOW_REPOSITORY_DELETE, false);
  const writeModeSource = assertSupportedWriteMode(process.env.TWO_C8_WRITE_MODE);
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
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
  const requireLockBeforeWrite = parseBool(process.env.TWO_C8_WRITE_REQUIRE_LOCK, true);
  const autoLockOnCreate = parseBool(process.env.TWO_C8_WRITE_AUTO_LOCK_ON_CREATE, true);
  const unlockMode = parseUnlockMode(process.env.TWO_C8_WRITE_UNLOCK_MODE);
  const unlockPhrase = process.env.TWO_C8_WRITE_UNLOCK_PHRASE?.trim() || undefined;
  const denyRepositoryIds = parseCsv(process.env.TWO_C8_WRITE_DENY_REPOSITORY_IDS);
  const denyRepositoryNames = parseCsv(process.env.TWO_C8_WRITE_DENY_REPOSITORY_NAMES);

  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }

  return {
    baseUrl,
    apiKey,
    allowWrites,
    allowDeletes,
    allowRepositoryDelete,
    writeMode: "direct",
    writeModeSource,
    transport: wantsHttp ? "http" : "stdio",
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
    allowUnknownRepositoryName: parseBool(
      process.env.TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME,
      false,
    ),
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
