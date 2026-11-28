import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "./loader.js";
import { resolveKnowledgeDir } from "./paths.js";

describe("loadMethodologyPack", () => {
  it("loads object types and naming from knowledge/", () => {
    const pack = loadMethodologyPack();
    expect(pack.objectTypes.length).toBeGreaterThan(0);
    expect(pack.objectTypes.some((ot) => ot.id === "activity")).toBe(true);
    expect(pack.naming).toBeDefined();
  });
});

describe("resolveKnowledgeDir", () => {
  it("uses the knowledge directory alongside the application", () => {
    const expected = fileURLToPath(new URL("../../knowledge", import.meta.url));
    expect(resolveKnowledgeDir()).toBe(expected);
  });

  it("honors an explicit directory and rejects missing paths and files", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "modelm8-knowledge-"));
    try {
      const directory = path.join(root, "custom");
      const file = path.join(root, "file");
      fs.mkdirSync(directory);
      fs.writeFileSync(file, "");
      expect(resolveKnowledgeDir(directory)).toBe(directory);
      expect(() => resolveKnowledgeDir(path.join(root, "missing"))).toThrow(
        /KNOWLEDGE_DIR is not a directory/,
      );
      expect(() => resolveKnowledgeDir(file)).toThrow(/KNOWLEDGE_DIR is not a directory/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
