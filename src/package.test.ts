import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { validateJaineCompatibility } from "../scripts/jaine-compatibility.mjs";
import { writeZip } from "../scripts/zip-writer.mjs";
import {
  checkPackagedWrites,
  packagedLaunch,
} from "./test-support/packaged-write-check.js";

const archive = process.env.MODELM8_PACKAGE_ARCHIVE;
const packageVersion = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../package.json", import.meta.url)),
    "utf8",
  ),
).version;
const target =
  process.platform === "darwin" && process.arch === "arm64"
    ? "macos-arm64"
    : process.platform === "linux" && process.arch === "x64"
      ? "linux-x64"
      : process.platform === "win32" && process.arch === "x64"
        ? "windows-x64"
        : undefined;
const runtimeLock = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL("../scripts/node-runtime-lock.json", import.meta.url),
    ),
    "utf8",
  ),
);
const jaineCompatibility = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL("../scripts/jaine-compatibility.json", import.meta.url),
    ),
    "utf8",
  ),
);

it("validates additional exact JAIne versions and revisions without changing the primary entry", () => {
  const primary = { jaine: "=0.3.0", jaineRevision: "a".repeat(40) };
  const additional = { jaine: "=0.3.1", jaineRevision: "b".repeat(40) };
  expect(validateJaineCompatibility(primary)).toEqual(primary);
  expect(
    validateJaineCompatibility({ ...primary, additionalJaine: [additional] }),
  ).toEqual({
    ...primary,
    additionalJaine: [additional],
  });
  for (const invalid of [
    null,
    [{ ...additional, jaine: ">=0.3.1" }],
    [{ ...additional, jaineRevision: "bad" }],
    [primary],
    [{ ...additional, jaineRevision: primary.jaineRevision }],
    [{}],
  ]) {
    expect(() =>
      validateJaineCompatibility({ ...primary, additionalJaine: invalid }),
    ).toThrow();
  }
});

