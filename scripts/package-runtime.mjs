#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadJaineCompatibility } from "./jaine-compatibility.mjs";
import { writeZip } from "./zip-writer.mjs";

const WINDOWS_TAR = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

export async function packageTarget(target) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const require = createRequire(import.meta.url);
  const outputArg = process.argv[2];
  const runtimeLock = JSON.parse(
    readFileSync(path.join(root, "scripts/node-runtime-lock.json"), "utf8"),
  );
  const targets = {
    "macos-arm64": {
      platform: "darwin",
      arch: "arm64",
      nodeTarget: "darwin-arm64",
      sha256: runtimeLock.sha256,
    },
    "linux-x64": {
      platform: "linux",
      arch: "x64",
      nodeTarget: "linux-x64",
      sha256: runtimeLock.additionalTargets?.["linux-x64"],
    },
    "windows-x64": {
      platform: "win32",
      arch: "x64",
      nodeTarget: "win-x64",
      extension: "zip",
      sha256: runtimeLock.additionalTargets?.["windows-x64"],
    },
  };
  const selected = targets[target];
  if (!selected) throw new Error(`Unsupported package target: ${target}`);
  const nodeVersion = readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
  const build = process.env.MODELM8_BUILD ?? "local";
  const compatibility = loadJaineCompatibility();

  const windows = target === "windows-x64";
  const outputExtension = windows ? ".zip" : ".tar.gz";
  if (process.argv.length !== 3 || !outputArg?.endsWith(outputExtension)) {
    throw new Error(`Usage: node scripts/package-${target}.mjs /path/to/output${outputExtension}`);
  }
  if (
    !/^26\.\d+\.\d+$/.test(nodeVersion) ||
    runtimeLock.version !== nodeVersion ||
    runtimeLock.target !== "darwin-arm64" ||
    !/^[a-f0-9]{64}$/.test(selected.sha256)
  ) {
    throw new Error("Invalid or inconsistent Node.js runtime lock");
  }
  if (process.platform !== selected.platform || process.arch !== selected.arch) {
    throw new Error(
      `Packaging ${target} requires a native ${selected.platform} ${selected.arch} Node.js runtime`,
    );
  }
  if (process.versions.node !== nodeVersion) {
    throw new Error(`Packaging requires Node.js ${nodeVersion}; found ${process.versions.node}`);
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
    throw new Error(
      `Production dependencies require install scripts: ${installScripts.join(", ")}`,
    );
  }

  const temp = mkdtempSync(path.join(os.tmpdir(), "modelm8-package-"));
  try {
    const nodeArchiveName = `node-v${nodeVersion}-${selected.nodeTarget}.${selected.extension ?? "tar.xz"}`;
    const nodeArchive = path.join(temp, nodeArchiveName);
    const source = process.env.MODELM8_NODE_ARCHIVE;
    if (source) {
      copyFileSync(source, nodeArchive);
    } else {
      const url = `https://nodejs.org/dist/v${nodeVersion}/${nodeArchiveName}`;
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) });
      if (!response.ok) {
        throw new Error(`Node.js download failed: HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      writeFileSync(nodeArchive, bytes);
    }
    const nodeHash = createHash("sha256").update(readFileSync(nodeArchive)).digest("hex");
    if (nodeHash !== selected.sha256) {
      throw new Error(
        `Node.js archive checksum mismatch: expected ${selected.sha256}, got ${nodeHash}`,
      );
    }
    // Windows ships bsdtar, which also reads zip archives; the runtime hash was checked above.
    if (windows) execFileSync(WINDOWS_TAR, ["-xf", nodeArchive, "-C", temp], { stdio: "inherit" });
    else execFileSync("tar", ["-xJf", nodeArchive, "-C", temp], { stdio: "inherit" });
    const nodeRoot = path.join(temp, `node-v${nodeVersion}-${selected.nodeTarget}`);
    const nodeBinary = windows ? path.join(nodeRoot, "node.exe") : path.join(nodeRoot, "bin", "node");
    const runtimeLicense = path.join(nodeRoot, "LICENSE");
    const bundledVersion = execFileSync(nodeBinary, ["--version"], { encoding: "utf8" }).trim();
    if (bundledVersion !== `v${nodeVersion}`) {
      throw new Error(`Node.js archive has unexpected runtime version: ${bundledVersion}`);
    }
    if (windows) {
      // The runtime must be the official build, signed by the OpenJS Foundation.
      const signature = JSON.parse(
        execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$s = Get-AuthenticodeSignature -LiteralPath $env:MODELM8_NODE_BINARY; " +
              "@{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress",
          ],
          { encoding: "utf8", env: { ...process.env, MODELM8_NODE_BINARY: nodeBinary } },
        ),
      );
      if (signature.status !== "Valid" || !/OpenJS Foundation/.test(signature.subject)) {
        throw new Error(`Node.js runtime is not signed by the OpenJS Foundation: ${signature.status}`);
      }
    } else if (target === "macos-arm64") {
      const linkedLibraries = execFileSync("otool", ["-L", nodeBinary], { encoding: "utf8" })
        .split("\n")
        .slice(1)
        .map((line) => line.trim().split(" ")[0])
        .filter(Boolean);
      for (const library of linkedLibraries) {
        if (!library.startsWith("/usr/lib/") && !library.startsWith("/System/Library/")) {
          throw new Error(`Node.js runtime depends on a non-system library: ${library}`);
        }
      }
    } else {
      const linkedLibraries = execFileSync("ldd", [nodeBinary], { encoding: "utf8" });
      if (linkedLibraries.includes("not found"))
        throw new Error("Node.js runtime has missing system libraries");
      for (const line of linkedLibraries.split("\n")) {
        const entry = line.trim();
        if (!entry || entry.startsWith("linux-vdso")) continue;
        const library = (entry.includes("=>") ? entry.split("=>")[1] : entry)
          .trim()
          .split(/\s+/)[0];
        if (!/^\/(?:lib|lib64|usr\/lib)\//.test(library)) {
          throw new Error(`Node.js runtime depends on a non-system library: ${library}`);
        }
      }
    }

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
      nodeBinary,
      [
        windows
          ? path.join(nodeRoot, "node_modules/npm/bin/npm-cli.js")
          : path.join(nodeRoot, "lib/node_modules/npm/bin/npm-cli.js"),
        "ci",
        "--omit=dev",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
      ],
      {
        cwd: app,
        stdio: "inherit",
        env: {
          PATH: `${windows ? nodeRoot : path.join(nodeRoot, "bin")}${path.delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`,
          HOME: os.homedir(),
          TMPDIR: temp,
          ...(windows
            ? {
                SystemRoot: process.env.SystemRoot,
                USERPROFILE: os.homedir(),
                TEMP: temp,
                TMP: temp,
              }
            : {}),
          npm_config_userconfig: path.join(temp, "user.npmrc"),
          npm_config_globalconfig: path.join(temp, "global.npmrc"),
          npm_config_cache: path.join(temp, "npm-cache"),
        },
      },
    );
    execFileSync(
      nodeBinary,
      [
        path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        "-p",
        root,
        "--outDir",
        path.join(app, "dist"),
        "--sourceMap",
        "false",
      ],
      { cwd: root, stdio: "inherit" },
    );
    cpSync(path.join(root, "knowledge"), path.join(app, "knowledge"), { recursive: true });
    copyFileSync(path.join(root, "LICENSE"), path.join(packageRoot, "LICENSE"));
    copyFileSync(nodeBinary, path.join(runtime, windows ? "node.exe" : "node"));
    copyFileSync(runtimeLicense, path.join(runtime, "LICENSE"));

    if (windows) {
      writeFileSync(
        path.join(bin, "modelm8.cmd"),
        [
          "@echo off",
          "set MODELM8_ENV=production",
          '"%~dp0..\\runtime\\node.exe" "%~dp0..\\app\\dist\\index.js" %*',
          "",
        ].join("\r\n"),
      );
    } else writeFileSync(
      path.join(bin, "modelm8"),
      `#!/bin/sh
set -eu
export MODELM8_ENV=production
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
      build,
      target,
      runtime: { name: "node", version: nodeVersion, sha256: selected.sha256 },
      mcp: { transports: ["stdio", "http"] },
      // Lets JAIne start the package without knowing its layout.
      ...(windows
        ? {
            launch: {
              program: "runtime/node.exe",
              args: ["app/dist/index.js"],
              env: { MODELM8_ENV: "production" },
            },
          }
        : {}),
      compatibility,
    };
    writeFileSync(
      path.join(packageRoot, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    const timestamp = new Date("2000-01-01T00:00:00Z");
    const entries = [];
    function normalize(relative) {
      const absolute = path.join(temp, relative);
      const stat = lstatSync(absolute);
      entries.push(relative);
      if (stat.isSymbolicLink()) {
        lutimesSync(absolute, timestamp, timestamp);
      } else {
        chmodSync(absolute, stat.isDirectory() || (stat.mode & 0o111) !== 0 ? 0o755 : 0o644);
        if (stat.isDirectory()) {
          for (const name of readdirSync(absolute).sort()) {
            if (name.includes("\n")) throw new Error(`Invalid archive filename: ${name}`);
            normalize(path.join(relative, name));
          }
        }
        utimesSync(absolute, timestamp, timestamp);
      }
    }
    normalize("modelm8");
    if (windows) {
      // A deterministic zip written by this repository: fixed times and modes, sorted entries.
      const zipEntries = entries.map((relative) => {
        const absolute = path.join(temp, relative);
        const directory = lstatSync(absolute).isDirectory();
        return {
          name: relative.split(path.sep).join("/") + (directory ? "/" : ""),
          directory,
          data: directory ? undefined : readFileSync(absolute),
          executable: !directory && /\.(exe|cmd|bat|dll|node)$/i.test(relative),
        };
      });
      const archiveBytes = writeZip(zipEntries);
      const checksum = createHash("sha256").update(archiveBytes).digest("hex");
      writeFileSync(output, archiveBytes, { flag: "wx" });
      writeFileSync(checksumPath, `${checksum}  ${path.basename(output)}\n`, { flag: "wx" });
      console.log(`Created ${output}\nSHA-256: ${checksum}`);
      return;
    }
    const archiveBase = path.join(temp, `modelm8-runtime-${target}.tar`);
    execFileSync(
      "tar",
      [
        "-cf",
        archiveBase,
        "--no-recursion",
        ...(target === "macos-arm64"
          ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"]
          : ["--owner=root:0", "--group=root:0"]),
        "--format",
        "ustar",
        ...(target === "macos-arm64" ? ["--no-xattrs", "--no-acls", "--no-fflags"] : []),
        "-C",
        temp,
        "-T",
        "-",
      ],
      { input: `${entries.join("\n")}\n`, stdio: ["pipe", "inherit", "inherit"] },
    );
    execFileSync("gzip", ["-n", "-9", archiveBase], { stdio: "inherit" });
    const archive = `${archiveBase}.gz`;
    const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    copyFileSync(archive, output, constants.COPYFILE_EXCL);
    writeFileSync(checksumPath, `${checksum}  ${path.basename(output)}\n`, { flag: "wx" });
    console.log(`Created ${output}\nSHA-256: ${checksum}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
