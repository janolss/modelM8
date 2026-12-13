#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadJaineCompatibility, validateJaineCompatibility } from "./jaine-compatibility.mjs";

if (process.argv.length !== 4) {
  throw new Error("Usage: node scripts/test-jaine-compatibility.mjs /path/to/package.(tar.gz|zip) /path/to/jaine");
}

const archive = path.resolve(process.argv[2]);
const jaine = path.resolve(process.argv[3]);
const compatibility = loadJaineCompatibility();
const revision = execFileSync("git", ["-C", jaine, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const expected = [compatibility, ...(compatibility.additionalJaine ?? [])].find(
  (entry) => entry.jaineRevision === revision,
);
if (!expected) {
  throw new Error(`JAIne revision mismatch: ${revision} is not declared`);
}
const changes = execFileSync("git", ["-C", jaine, "status", "--porcelain", "--", "agent-rs"], {
  encoding: "utf8",
});
if (changes.trim()) {
  throw new Error("JAIne agent checkout must be clean");
}
const metadata = JSON.parse(
  execFileSync(
    "cargo",
    ["+1.100.0", "metadata", "--locked", "--no-deps", "--format-version", "1"],
    { cwd: path.join(jaine, "agent-rs"), encoding: "utf8" },
  ),
);
const agent = metadata.packages.find((entry) => entry.name === "jaine-agent");
if (!agent || `=${agent.version}` !== expected.jaine) {
  throw new Error(`JAIne agent version does not match ${expected.jaine}`);
}
const sha = createHash("sha256").update(readFileSync(archive)).digest("hex");
const checksum = readFileSync(`${archive}.sha256`, "utf8");
if (checksum !== `${sha}  ${path.basename(archive)}\n`) {
  throw new Error("modelM8 package checksum mismatch");
}

const temp = mkdtempSync(path.join(os.tmpdir(), "modelm8-jaine-test-"));
try {
  if (archive.endsWith(".zip")) {
    // bsdtar from Windows reads zip archives; GNU tar from Git Bash does not.
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    execFileSync(tar, ["-xf", archive, "-C", temp], { stdio: "inherit" });
  } else {
    execFileSync("tar", ["-xzf", archive, "-C", temp], { stdio: "inherit" });
  }
  const packageRoot = path.join(temp, "modelm8");
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "manifest.json"), "utf8"));
  if (!isDeepStrictEqual(validateJaineCompatibility(manifest.compatibility), compatibility)) {
    throw new Error("Package compatibility metadata does not match the JAIne test");
  }
  const macos = process.platform === "darwin" && process.arch === "arm64";
  const linux = process.platform === "linux" && process.arch === "x64";
  const windows = process.platform === "win32" && process.arch === "x64";
  if (!macos && !linux && !windows) {
    throw new Error(`Unsupported JAIne test platform: ${process.platform}-${process.arch}`);
  }
  const target = macos ? "macos-arm64" : windows ? "windows-x64" : "linux-x64";
  if (manifest.target !== target) {
    throw new Error(`Package target mismatch: expected ${target}, got ${manifest.target}`);
  }
  execFileSync(
    "cargo",
    ["+1.100.0", "test", "--locked", "packaged_modelm8_stdio_with_mock_backend", "--", "--ignored"],
    {
      cwd: path.join(jaine, "agent-rs"),
      env: {
        ...process.env,
        JAINE_TEST_MODELM8_COMMAND: path.join(
          packageRoot,
          "bin",
          windows ? "modelm8.cmd" : "modelm8",
        ),
      },
      stdio: "inherit",
    },
  );
  if (macos) {
    execFileSync("cargo", ["+1.100.0", "build", "--locked"], {
      cwd: path.join(jaine, "agent-rs"),
      stdio: "inherit",
    });
    const bin = path.join(temp, "bin");
    mkdirSync(bin);
    copyFileSync(path.join(metadata.target_directory, "debug", "jaine-agent"), path.join(bin, "jaine-agent"));
    // Later JAIne revisions verify a whole distribution with their lock and Copilot CLI,
    // and have a separate check for the agent beside a package they do not pin yet.
    const pairCheck = path.join(jaine, "agent-rs/scripts/verify_modelm8_pair.py");
    const verification = existsSync(pairCheck)
      ? pairCheck
      : path.join(jaine, "agent-rs/scripts/verify_distribution.py");
    execFileSync("/usr/bin/python3", [verification, temp], { stdio: "inherit" });
  } else {
    console.log(
      `Bundled distribution verification skipped: only macOS ARM64 bundles are verified here; ${target} STDIO integration was tested.`,
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
