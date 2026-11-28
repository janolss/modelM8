#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const outputArg = process.argv[2];

if (process.argv.length !== 3 || !outputArg?.endsWith(".tar.gz")) {
  throw new Error("Usage: node scripts/package-macos-arm64.mjs /path/to/output.tar.gz");
}
if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("Packaging requires a native macOS ARM64 Node.js runtime");
}
if (!process.versions.node.startsWith("26.")) {
  throw new Error(`Packaging requires Node.js 26; found ${process.versions.node}`);
}

const output = path.resolve(outputArg);
const checksumPath = `${output}.sha256`;
if (existsSync(output) || existsSync(checksumPath)) {
  throw new Error("Output archive or checksum already exists");
}

const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
if (packageJson.version !== lock.version || packageJson.version !== lock.packages[""].version) {
  throw new Error("package.json and package-lock.json versions do not match");
}
const installScripts = Object.entries(lock.packages)
  .filter(([, entry]) => !entry.dev && entry.hasInstallScript)
  .map(([name]) => name);
if (installScripts.length) {
  throw new Error(`Production dependencies require install scripts: ${installScripts.join(", ")}`);
}

const runtimeLicense = path.resolve(path.dirname(process.execPath), "../LICENSE");
if (!existsSync(runtimeLicense)) {
  throw new Error(`Node.js runtime license not found: ${runtimeLicense}`);
}

const linkedLibraries = execFileSync("otool", ["-L", process.execPath], { encoding: "utf8" })
  .split("\n")
  .slice(1)
  .map((line) => line.trim().split(" ")[0])
  .filter(Boolean);
for (const library of linkedLibraries) {
  if (!library.startsWith("/usr/lib/") && !library.startsWith("/System/Library/")) {
    throw new Error(`Node.js runtime depends on a non-system library: ${library}`);
  }
}

const temp = mkdtempSync(path.join(os.tmpdir(), "modelm8-package-"));
try {
  const packageRoot = path.join(temp, "modelm8");
  const app = path.join(packageRoot, "app");
  const runtime = path.join(packageRoot, "runtime");
  const bin = path.join(packageRoot, "bin");
  mkdirSync(app, { recursive: true });
  mkdirSync(runtime);
  mkdirSync(bin);

  copyFileSync(path.join(root, "package.json"), path.join(app, "package.json"));
  copyFileSync(path.join(root, "package-lock.json"), path.join(app, "package-lock.json"));
  execFileSync(
    "npm",
    ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
    {
      cwd: app,
      stdio: "inherit",
      env: {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: os.homedir(),
        npm_config_userconfig: path.join(temp, "user.npmrc"),
        npm_config_globalconfig: path.join(temp, "global.npmrc"),
      },
    },
  );
  execFileSync(
    process.execPath,
    [
      path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
      "-p",
      root,
      "--outDir",
      path.join(app, "dist"),
    ],
    { cwd: root, stdio: "inherit" },
  );
  cpSync(path.join(root, "knowledge"), path.join(app, "knowledge"), { recursive: true });
  copyFileSync(path.join(root, "LICENSE"), path.join(packageRoot, "LICENSE"));
  copyFileSync(process.execPath, path.join(runtime, "node"));
  copyFileSync(runtimeLicense, path.join(runtime, "LICENSE"));

  writeFileSync(
    path.join(bin, "modelm8"),
    `#!/bin/sh
set -eu
script_dir=\${0%/*}
if [ "$script_dir" = "$0" ]; then script_dir=.; fi
root=$(CDPATH= cd "$script_dir/.." && pwd -P)
exec "$root/runtime/node" "$root/app/dist/index.js" "$@"
`,
    { mode: 0o755 },
  );
  const manifest = {
    name: "modelM8",
    version: packageJson.version,
    build: "local",
    target: "macos-arm64",
    runtime: { name: "node", version: process.versions.node },
    mcp: { transports: ["stdio", "http"] },
  };
  writeFileSync(path.join(packageRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const archive = path.join(temp, "modelm8-runtime-macos-arm64.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", temp, "modelm8"], { stdio: "inherit" });
  const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
  copyFileSync(archive, output, constants.COPYFILE_EXCL);
  writeFileSync(checksumPath, `${checksum}  ${path.basename(output)}\n`, { flag: "wx" });
  console.log(`Created ${output}\nSHA-256: ${checksum}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
