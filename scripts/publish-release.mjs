#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function runGh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

function errorText(result) {
  return (result.stderr || result.stdout || `gh exited with status ${result.status}`).trim();
}

function getRelease(repo, tag, gh) {
  const result = gh(["api", "--include", `repos/${repo}/releases/tags/${encodeURIComponent(tag)}`]);
  const response = result.stdout || "";
  const status = /^HTTP\/\S+ (\d{3})\b/.exec(response)?.[1];
  if (result.status !== 0) {
    if (status === "404") return null;
    throw new Error(`Could not read release: ${errorText(result)}`);
  }
  if (status !== "200") throw new Error("Unexpected GitHub release response");
  const separator = /\r?\n\r?\n/.exec(response);
  if (!separator) throw new Error("Invalid GitHub release response");
  const release = JSON.parse(response.slice(separator.index + separator[0].length));
  if (release.tag_name !== tag || !Array.isArray(release.assets)) {
    throw new Error("GitHub release has invalid tag or assets");
  }
  return release;
}

function verifyExisting(release, files) {
  const missing = [];
  for (const file of files) {
    const matches = release.assets.filter((asset) => asset.name === file.name);
    if (matches.length > 1) throw new Error(`Duplicate release asset: ${file.name}`);
    if (matches.length === 0) {
      missing.push(file);
    } else if (matches[0].state !== "uploaded" || matches[0].digest !== `sha256:${file.sha256}`) {
      throw new Error(`Existing release asset does not match local SHA-256: ${file.name}`);
    }
  }
  return missing;
}

export function publishRelease(repo, tag, directory, gh = runGh) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error("Invalid repository");
  }
  if (
    !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
      tag,
    )
  ) {
    throw new Error("Invalid release tag; expected a v-prefixed version");
  }
  const files = ["macos-arm64", "linux-x64", "windows-x64"].flatMap((target) => {
    const asset = `modelm8-${tag.slice(1)}-${target}.${target === "windows-x64" ? "zip" : "tar.gz"}`;
    const archivePath = path.join(directory, asset);
    const checksumPath = `${archivePath}.sha256`;
    const sha256 = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
    const checksum = readFileSync(checksumPath);
    if (checksum.toString("utf8") !== `${sha256}  ${asset}\n`) {
      throw new Error(`Local release archive checksum mismatch: ${asset}`);
    }
    return [
      { name: asset, path: archivePath, sha256 },
      {
        name: `${asset}.sha256`,
        path: checksumPath,
        sha256: createHash("sha256").update(checksum).digest("hex"),
      },
    ];
  });

  let release = getRelease(repo, tag, gh);
  if (!release) {
    const created = gh([
      "release",
      "create",
      tag,
      ...files.map((file) => file.path),
      "--repo",
      repo,
      "--verify-tag",
      "--generate-notes",
    ]);
    if (created.status !== 0) {
      const createError = errorText(created);
      if (!/release with the same tag name already exists/i.test(createError)) {
        throw new Error(`Could not create release: ${createError}`);
      }
      release = getRelease(repo, tag, gh);
      if (!release) throw new Error(`Could not create release: ${createError}`);
    } else {
      release = getRelease(repo, tag, gh);
      if (!release) throw new Error("Created release could not be found");
    }
  }
  const missing = verifyExisting(release, files);
  if (missing.length) {
    const result = gh(["release", "upload", tag, ...missing.map((file) => file.path), "--repo", repo]);
    if (result.status !== 0) throw new Error(`Could not upload release assets: ${errorText(result)}`);
  }
  const verified = getRelease(repo, tag, gh);
  if (!verified || verifyExisting(verified, files).length) {
    throw new Error("Release assets are missing after upload");
  }
  return missing.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 5) {
      throw new Error("Usage: node scripts/publish-release.mjs OWNER/REPO vMAJOR.MINOR.PATCH ASSET_DIR");
    }
    const uploaded = publishRelease(process.argv[2], process.argv[3], process.argv[4]);
    console.log(`Release verified; ${uploaded} missing asset(s) uploaded separately.`);
  } catch (error) {
    console.error(`Release publication failed: ${error.message}`);
    process.exitCode = 1;
  }
}
