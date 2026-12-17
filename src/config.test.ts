import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const ORIGINAL = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, ORIGINAL);
});

function withBaseEnv() {
  process.env.TWO_C8_BASE_URL = "https://example.com/mt-backend/";
  process.env.TWO_C8_API_KEY = "test-key";
  delete process.env.TWO_C8_ALLOW_WRITES;
  delete process.env.TWO_C8_ALLOW_DELETES;
  delete process.env.TWO_C8_ALLOW_REPOSITORY_DELETE;
  delete process.env.TWO_C8_WRITE_MODE;
  delete process.env.TWO_C8_WRITE_REQUIRE_LOCK;
  delete process.env.TWO_C8_WRITE_AUTO_LOCK_ON_CREATE;
  delete process.env.TWO_C8_WRITE_UNLOCK_MODE;
  delete process.env.TWO_C8_WRITE_UNLOCK_PHRASE;
  delete process.env.TWO_C8_WRITE_DENY_REPOSITORY_IDS;
  delete process.env.TWO_C8_WRITE_DENY_REPOSITORY_NAMES;
  delete process.env.TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME;
  delete process.env.MCP_TRANSPORT;
  delete process.env.PORT;
  delete process.env.HOST;
  delete process.env.MCP_HTTP_AUTH_TOKEN;
  delete process.env.TWO_C8_DOCUMENT_READ_ROOTS;
  delete process.env.TWO_C8_REQUEST_TIMEOUT_MS;
  delete process.env.MCP_HTTP_ALLOWED_HOSTS;
  delete process.env.MCP_HTTP_MAX_BODY_BYTES;
  delete process.env.TWO_C8_REQUEST_RETRIES;
  delete process.env.TWO_C8_MAX_CONCURRENT_REQUESTS;
  delete process.env.TWO_C8_ALLOW_INSECURE_BASE_URL;
}

