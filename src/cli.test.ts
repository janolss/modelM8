import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

it("runs version and offline diagnostics from an installed application", () => {
  const fixture = fs.mkdtempSync(path.join(root, ".cli-test-"));
  try {
    const app = path.join(fixture, "app");
    const cwd = path.join(fixture, "working");
    fs.mkdirSync(app);
    fs.mkdirSync(cwd);
    const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    metadata.version = "9.8.7";
    fs.writeFileSync(path.join(app, "package.json"), JSON.stringify(metadata));
    fs.symlinkSync(path.join(root, "node_modules"), path.join(app, "node_modules"), "junction");
    fs.cpSync(path.join(root, "knowledge"), path.join(app, "knowledge"), { recursive: true });
    execFileSync(
      process.execPath,
      [
        path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        "-p",
        root,
        "--outDir",
        path.join(app, "dist"),
      ],
      { cwd: root, stdio: "pipe" },
    );

    const entry = path.join(app, "dist", "index.js");
    const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [entry, ...args], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 5000,
      });

    const version = run(["--version"]);
    expect(version.status).toBe(0);
    expect(version.stdout).toBe("9.8.7\n");
    expect(version.stderr).toBe("");
    expect(run(["--version", "extra"]).status).toBe(1);

    const missing = run(["doctor"]);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("WARN dotenv");
    expect(missing.stdout).toContain("FAIL TWO_C8_BASE_URL is missing");
    expect(missing.stdout).toContain("FAIL TWO_C8_API_KEY is missing");
    expect(missing.stdout).toContain("OK methodology knowledge pack loaded");

    const secret = "secret-should-not-be-printed";
    fs.writeFileSync(
      path.join(cwd, ".env"),
      `TWO_C8_BASE_URL=https://example.invalid/mt-backend\nTWO_C8_API_KEY=${secret}\n`,
    );
    const healthy = run(["doctor"]);
    expect(healthy.status).toBe(0);
    expect(healthy.stdout).toContain("OK dotenv configuration loaded");
    expect(healthy.stdout).toContain("OK application configuration accepted");
    expect(healthy.stdout).not.toContain(secret);
    expect(healthy.stderr).toBe("");

    const production = run(["doctor"], { MODELM8_ENV: "production" });
    expect(production.status).toBe(1);
    expect(production.stdout).toContain("OK dotenv loading disabled for packaged production");
    expect(production.stdout).toContain("FAIL TWO_C8_BASE_URL is missing");
    expect(production.stdout).toContain("FAIL TWO_C8_API_KEY is missing");
    expect(production.stdout).not.toContain(secret);

    expect(run(["doctor"], { MODELM8_ENV: "invalid" }).status).toBe(1);

    const invalid = run(["doctor"], {
      KNOWLEDGE_DIR: path.join(cwd, "missing"),
      PORT: secret,
      DOTENV_CONFIG_DEBUG: "true",
    });
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toContain("FAIL application configuration invalid");
    expect(invalid.stdout).toContain("FAIL methodology knowledge pack");
    expect(invalid.stdout + invalid.stderr).not.toContain(secret);

    fs.rmSync(path.join(app, "knowledge", "object-types", "index.yaml"));
    expect(run(["doctor"]).stdout).toContain("FAIL methodology knowledge pack");
    expect(run(["doctor", "extra"]).status).toBe(1);

    fs.rmSync(path.join(cwd, ".env"));
    fs.mkdirSync(path.join(cwd, ".env"));
    expect(run(["doctor"]).stdout).toContain("FAIL dotenv configuration could not be read");
    metadata.engines.node = ">=999";
    fs.writeFileSync(path.join(app, "package.json"), JSON.stringify(metadata));
    const unsupported = run(["doctor"]);
    expect(unsupported.status).toBe(1);
    expect(unsupported.stdout).toContain("FAIL Node.js");
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 30000);