it.skipIf(!archive)(
  "runs the packaged server without a globally installed Node.js",
  async () => {
    if (!archive) {
      throw new Error("MODELM8_PACKAGE_ARCHIVE is required");
    }
    if (!target) throw new Error("Unsupported package test platform");
    const checksum = createHash("sha256")
      .update(fs.readFileSync(archive))
      .digest("hex");
    expect(fs.readFileSync(`${archive}.sha256`, "utf8")).toBe(
      `${checksum}  ${path.basename(archive)}\n`,
    );
    const temp = fs.mkdtempSync(
      path.join(os.tmpdir(), "modelm8-package-test-"),
    );
    try {
      if (archive.endsWith(".zip")) {
        // bsdtar from Windows reads zip archives; GNU tar from Git Bash does not.
        const tar = path.join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "tar.exe",
        );
        execFileSync(tar, ["-xf", archive, "-C", temp]);
      } else {
        execFileSync("tar", ["-xzf", archive, "-C", temp]);
      }
      const root = path.join(temp, "modelm8");
      const app = path.join(root, "app");
      const cwd = path.join(temp, "working");
      const emptyPath = path.join(temp, "empty-path");
      const launch = packagedLaunch(path.join(temp, "modelm8"), emptyPath);
      const nodeName = process.platform === "win32" ? "node.exe" : "node";
      const baseEnv = launch.env;
      fs.mkdirSync(path.join(cwd, "knowledge"), { recursive: true });
      fs.mkdirSync(emptyPath);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "manifest.json"), "utf8"),
      );
      expect(manifest).toMatchObject({
        name: "modelM8",
        version: packageVersion,
        build: process.env.MODELM8_BUILD ?? "local",
        target,
        runtime: {
          name: "node",
          version: runtimeLock.version,
          sha256:
            target === "macos-arm64"
              ? runtimeLock.sha256
              : runtimeLock.additionalTargets[target],
        },
        compatibility: jaineCompatibility,
      });
      const bundledVersion = execFileSync(
        path.join(root, "runtime", nodeName),
        ["--version"],
        {
          env: baseEnv,
          encoding: "utf8",
        },
      ).trim();
      expect(bundledVersion).toBe(`v${manifest.runtime.version}`);
      execFileSync(
        path.join(root, "runtime", nodeName),
        [
          "--input-type=module",
          "-e",
          "import { createCanvas } from '@napi-rs/canvas'; if (!createCanvas(1, 1).toBuffer('image/png').length) process.exit(1); await import('pdf-parse');",
        ],
        { cwd: app, env: baseEnv },
      );
      expect(fs.existsSync(path.join(app, ".env"))).toBe(false);
      expect(fs.existsSync(path.join(app, "node_modules", "typescript"))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(app, "dist", "test-support"))).toBe(false);
      expect(
        fs.existsSync(path.join(app, "dist", "packaged-write-check.js")),
      ).toBe(false);
      expect(fs.existsSync(path.join(root, "runtime", "LICENSE"))).toBe(true);
      if (target === "windows-x64") {
        expect(fs.existsSync(path.join(root, "bin", "modelm8.cmd"))).toBe(true);
        expect(manifest.launch).toEqual({
          program: "runtime/node.exe",
          args: ["app/dist/index.js"],
          env: { MODELM8_ENV: "production" },
        });
      }

      const command = launch.command;
      const secret = "packaged-dotenv-secret";
      fs.writeFileSync(
        path.join(cwd, ".env"),
        `TWO_C8_BASE_URL=https://example.invalid/mt-backend\nTWO_C8_API_KEY=${secret}\n`,
      );
      const version = spawnSync(command, [...launch.args, "--version"], {
        cwd,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(version.status).toBe(0);
      expect(version.stdout).toBe(`${manifest.version}\n`);
      expect(version.stderr).toBe("");
      const dotenvIgnored = spawnSync(command, [...launch.args, "doctor"], {
        cwd,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(dotenvIgnored.status).toBe(1);
      expect(dotenvIgnored.stdout).toContain(
        "OK dotenv loading disabled for packaged production",
      );
      expect(dotenvIgnored.stdout).toContain("FAIL TWO_C8_BASE_URL is missing");
      expect(dotenvIgnored.stdout).toContain("FAIL TWO_C8_API_KEY is missing");
      expect(dotenvIgnored.stdout).not.toContain(secret);
      expect(dotenvIgnored.stderr).toBe("");
      const doctor = spawnSync(command, [...launch.args, "doctor"], {
        cwd,
        env: {
          ...baseEnv,
          TWO_C8_BASE_URL: "https://example.invalid/mt-backend",
          TWO_C8_API_KEY: "test-key",
        },
        encoding: "utf8",
      });
      expect(doctor.status).toBe(0);
      expect(doctor.stdout).toContain("OK methodology knowledge pack loaded");
      expect(doctor.stderr).toBe("");

      let backendRequests = 0;
      const backend = http.createServer((_req, res) => {
        backendRequests++;
        res.writeHead(500).end();
      });
      await new Promise<void>((resolve, reject) => {
        backend.once("error", reject);
        backend.listen(0, "127.0.0.1", resolve);
      });
      const address = backend.address();
      if (!address || typeof address === "string")
        throw new Error("Missing backend address");
      const backendUrl = `http://127.0.0.1:${address.port}/synthetic`;
      const transport = new StdioClientTransport({
        command: launch.command,
        args: launch.args,
        cwd,
        env: {
          ...baseEnv,
          TWO_C8_BASE_URL: backendUrl,
          TWO_C8_API_KEY: "test-key",
        },
        stderr: "pipe",
      });
      const client = new Client({
        name: "modelm8-package-test",
        version: "1.0.0",
      });
      const errors: Error[] = [];
      client.onerror = (error) => errors.push(error);
      try {
        await client.connect(transport, { timeout: 5000 });
        expect(client.getServerVersion()).toMatchObject({
          name: "modelM8",
          version: manifest.version,
        });
        const diagnostics = await client.readResource(
          { uri: "modelm8://diagnostics/capabilities" },
          { timeout: 5000 },
        );
        expect(diagnostics.contents).toHaveLength(1);
        expect(diagnostics.contents[0]).toMatchObject({
          uri: "modelm8://diagnostics/capabilities",
          mimeType: "application/json",
        });
        const capability = JSON.parse(diagnostics.contents[0].text as string);
        expect(capability).toEqual({
          schemaVersion: 1,
          server: { name: "modelM8", version: manifest.version },
          diagnostics: {
            offlineDoctor: { interface: "cli", default: true },
            backendCheck: { interface: "cli", optIn: true, method: "GET" },
            mcpBackendCheck: false,
          },
          backendRedirects: {
            scope: ["2c8-api-client", "cli-backend-check"],
            fetchMode: "manual",
            response: "reject-3xx",
          },
        });
        expect(JSON.stringify(diagnostics)).not.toContain("test-key");
        expect(JSON.stringify(diagnostics)).not.toContain(backendUrl);
        expect(backendRequests).toBe(0);
        expect(
          await client.listTools(undefined, { timeout: 5000 }),
        ).toMatchObject({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: "list_repositories" }),
          ]),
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
        backend.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          backend.close((error) => (error ? reject(error) : resolve())),
        );
      }
      expect(errors).toEqual([]);
      await checkPackagedWrites(launch, cwd);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  },
  30000,
);

