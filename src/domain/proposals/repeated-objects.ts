import type { ModelProposal } from "./types.js";

/**
 * The business objects a proposal would place more than once. In an activity flow a business
 * object stands exactly once: the reader follows one value through the flow, and the same box
 * again after the next activity says that nothing happened in it.
 */
export function repeatedBusinessObjects(proposal: ModelProposal): string[] {
  const chain = proposal.chain ?? [];
  const inChain = chain.filter((n) => n.kind === "businessObject").map((n) => n.title);
  const chained = new Set(chain.map((n) => n.title.trim().toLowerCase()));
  const beside = (proposal.branches ?? []).flatMap((b) => [
    // An answer that leads on to what the chain holds is that same placement.
    ...(b.toKind === "businessObject" && !chained.has(b.toTitle.trim().toLowerCase())
      ? [b.toTitle]
      : []),
    ...(b.outputTitle ? [b.outputTitle] : []),
    ...(b.secondaryOutputs ?? []),
  ]);
  const seen = new Set<string>();
  const repeated = new Map<string, string>();
  for (const title of [...inChain, ...(proposal.secondaryOutputs ?? []), ...beside]) {
    const key = title.trim().toLowerCase();
    if (seen.has(key)) repeated.set(key, title);
    seen.add(key);
  }
  return [...repeated.values()];
}
