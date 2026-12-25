import type { ModelProposal } from "./types.js";

/** Fields that say what something is, never what it is called. */
const NOT_A_NAME = new Set(["kind", "objectType", "modelType", "type", "branchStyle"]);

/**
 * The proposal with names replaced wherever they stand as a whole name: in the chain, the
 * activities and their roles, systems and documents, the branches and the reuse hints. A name
 * that the proposal does not hold is reported, so that nothing is thought renamed that was not.
 */
export function renameInProposal(
  proposal: ModelProposal,
  renames: Record<string, string>,
): ModelProposal {
  const found = new Set<string>();
  const renamed = (title: string): string => {
    if (!Object.hasOwn(renames, title)) return title;
    found.add(title);
    return renames[title] as string;
  };
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") return key && NOT_A_NAME.has(key) ? value : renamed(value);
    if (Array.isArray(value)) return value.map((item) => walk(item, key));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) =>
          // The keys of the reuse hints are names.
          key === "reuseHints" ? [renamed(name), item] : [name, walk(item, name)],
        ),
      );
    }
    return value;
  };
  const result = walk(proposal) as ModelProposal;
  const missing = Object.keys(renames).filter((title) => !found.has(title));
  if (missing.length) {
    throw new Error(
      `Nothing was written. The proposal has no ${missing.map((title) => `"${title}"`).join(", ")}: write each name in renames exactly as the proposal has it.`,
    );
  }
  return result;
}
