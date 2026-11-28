import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const archive = process.env.MODELM8_PACKAGE_ARCHIVE;
const runtimeLock = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../scripts/node-runtime-lock.json", import.meta.url)),
    "utf8",
  ),
);
const jaineCompatibility = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../scripts/jaine-compatibility.json", import.meta.url)),
    "utf8",
  ),
);

it.skipIf(!archive)(
  "runs the packaged server without a globally installed Node.js",
  async () => {
    if (!archive) {
      throw new Error("MODELM8_PACKAGE_ARCHIVE is required");
    }
    const checksum = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
    expect(fs.readFileSync(`${archive}.sha256`, "utf8")).toBe(
      `${checksum}  ${path.basename(archive)}\n`,
    );
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-package-test-"));
    try {
      execFileSync("tar", ["-xzf", archive, "-C", temp]);
      const root = path.join(temp, "modelm8");
      const app = path.join(root, "app");
      const cwd = path.join(temp, "working");
      const emptyPath = path.join(temp, "empty-path");
      fs.mkdirSync(path.join(cwd, "knowledge"), { recursive: true });
      fs.mkdirSync(emptyPath);
      const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
      expect(manifest).toMatchObject({
        name: "modelM8",
        build: process.env.MODELM8_BUILD ?? "local",
        target: "macos-arm64",
        runtime: { name: "node", version: runtimeLock.version, sha256: runtimeLock.sha256 },
        compatibility: jaineCompatibility,
      });
      const bundledVersion = execFileSync(path.join(root, "runtime", "node"), ["--version"], {
        env: { PATH: emptyPath },
        encoding: "utf8",
      }).trim();
      expect(bundledVersion).toBe(`v${manifest.runtime.version}`);
      execFileSync(
        path.join(root, "runtime", "node"),
        [
          "--input-type=module",
          "-e",
          "import { createCanvas } from '@napi-rs/canvas'; if (!createCanvas(1, 1).toBuffer('image/png').length) process.exit(1); await import('pdf-parse');",
        ],
        { cwd: app, env: { PATH: emptyPath } },
      );
      expect(fs.existsSync(path.join(app, ".env"))).toBe(false);
      expect(fs.existsSync(path.join(app, "node_modules", "typescript"))).toBe(false);
      expect(fs.existsSync(path.join(root, "runtime", "LICENSE"))).toBe(true);

      const transport = new StdioClientTransport({
        command: path.join(root, "bin", "modelm8"),
        cwd,
        env: {
          PATH: emptyPath,
          TWO_C8_BASE_URL: "https://example.invalid/mt-backend",
          TWO_C8_API_KEY: "test-key",
        },
        stderr: "pipe",
      });
      const client = new Client({ name: "modelm8-package-test", version: "1.0.0" });
      const errors: Error[] = [];
      client.onerror = (error) => errors.push(error);
      try {
        await client.connect(transport, { timeout: 5000 });
        expect(client.getServerVersion()).toMatchObject({
          name: "modelM8",
          version: manifest.version,
        });
        expect(await client.listTools(undefined, { timeout: 5000 })).toMatchObject({
          tools: expect.arrayContaining([expect.objectContaining({ name: "list_repositories" })]),
        });
        const resource = await client.readResource(
          { uri: "methodology://object-types/index" },
          { timeout: 5000 },
        );
        expect(resource).toMatchObject({
          contents: [
            {
              text: fs.readFileSync(
                path.join(app, "knowledge", "object-types", "index.yaml"),
                "utf8",
              ),
            },
          ],
        });
      } finally {
        await client.close();
      }
      expect(errors).toEqual([]);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  },
  30000,
);

it.skipIf(
  process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    process.versions.node !== runtimeLock.version,
)("rejects a Node archive whose checksum differs from the lock", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-bad-runtime-"));
  try {
    const badArchive = path.join(temp, "node.tar.xz");
    const output = path.join(temp, "modelm8.tar.gz");
    fs.writeFileSync(badArchive, "invalid archive");
    const script = fileURLToPath(new URL("../scripts/package-macos-arm64.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, output], {
      encoding: "utf8",
      env: { ...process.env, MODELM8_NODE_ARCHIVE: badArchive },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Node.js archive checksum mismatch");
    expect(fs.existsSync(output)).toBe(false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

it.skipIf(
  !archive ||
    process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    process.versions.node !== runtimeLock.version,
)("does not overwrite an existing package", () => {
  if (!archive) {
    throw new Error("MODELM8_PACKAGE_ARCHIVE is required");
  }
  const script = new URL("../scripts/package-macos-arm64.mjs", import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(script), archive], {
    encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Output archive or checksum already exists");
});

it("rejects an untested JAIne revision", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-jaine-revision-test-"));
  try {
    execFileSync("git", ["init", "--quiet", temp]);
    execFileSync("git", [
      "-C",
      temp,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "test",
    ]);
    const script = fileURLToPath(
      new URL("../scripts/test-jaine-compatibility.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, path.join(temp, "unused.tar.gz"), temp], {
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("JAIne revision mismatch");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
