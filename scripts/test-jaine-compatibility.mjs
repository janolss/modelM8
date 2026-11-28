#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadJaineCompatibility } from "./jaine-compatibility.mjs";

if (process.argv.length !== 4) {
  throw new Error("Usage: node scripts/test-jaine-compatibility.mjs /path/to/package.tar.gz /path/to/jaine");
}

const archive = path.resolve(process.argv[2]);
const jaine = path.resolve(process.argv[3]);
const expected = loadJaineCompatibility();
const revision = execFileSync("git", ["-C", jaine, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
if (revision !== expected.jaineRevision) {
  throw new Error(`JAIne revision mismatch: expected ${expected.jaineRevision}, got ${revision}`);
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
    ["+1.98.1", "metadata", "--locked", "--no-deps", "--format-version", "1"],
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
  execFileSync("tar", ["-xzf", archive, "-C", temp], { stdio: "inherit" });
  const packageRoot = path.join(temp, "modelm8");
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, "manifest.json"), "utf8"));
  if (
    manifest.compatibility?.jaine !== expected.jaine ||
    manifest.compatibility?.jaineRevision !== expected.jaineRevision
  ) {
    throw new Error("Package compatibility metadata does not match the JAIne test");
  }
  execFileSync(
    "cargo",
    ["+1.98.1", "test", "--locked", "packaged_modelm8_stdio_with_mock_backend", "--", "--ignored"],
    {
      cwd: path.join(jaine, "agent-rs"),
      env: {
        ...process.env,
        JAINE_TEST_MODELM8_COMMAND: path.join(packageRoot, "bin", "modelm8"),
      },
      stdio: "inherit",
    },
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
