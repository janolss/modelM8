import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { createWriteScopeFromConfig } from "../domain/write-scope.js";
import { getPackageMetadata } from "../package-metadata.js";
import { writeScopeReport } from "./scope-tools.js";

function config(env: Record<string, string>) {
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("TWO_C8_")) delete process.env[key];
    }
    Object.assign(process.env, {
      TWO_C8_BASE_URL: "https://secret-host.example/mt-backend",
      TWO_C8_API_KEY: "secret-api-key",
      TWO_C8_WRITE_UNLOCK_PHRASE: "secret-phrase",
      ...env,
    });
    return loadConfig([]);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
  }
}

describe("get_write_scope report", () => {
  it("reports the loaded write configuration and the process identity", () => {
    const cfg = config({ TWO_C8_ALLOW_WRITES: "true", TWO_C8_WRITE_MODE: "direct" });
    const writeScope = createWriteScopeFromConfig(cfg);
    writeScope.lock({ repositoryId: "repo-a", repositoryName: "A" });
    const report = writeScopeReport({ config: cfg, writeScope });
    expect(report).toMatchObject({
      locked: true,
      repositoryId: "repo-a",
      repositoryName: "A",
      config: {
        writeMode: "direct",
        writeModeSource: "env",
        allowWrites: true,
        allowDeletes: false,
        allowRepositoryDelete: false,
        requireLockBeforeWrite: true,
        unlockMode: "confirm_phrase",
      },
      instance: { modelm8Version: getPackageMetadata().version },
    });
    expect(report.instance.instanceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(report.instance.startedAt))).toBe(false);
  });

  it("says default when TWO_C8_WRITE_MODE is unset; writeMode is still direct", () => {
    const cfg = config({});
    const report = writeScopeReport({ config: cfg, writeScope: createWriteScopeFromConfig(cfg) });
    expect(report.config.writeMode).toBe("direct");
    expect(report.config.writeModeSource).toBe("default");
  });

  it("keeps one instanceId for the whole process", () => {
    const a = config({});
    const b = config({ TWO_C8_ALLOW_DELETES: "true" });
    const first = writeScopeReport({ config: a, writeScope: createWriteScopeFromConfig(a) });
    const second = writeScopeReport({ config: b, writeScope: createWriteScopeFromConfig(b) });
    expect(second.instance).toEqual(first.instance);
  });

  it("contains no base URL, API key or unlock phrase", () => {
    const cfg = config({ TWO_C8_ALLOW_WRITES: "true" });
    const text = JSON.stringify(
      writeScopeReport({ config: cfg, writeScope: createWriteScopeFromConfig(cfg) }),
    );
    for (const secret of ["secret-host", "secret-api-key", "secret-phrase"]) {
      expect(text).not.toContain(secret);
    }
  });
});