describe("loadConfig", () => {
  it("loads defaults and strips trailing slash from baseUrl", () => {
    withBaseEnv();
    const cfg = loadConfig([]);
    expect(cfg.baseUrl).toBe("https://example.com/mt-backend");
    expect(cfg.allowWrites).toBe(false);
    expect(cfg.allowDeletes).toBe(false);
    expect(cfg.allowRepositoryDelete).toBe(false);
    expect(cfg.transport).toBe("stdio");
    expect(cfg.port).toBe(3000);
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.httpAuthToken).toBeUndefined();
  });

  it("accepts TWO_C8_WRITE_MODE unset or direct, and refuses draft or other values", () => {
    withBaseEnv();
    expect(() => loadConfig([])).not.toThrow();
    process.env.TWO_C8_WRITE_MODE = " Direct ";
    expect(() => loadConfig([])).not.toThrow();
    process.env.TWO_C8_WRITE_MODE = "draft";
    expect(() => loadConfig([])).toThrow(/draft was removed in modelM8 3\.0\.0/);
    process.env.TWO_C8_WRITE_MODE = "sandbox";
    expect(() => loadConfig([])).toThrow(/Invalid TWO_C8_WRITE_MODE/);
  });

  it("loads MCP_HTTP_AUTH_TOKEN", () => {
    withBaseEnv();
    process.env.MCP_HTTP_AUTH_TOKEN = " secret-token ";
    const cfg = loadConfig(["--http"]);
    expect(cfg.httpAuthToken).toBe("secret-token");
  });

  it("enables http via --http and bool env flags", () => {
    withBaseEnv();
    process.env.TWO_C8_ALLOW_WRITES = "true";
    process.env.TWO_C8_ALLOW_DELETES = "1";
    const cfg = loadConfig(["--http"]);
    expect(cfg.transport).toBe("http");
    expect(cfg.allowWrites).toBe(true);
    expect(cfg.allowDeletes).toBe(true);
    expect(cfg.requireLockBeforeWrite).toBe(true);
    expect(cfg.autoLockOnCreate).toBe(true);
    expect(cfg.unlockMode).toBe("confirm_phrase");
  });

  it("parses write-scope policy env", () => {
    withBaseEnv();
    process.env.TWO_C8_WRITE_REQUIRE_LOCK = "false";
    process.env.TWO_C8_WRITE_AUTO_LOCK_ON_CREATE = "0";
    process.env.TWO_C8_WRITE_UNLOCK_MODE = "restart";
    process.env.TWO_C8_WRITE_UNLOCK_PHRASE = "SECRET";
    process.env.TWO_C8_WRITE_DENY_REPOSITORY_IDS = "id-a, id-b";
    process.env.TWO_C8_WRITE_DENY_REPOSITORY_NAMES = "Inera IMS, Lättkrängt IMS";
    const cfg = loadConfig([]);
    expect(cfg.requireLockBeforeWrite).toBe(false);
    expect(cfg.autoLockOnCreate).toBe(false);
    expect(cfg.unlockMode).toBe("restart");
    expect(cfg.unlockPhrase).toBe("SECRET");
    expect(cfg.denyRepositoryIds).toEqual(["id-a", "id-b"]);
    expect(cfg.denyRepositoryNames).toEqual(["Inera IMS", "Lättkrängt IMS"]);
  });

  it("throws when required env is missing", () => {
    delete process.env.TWO_C8_BASE_URL;
    delete process.env.TWO_C8_API_KEY;
    expect(() => loadConfig([])).toThrow(/TWO_C8_BASE_URL/);
  });

  it("reads TWO_C8_REQUEST_TIMEOUT_MS and refuses values that are not whole milliseconds in range", () => {
    withBaseEnv();
    expect(loadConfig([]).requestTimeoutMs).toBe(60_000);
    process.env.TWO_C8_REQUEST_TIMEOUT_MS = "15000";
    expect(loadConfig([]).requestTimeoutMs).toBe(15_000);
    for (const value of ["15s", "999", "3600001", "1.5", "-1"]) {
      process.env.TWO_C8_REQUEST_TIMEOUT_MS = value;
      expect(() => loadConfig([]), value).toThrow(/Invalid TWO_C8_REQUEST_TIMEOUT_MS/);
    }
  });

  it("reads the HTTP Host list and body limit", () => {
    withBaseEnv();
    expect(loadConfig([])).toMatchObject({ httpAllowedHosts: [], httpMaxBodyBytes: 2_000_000 });
    process.env.MCP_HTTP_ALLOWED_HOSTS = "mcp.example, modelm8.internal";
    process.env.MCP_HTTP_MAX_BODY_BYTES = "5000000";
    expect(loadConfig([])).toMatchObject({
      httpAllowedHosts: ["mcp.example", "modelm8.internal"],
      httpMaxBodyBytes: 5_000_000,
    });
    for (const value of ["2mb", "999", "50000001"]) {
      process.env.MCP_HTTP_MAX_BODY_BYTES = value;
      expect(() => loadConfig([]), value).toThrow(/Invalid MCP_HTTP_MAX_BODY_BYTES/);
    }
  });

  it("reads retries and the cap on requests in flight", () => {
    withBaseEnv();
    expect(loadConfig([])).toMatchObject({ requestRetries: 2, maxConcurrentRequests: 8 });
    process.env.TWO_C8_REQUEST_RETRIES = "0";
    process.env.TWO_C8_MAX_CONCURRENT_REQUESTS = "16";
    expect(loadConfig([])).toMatchObject({ requestRetries: 0, maxConcurrentRequests: 16 });
    process.env.TWO_C8_REQUEST_RETRIES = "6";
    expect(() => loadConfig([])).toThrow(/Invalid TWO_C8_REQUEST_RETRIES/);
    process.env.TWO_C8_REQUEST_RETRIES = "1";
    process.env.TWO_C8_MAX_CONCURRENT_REQUESTS = "0";
    expect(() => loadConfig([])).toThrow(/Invalid TWO_C8_MAX_CONCURRENT_REQUESTS/);
  });

  it.each([
    "TWO_C8_ALLOW_WRITES",
    "TWO_C8_ALLOW_DELETES",
    "TWO_C8_ALLOW_REPOSITORY_DELETE",
    "TWO_C8_WRITE_REQUIRE_LOCK",
    "TWO_C8_WRITE_AUTO_LOCK_ON_CREATE",
    "TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME",
  ])("stops on a %s value that is neither true nor false", (name) => {
    withBaseEnv();
    process.env[name] = "ture";
    expect(() => loadConfig([])).toThrow(new RegExp(`Invalid ${name}: ture`));
    process.env[name] = " Yes ";
    expect(() => loadConfig([])).not.toThrow();
    process.env[name] = "";
    expect(() => loadConfig([])).not.toThrow();
  });

  it("stops on an unknown unlock mode or transport", () => {
    withBaseEnv();
    process.env.TWO_C8_WRITE_UNLOCK_MODE = "never";
    expect(() => loadConfig([])).toThrow(/Invalid TWO_C8_WRITE_UNLOCK_MODE: never/);
    process.env.TWO_C8_WRITE_UNLOCK_MODE = "Restart";
    expect(loadConfig([]).unlockMode).toBe("restart");
    process.env.MCP_TRANSPORT = "htp";
    expect(() => loadConfig([])).toThrow(/Invalid MCP_TRANSPORT: htp/);
    process.env.MCP_TRANSPORT = "stdio";
    expect(loadConfig(["--http"]).transport).toBe("http");
  });

  it.each(["0", "65536", "3000abc", "30.5", "-1", "port"])("stops on PORT=%s", (port) => {
    withBaseEnv();
    process.env.PORT = port;
    expect(() => loadConfig([])).toThrow(/Invalid PORT/);
  });

  it("accepts PORT 1 to 65535", () => {
    withBaseEnv();
    process.env.PORT = "65535";
    expect(loadConfig([]).port).toBe(65535);
  });

  it("requires https for a 2c8 that is not on this machine", () => {
    withBaseEnv();
    process.env.TWO_C8_BASE_URL = "http://2c8.example.com/mt-backend";
    expect(() => loadConfig([])).toThrow(/http is only allowed for localhost/);
    process.env.TWO_C8_ALLOW_INSECURE_BASE_URL = "true";
    expect(loadConfig([]).baseUrl).toBe("http://2c8.example.com/mt-backend");
    delete process.env.TWO_C8_ALLOW_INSECURE_BASE_URL;
    for (const local of ["http://localhost:8080/x", "http://127.0.0.1:9/x", "http://[::1]:9/x"]) {
      process.env.TWO_C8_BASE_URL = local;
      expect(loadConfig([]).baseUrl).toBe(local);
    }
    process.env.TWO_C8_BASE_URL = "ftp://2c8.example.com/";
    expect(() => loadConfig([])).toThrow(/ftp: is not supported/);
    process.env.TWO_C8_BASE_URL = "2c8.example.com/mt-backend";
    expect(() => loadConfig([])).toThrow(/not an absolute URL/);
    process.env.TWO_C8_BASE_URL = "https://user:s3cret@2c8.example.com/";
    expect(() => loadConfig([])).toThrow(/remove the user name, password, query and fragment/);
    expect(() => loadConfig([])).not.toThrow(/s3cret/);
    process.env.TWO_C8_BASE_URL = "https://2c8.example.com/mt-backend?token=s3cret";
    expect(() => loadConfig([])).toThrow(/query and fragment/);
    expect(() => loadConfig([])).not.toThrow(/s3cret/);
  });
});
