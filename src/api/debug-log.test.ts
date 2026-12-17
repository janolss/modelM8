import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushDebugLog, TwoC8Client } from "./twoc8-client.js";

describe("MODELM8_DEBUG_LOG", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "modelm8-log-"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("masks an echoed API key and is private to the user", async () => {
    const file = path.join(dir, "debug.log");
    writeFileSync(file, "", { mode: 0o644 });
    vi.stubEnv("MODELM8_DEBUG_LOG", file);
    vi.stubGlobal(
      "fetch",
      async () => new Response("rejected key synthetic-key-123", { status: 401 }),
    );
    const client = new TwoC8Client("https://2c8.invalid", "synthetic-key-123");
    await expect(client.request({ path: "/api/v1/repositories" })).rejects.toThrow("401");
    await flushDebugLog();
    const written = readFileSync(file, "utf8");
    expect(written).toContain("rejected key [API key]");
    expect(written).not.toContain("synthetic-key-123");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
