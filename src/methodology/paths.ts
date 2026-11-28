import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the knowledge pack directory (project-root/knowledge).
 */
export function resolveKnowledgeDir(override?: string): string {
  if (override) {
    const resolved = path.resolve(override);
    if (!fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`KNOWLEDGE_DIR is not a directory: ${resolved}`);
    }
    return resolved;
  }

  const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../knowledge");
  if (fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
    return candidate;
  }

  throw new Error(`Knowledge directory not found: ${candidate}`);
}
