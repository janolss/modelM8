import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadMethodologyPack, readKnowledgeResource } from "../methodology/loader.js";
import { isPathInside } from "./path-inside.js";

describe("isPathInside", () => {
  it("accepts the root and paths under it, not siblings that share a prefix", () => {
    expect(isPathInside("/data/knowledge", "/data/knowledge")).toBe(true);
    expect(isPathInside("/data/knowledge/a/b.yaml", "/data/knowledge/")).toBe(true);
    expect(isPathInside("/data/knowledge/..notes", "/data/knowledge")).toBe(true);
    expect(isPathInside("/data/knowledge-old/a", "/data/knowledge")).toBe(false);
    expect(isPathInside("/data/knowledge/../secret", "/data/knowledge")).toBe(false);
    expect(isPathInside("/data", "/data/knowledge")).toBe(false);
  });
});

describe("readKnowledgeResource", () => {
  it("reads only files inside the knowledge directory", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-kn-"));
    const pack = loadMethodologyPack();
    const root = path.join(parent, "knowledge");
    fs.cpSync(pack.root, root, { recursive: true });
    fs.mkdirSync(path.join(parent, "knowledge-secret"));
    fs.writeFileSync(path.join(parent, "knowledge-secret", "key.txt"), "secret");
    fs.symlinkSync(path.join(parent, "knowledge-secret", "key.txt"), path.join(root, "link.txt"));
    const copy = { ...pack, root };
    for (const relative of ["../knowledge-secret/key.txt", "link.txt", ".", "missing.yaml"]) {
      expect(() => readKnowledgeResource(copy, relative), relative).toThrow(/Unknown methodology/);
    }
    const entry = pack.resourceIndex[0];
    expect(readKnowledgeResource(copy, entry.relativePath).length).toBeGreaterThan(0);
  });
});
