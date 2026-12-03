import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";
import { publishRelease } from "../scripts/publish-release.mjs";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-release-test-"));
const tag = "v1.2.3";
const archive = path.join(temp, "modelm8-1.2.3-macos-arm64.tar.gz");
const checksum = `${archive}.sha256`;
const linuxArchive = path.join(temp, "modelm8-1.2.3-linux-x64.tar.gz");
const linuxChecksum = `${linuxArchive}.sha256`;
const windowsArchive = path.join(temp, "modelm8-1.2.3-windows-x64.zip");
const windowsChecksum = `${windowsArchive}.sha256`;

function hash(file: string) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function prepareFiles(version = "1.2.3") {
  for (const target of ["macos-arm64", "linux-x64", "windows-x64"]) {
    const file = path.join(
      temp,
      `modelm8-${version}-${target}.${target === "windows-x64" ? "zip" : "tar.gz"}`,
    );
    fs.writeFileSync(file, `test package ${target}`);
    fs.writeFileSync(`${file}.sha256`, `${hash(file)}  ${path.basename(file)}\n`);
  }
}

function github(initial: "missing" | "existing" | "forbidden", releaseTag = tag) {
  type Asset = { name: string; state: string; digest: string };
  let release: { tag_name: string; assets: Asset[] } | null =
    initial === "existing" ? { tag_name: releaseTag, assets: [] } : null;
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    if (args[0] === "api") {
      if (initial === "forbidden") {
        return { status: 1, stdout: "HTTP/2.0 403 Forbidden\n\n{}", stderr: "forbidden" };
      }
      if (!release) return { status: 1, stdout: "HTTP/2.0 404 Not Found\n\n{}", stderr: "" };
      return { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify(release)}`, stderr: "" };
    }
    if (args[1] === "create") {
      release = { tag_name: releaseTag, assets: [] };
      for (const file of args.slice(3, -4)) {
        release.assets.push({
          name: path.basename(file),
          state: "uploaded",
          digest: `sha256:${hash(file)}`,
        });
      }
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[1] === "upload") {
      if (!release) throw new Error("Missing test release");
      for (const file of args.slice(3, -2)) {
        release.assets.push({
          name: path.basename(file),
          state: "uploaded",
          digest: `sha256:${hash(file)}`,
        });
      }
      return { status: 0, stdout: "", stderr: "" };
    }
    throw new Error(`Unexpected gh command: ${args.join(" ")}`);
  };
  return {
    calls,
    gh,
    addAsset(file: string, digest = `sha256:${hash(file)}`, state = "uploaded") {
      if (!release) throw new Error("Missing test release");
      release.assets.push({ name: path.basename(file), state, digest });
    },
  };
}

afterEach(() => {
  fs.rmSync(archive, { force: true });
  fs.rmSync(checksum, { force: true });
  fs.rmSync(linuxArchive, { force: true });
  fs.rmSync(linuxChecksum, { force: true });
  fs.rmSync(windowsArchive, { force: true });
  fs.rmSync(windowsChecksum, { force: true });
});

afterAll(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

it("adds missing assets to an existing release and is safe to rerun", () => {
  prepareFiles();
  const mock = github("existing");
  expect(publishRelease("owner/repo", tag, temp, mock.gh)).toBe(6);
  expect(publishRelease("owner/repo", tag, temp, mock.gh)).toBe(0);
  expect(mock.calls.filter((args) => args[1] === "create")).toHaveLength(0);
  expect(mock.calls.filter((args) => args[1] === "upload")).toHaveLength(1);
});

it("creates a missing release with the verified assets", () => {
  prepareFiles();
  const mock = github("missing");
  expect(publishRelease("owner/repo", tag, temp, mock.gh)).toBe(0);
  expect(mock.calls.some((args) => args[1] === "create" && args.includes("--verify-tag"))).toBe(
    true,
  );
  expect(mock.calls.some((args) => args[1] === "upload")).toBe(false);
  const create = mock.calls.find((args) => args[1] === "create");
  expect(create).toEqual(
    expect.arrayContaining([
      archive,
      checksum,
      linuxArchive,
      linuxChecksum,
      windowsArchive,
      windowsChecksum,
    ]),
  );
  expect(publishRelease("owner/repo", tag, temp, mock.gh)).toBe(0);
});

it("uploads only missing assets and refuses conflicting existing assets", () => {
  prepareFiles();
  const partial = github("existing");
  partial.addAsset(archive);
  partial.addAsset(checksum);
  partial.addAsset(linuxArchive);
  expect(publishRelease("owner/repo", tag, temp, partial.gh)).toBe(3);
  const upload = partial.calls.find((args) => args[1] === "upload");
  expect(upload).toContain(linuxChecksum);
  expect(upload).toContain(windowsArchive);
  expect(upload).not.toContain(archive);
  expect(upload).not.toContain(linuxArchive);
  expect(publishRelease("owner/repo", tag, temp, partial.gh)).toBe(0);

  for (const file of [
    archive,
    checksum,
    linuxArchive,
    linuxChecksum,
    windowsArchive,
    windowsChecksum,
  ]) {
    const conflict = github("existing");
    conflict.addAsset(file, "sha256:incorrect");
    expect(() => publishRelease("owner/repo", tag, temp, conflict.gh)).toThrow("does not match");
    expect(conflict.calls.some((args) => args[1] === "upload")).toBe(false);

    const duplicate = github("existing");
    duplicate.addAsset(file);
    duplicate.addAsset(file);
    expect(() => publishRelease("owner/repo", tag, temp, duplicate.gh)).toThrow("Duplicate");
    expect(duplicate.calls.some((args) => args[1] === "upload")).toBe(false);

    const incomplete = github("existing");
    incomplete.addAsset(file, `sha256:${hash(file)}`, "starter");
    expect(() => publishRelease("owner/repo", tag, temp, incomplete.gh)).toThrow("does not match");
    expect(incomplete.calls.some((args) => args[1] === "upload")).toBe(false);
  }
});

it("does not treat access errors or corrupt local archives as a missing release", () => {
  prepareFiles();
  const forbidden = github("forbidden");
  expect(() => publishRelease("owner/repo", tag, temp, forbidden.gh)).toThrow("forbidden");
  expect(forbidden.calls.some((args) => args[1] === "create")).toBe(false);

  fs.writeFileSync(archive, "tampered");
  const mock = github("existing");
  expect(() => publishRelease("owner/repo", tag, temp, mock.gh)).toThrow("checksum mismatch");
  expect(mock.calls).toHaveLength(0);
});

it("rejects missing or corrupt Linux inputs before any GitHub call", () => {
  for (const file of [linuxArchive, linuxChecksum, windowsArchive, windowsChecksum]) {
    prepareFiles();
    fs.rmSync(file);
    const mock = github("missing");
    expect(() => publishRelease("owner/repo", tag, temp, mock.gh)).toThrow();
    expect(mock.calls).toHaveLength(0);
  }
  prepareFiles();
  fs.writeFileSync(linuxArchive, "tampered");
  const mock = github("existing");
  expect(() => publishRelease("owner/repo", tag, temp, mock.gh)).toThrow("checksum mismatch");
  expect(mock.calls).toHaveLength(0);
});

it("fails if an upload reports success but assets are still missing", () => {
  prepareFiles();
  const mock = github("existing");
  const gh = (args: string[]) =>
    args[1] === "upload" ? { status: 0, stdout: "", stderr: "" } : mock.gh(args);
  expect(() => publishRelease("owner/repo", tag, temp, gh)).toThrow("missing after upload");
});

it("reports upload failures", () => {
  prepareFiles();
  const mock = github("existing");
  const gh = (args: string[]) =>
    args[1] === "upload" ? { status: 1, stdout: "", stderr: "upload failed" } : mock.gh(args);
  expect(() => publishRelease("owner/repo", tag, temp, gh)).toThrow("upload failed");
});

it("reports release creation failures", () => {
  prepareFiles();
  const mock = github("missing");
  const gh = (args: string[]) =>
    args[1] === "create" ? { status: 1, stdout: "", stderr: "creation failed" } : mock.gh(args);
  expect(() => publishRelease("owner/repo", tag, temp, gh)).toThrow("creation failed");
});

it("handles another process creating the release concurrently", () => {
  prepareFiles();
  const mock = github("existing");
  let first = true;
  const gh = (args: string[]) => {
    if (args[0] === "api" && first) {
      first = false;
      return { status: 1, stdout: "HTTP/2.0 404 Not Found\n\n{}", stderr: "" };
    }
    if (args[1] === "create") {
      return {
        status: 1,
        stdout: "",
        stderr: "a release with the same tag name already exists",
      };
    }
    return mock.gh(args);
  };
  expect(publishRelease("owner/repo", tag, temp, gh)).toBe(6);
});

it("accepts a prerelease tag with build metadata", () => {
  const releaseTag = "v1.2.3-beta.1+build.2";
  prepareFiles(releaseTag.slice(1));
  const mock = github("existing", releaseTag);
  expect(publishRelease("owner/repo", releaseTag, temp, mock.gh)).toBe(6);
  expect(mock.calls[0]?.[2]).toContain("v1.2.3-beta.1%2Bbuild.2");
});
