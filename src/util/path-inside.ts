import path from "node:path";

/**
 * True when filePath is root itself or lies under it, compared after path.resolve. A plain
 * prefix test would also accept a sibling such as /data/knowledge-old for the root /data/knowledge.
 */
export function isPathInside(filePath: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(filePath));
  const leaves = relative === ".." || relative.startsWith(`..${path.sep}`);
  return !leaves && !path.isAbsolute(relative);
}