it.skipIf(!target || process.versions.node !== runtimeLock.version)(
  "rejects a Node archive whose checksum differs from the lock",
  () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-bad-runtime-"));
    try {
      const badArchive = path.join(temp, "node.tar.xz");
      const output = path.join(
        temp,
        target === "windows-x64" ? "modelm8.zip" : "modelm8.tar.gz",
      );
      fs.writeFileSync(badArchive, "invalid archive");
      const script = fileURLToPath(
        new URL(`../scripts/package-${target}.mjs`, import.meta.url),
      );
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
  },
);

it.skipIf(!archive || !target || process.versions.node !== runtimeLock.version)(
  "does not overwrite an existing package",
  () => {
    if (!archive) {
      throw new Error("MODELM8_PACKAGE_ARCHIVE is required");
    }
    const script = new URL(`../scripts/package-${target}.mjs`, import.meta.url);
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(script), archive],
      {
        encoding: "utf8",
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "Output archive or checksum already exists",
    );
  },
);

it.skipIf(process.platform !== "darwin" || process.arch !== "arm64")(
  "rejects Linux packaging on macOS",
  () => {
    const script = fileURLToPath(
      new URL("../scripts/package-linux-x64.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, "unused.tar.gz"], {
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("requires a native linux x64");
  },
);

it.skipIf(process.platform === "win32" && process.arch === "x64")(
  "rejects Windows packaging elsewhere",
  () => {
    const script = fileURLToPath(
      new URL("../scripts/package-windows-x64.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, "unused.zip"], {
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("requires a native win32 x64");
  },
);

it("writes deterministic zip archives that standard tools can read", () => {
  const entries = [
    { name: "modelm8/", directory: true },
    {
      name: "modelm8/readme.txt",
      directory: false,
      data: Buffer.from("hello ".repeat(50)),
    },
    { name: "modelm8/bin/", directory: true },
    {
      name: "modelm8/bin/run.cmd",
      directory: false,
      data: Buffer.from("@echo off\r\n"),
      executable: true,
    },
    { name: "modelm8/empty", directory: false, data: Buffer.alloc(0) },
  ];
  const first = writeZip(entries);
  expect(writeZip(entries).equals(first)).toBe(true);
  expect(first.readUInt32LE(0)).toBe(0x04034b50);
  expect(first.readUInt32LE(first.length - 22)).toBe(0x06054b50);
  expect(first.readUInt16LE(first.length - 22 + 10)).toBe(entries.length);
});

it.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "rejects macOS packaging on Linux",
  () => {
    const script = fileURLToPath(
      new URL("../scripts/package-macos-arm64.mjs", import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, "unused.tar.gz"], {
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("requires a native darwin arm64");
  },
);

it("rejects an untested JAIne revision", () => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "modelm8-jaine-revision-test-"),
  );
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
    const result = spawnSync(
      process.execPath,
      [script, path.join(temp, "unused.tar.gz"), temp],
      {
        encoding: "utf8",
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("JAIne revision mismatch");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// The fixture mocks `cargo` with a shell script and spoofs the platform; the real
// scripts/test-jaine-compatibility.mjs runs against a real JAIne checkout in the Windows CI job.
it.skipIf(process.platform === "win32")(
  "tests each declared revision and enforces platform-specific JAIne verification",
  () => {
    const temp = fs.mkdtempSync(
      path.join(os.tmpdir(), "modelm8-jaine-versions-test-"),
    );
    try {
      const checkout = path.join(temp, "jaine");
      const agent = path.join(checkout, "agent-rs");
      const scripts = path.join(temp, "scripts");
      const binaries = path.join(temp, "bin");
      const packageRoot = path.join(temp, "modelm8");
      const archivePath = path.join(temp, "package.tar.gz");
      const log = path.join(temp, "cargo-test-log");
      fs.mkdirSync(agent, { recursive: true });
      fs.mkdirSync(path.join(agent, "scripts"));
      const verification = (name: string, entry: string) =>
        [
          path.join(agent, "scripts", name),
          [
            "import json, os, sys",
            'if os.environ.get("TEST_FAIL_BUNDLE"): raise SystemExit("fixture bundle failed")',
            'with open(os.path.join(sys.argv[1], "modelm8", "manifest.json")) as f:',
            '    compatibility = json.load(f)["compatibility"]',
            'assert os.path.isfile(os.path.join(sys.argv[1], "bin", "jaine-agent"))',
            'assert compatibility["jaineRevision"]',
            'with open(os.environ["TEST_LOG"], "a") as log:',
            `    log.write("${entry}\\n")`,
            "",
          ].join("\n"),
        ] as const;
      fs.writeFileSync(...verification("verify_distribution.py", "bundle"));
      fs.mkdirSync(scripts);
      fs.mkdirSync(binaries);
      fs.mkdirSync(packageRoot);
      fs.mkdirSync(path.join(packageRoot, "bin"));
      fs.writeFileSync(path.join(packageRoot, "bin", "modelm8"), "fixture");
      execFileSync("git", ["init", "--quiet", checkout]);
      const commitVersion = (version: string) => {
        fs.writeFileSync(path.join(agent, "version"), version);
        execFileSync("git", ["-C", checkout, "add", "agent-rs"]);
        execFileSync("git", [
          "-C",
          checkout,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "--quiet",
          "-m",
          version,
        ]);
        return execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim();
      };
      const first = commitVersion("0.3.0");
      // A revision with a check of its own for the agent and modelM8 is checked with that.
      fs.writeFileSync(...verification("verify_modelm8_pair.py", "pair"));
      const second = commitVersion("0.3.1");
      const compatibility = {
        jaine: "=0.3.0",
        jaineRevision: first,
        additionalJaine: [{ jaine: "=0.3.1", jaineRevision: second }],
      };
      for (const name of [
        "jaine-compatibility.mjs",
        "test-jaine-compatibility.mjs",
      ]) {
        fs.copyFileSync(
          fileURLToPath(new URL(`../scripts/${name}`, import.meta.url)),
          path.join(scripts, name),
        );
      }
      fs.writeFileSync(
        path.join(scripts, "jaine-compatibility.json"),
        JSON.stringify(compatibility),
      );
      fs.writeFileSync(
        path.join(binaries, "cargo"),
        `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("metadata")) {
  console.log(JSON.stringify({packages: [{name: "jaine-agent", version: fs.readFileSync("version", "utf8")}], target_directory: process.env.TEST_TARGET}));
} else if (process.argv.includes("test")) {
  if (!process.argv.includes("packaged_modelm8_stdio_with_mock_backend") || !process.argv.includes("--ignored")) process.exit(2);
  if (!process.env.JAINE_TEST_MODELM8_COMMAND || !fs.existsSync(process.env.JAINE_TEST_MODELM8_COMMAND)) process.exit(2);
  fs.appendFileSync(process.env.TEST_LOG, "stdio:" + fs.readFileSync("version", "utf8") + "\\n");
  if (process.env.TEST_FAIL_STDIO) process.exit(1);
} else if (process.argv.includes("build")) {
  fs.appendFileSync(process.env.TEST_LOG, "build\\n");
  fs.mkdirSync(process.env.TEST_TARGET + "/debug", { recursive: true });
  fs.writeFileSync(process.env.TEST_TARGET + "/debug/jaine-agent", "fixture");
} else process.exit(1);
`,
        { mode: 0o755 },
      );
      const makeArchive = (metadata: unknown, target: string) => {
        fs.writeFileSync(
          path.join(packageRoot, "manifest.json"),
          JSON.stringify({ compatibility: metadata, target }),
        );
        // GNU tar from Git Bash reads "C:" in a path as a remote host; use Windows bsdtar there.
        const tar =
          process.platform === "win32"
            ? path.join(
                process.env.SystemRoot ?? "C:\\Windows",
                "System32",
                "tar.exe",
              )
            : "tar";
        execFileSync(tar, ["-czf", archivePath, "-C", temp, "modelm8"]);
        const checksum = createHash("sha256")
          .update(fs.readFileSync(archivePath))
          .digest("hex");
        fs.writeFileSync(
          `${archivePath}.sha256`,
          `${checksum}  package.tar.gz\n`,
        );
      };
      const preload = path.join(temp, "platform.mjs");
      const run = (
        platform: string,
        arch: string,
        extraEnv: Record<string, string> = {},
      ) => {
        fs.writeFileSync(
          preload,
          `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });\nObject.defineProperty(process, "arch", { value: ${JSON.stringify(arch)} });\n`,
        );
        return spawnSync(
          process.execPath,
          [
            "--import",
            pathToFileURL(preload).href,
            path.join(scripts, "test-jaine-compatibility.mjs"),
            archivePath,
            checkout,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${binaries}${path.delimiter}${process.env.PATH}`,
              TEST_LOG: log,
              TEST_TARGET: path.join(temp, "target"),
              ...extraEnv,
            },
          },
        );
      };
      makeArchive(compatibility, "macos-arm64");
      for (const revision of [first, second]) {
        execFileSync("git", [
          "-C",
          checkout,
          "checkout",
          "--quiet",
          "--detach",
          revision,
        ]);
        const result = run("darwin", "arm64");
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
      }
      expect(fs.readFileSync(log, "utf8")).toBe(
        "stdio:0.3.0\nbuild\nbundle\nstdio:0.3.1\nbuild\npair\n",
      );
      fs.writeFileSync(log, "");
      makeArchive(compatibility, "linux-x64");
      for (const revision of [first, second]) {
        execFileSync("git", [
          "-C",
          checkout,
          "checkout",
          "--quiet",
          "--detach",
          revision,
        ]);
        const result = run("linux", "x64");
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(
          "Bundled distribution verification skipped",
        );
      }
      expect(fs.readFileSync(log, "utf8")).toBe("stdio:0.3.0\nstdio:0.3.1\n");
      const failedStdio = run("linux", "x64", { TEST_FAIL_STDIO: "1" });
      expect(failedStdio.status).not.toBe(0);
      expect(fs.readFileSync(log, "utf8")).toBe(
        "stdio:0.3.0\nstdio:0.3.1\nstdio:0.3.1\n",
      );
      fs.writeFileSync(log, "");
      const targetMismatch = run("darwin", "arm64");
      expect(targetMismatch.status).not.toBe(0);
      expect(targetMismatch.stderr).toContain("Package target mismatch");
      const unsupported = run("linux", "arm64");
      expect(unsupported.status).not.toBe(0);
      expect(unsupported.stderr).toContain("Unsupported JAIne test platform");
      expect(fs.readFileSync(log, "utf8")).toBe("");
      makeArchive(compatibility, "macos-arm64");
      const failedBundle = run("darwin", "arm64", { TEST_FAIL_BUNDLE: "1" });
      expect(failedBundle.status).not.toBe(0);
      expect(failedBundle.stderr).toContain("fixture bundle failed");
      expect(fs.readFileSync(log, "utf8")).toBe("stdio:0.3.1\nbuild\n");
      makeArchive({ ...compatibility, additionalJaine: [] }, "linux-x64");
      const mismatch = run("linux", "x64");
      expect(mismatch.status).not.toBe(0);
      expect(mismatch.stderr).toContain(
        "Package compatibility metadata does not match",
      );
      expect(fs.readFileSync(log, "utf8")).toBe("stdio:0.3.1\nbuild\n");
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
    // Spawns many processes; slow macOS runners exceed the 5 s default.
  },
  30000,
);
