import type { MethodologyPack } from "../methodology/loader.js";
import { titleFormChecks, titleLanguageChecks } from "../methodology/rules-engine.js";
import {
  chainAlternationIssues,
  finalizeProposal,
  stepsFromChain,
  suggestedPrefixedFromChain,
} from "./proposals/checks.js";
import { proposeFromNarrative } from "./proposals/narrative.js";
import { proposeFromPrefixedLines } from "./proposals/prefixed.js";
import { countPrefixedLines, hasPrefixedStructure } from "./proposals/text.js";
import type {
  ModelProposal,
  ProposedActivityDetail,
  ProposedChainNode,
  ProposedStep,
} from "./proposals/types.js";

export {
  chainAlternationIssues,
  detailLevelAdvice,
  processWideDocumentChecks,
} from "./proposals/checks.js";
export type {
  ModelProposal,
  ProposedActivityDetail,
  ProposedBranch,
  ProposedChainNode,
  ProposedStep,
} from "./proposals/types.js";

/**
 * Text → process proposal (no API writes).
 * Prefixed Activity:/Output: structure wins; narrative only when no prefixes.
 */
export function proposeModelFromText(
  pack: MethodologyPack,
  text: string,
  modelType = "process",
  language?: string,
): ModelProposal {
  const proposal = proposeModelFromTextCore(pack, text, modelType);
  if (!language) return proposal;
  const titles = [
    { title: proposal.title, objectType: "process" },
    ...(proposal.chain ?? []).map((n) => ({ title: n.title, objectType: n.kind })),
    ...(proposal.activities ?? []).flatMap((a) => [
      ...a.performers.map((title) => ({ title, objectType: "role" })),
      ...(a.controlledBy ?? []).map((title) => ({
        title,
        objectType: a.controlledByTypes?.[title] ?? "core_document",
      })),
      ...(a.usedBy ?? []).map((title) => ({
        title,
        objectType: a.usedByTypes?.[title] ?? "application",
      })),
    ]),
  ];
  proposal.namingChecks.push(...titleLanguageChecks(pack, titles, language));
  proposal.namingChecks.push(...titleFormChecks(pack, titles, language));
  return proposal;
}

function proposeModelFromTextCore(
  pack: MethodologyPack,
  text: string,
  modelType = "process",
): ModelProposal {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (hasPrefixedStructure(lines) || countPrefixedLines(lines) > 0) {
    return proposeFromPrefixedLines(pack, text, modelType);
  }
  const narrative = proposeFromNarrative(pack, text, modelType);
  if (narrative) {
    return narrative;
  }
  return proposeFromPrefixedLines(pack, text, modelType);
}

export function proposeModelFromDocument(
  pack: MethodologyPack,
  args: { title?: string; text: string; sourceUrl?: string },
): ModelProposal {
  const proposal = proposeModelFromText(pack, args.text, "process");
  if (args.title) {
    proposal.title = args.title;
    proposal.processTitle = args.title;
  }
  proposal.methodologyNotes = [
    ...proposal.methodologyNotes,
    "Derived from document text (document-to-model). Review extracted steps before apply.",
    args.sourceUrl ? `Source: ${args.sourceUrl}` : "",
  ].filter(Boolean);
  return proposal;
}

/** Ensure chain/activities exist when only legacy steps were supplied. */
/**
 * When agents put BO titles only on steps[].inputs/outputs (or send an
 * activity-only chain), weave those BOs into the FLOW spine so apply does
 * not silently create activity→activity models.
 */
function pushBoUnique(chain: ProposedChainNode[], title: string | undefined): void {
  const t = (title ?? "").trim();
  if (!t) return;
  const last = chain[chain.length - 1];
  if (last?.kind === "businessObject" && last.title.toLowerCase() === t.toLowerCase()) {
    return;
  }
  chain.push({
    kind: "businessObject",
    title: t,
    objectType: "businessObject",
  });
}

function pushBoNode(chain: ProposedChainNode[], title: string, symbolId?: string): void {
  const t = title.trim();
  if (!t) return;
  const last = chain[chain.length - 1];
  if (last?.kind === "businessObject" && last.title.toLowerCase() === t.toLowerCase()) {
    if (symbolId && !last.symbolId) last.symbolId = symbolId;
    return;
  }
  chain.push({
    kind: "businessObject",
    title: t,
    objectType: "businessObject",
    ...(symbolId ? { symbolId } : {}),
  });
}

function enrichChainFromStepIo(
  chain: ProposedChainNode[],
  steps: ProposedStep[],
): ProposedChainNode[] {
  if (!chain.length) return chain;
  const byTitle = new Map(steps.map((s) => [s.title.trim().toLowerCase(), s]));
  const hasIo = steps.some((s) => (s.inputs?.length ?? 0) > 0 || (s.outputs?.length ?? 0) > 0);
  if (!hasIo) return chain;

  // Weave per activity even when the chain already has some BOs (avoid leftover activity→activity).
  // Deduplicate consecutive BOs so spine BO + step I/O with the same title do not double up.
  const out: ProposedChainNode[] = [];
  for (const node of chain) {
    if (node.kind === "businessObject") {
      pushBoNode(out, node.title, node.symbolId);
      continue;
    }
    if (node.kind !== "activity") {
      out.push(node);
      continue;
    }
    const step = byTitle.get(node.title.toLowerCase());
    for (const inp of step?.inputs ?? []) pushBoUnique(out, inp);
    out.push(node);
    for (const o of step?.outputs ?? []) pushBoUnique(out, o);
  }
  return out;
}

function applyReuseHints(chain: ProposedChainNode[], reuseHints?: Record<string, string>): void {
  if (!reuseHints) return;
  for (const node of chain) {
    if (node.symbolId) continue;
    const hit = reuseHints[node.title] ?? reuseHints[node.title.toLowerCase()];
    if (hit) node.symbolId = hit;
  }
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];

/** What `activities` says is added to the activities rebuilt from `steps`; nothing is dropped. */
function withDetails(
  fromSteps: ProposedActivityDetail[],
  sent: ProposedActivityDetail[],
): ProposedActivityDetail[] {
  const merged = fromSteps.map((activity) => {
    const detail = sent.find((d) => sameTitle(d.title, activity.title));
    if (!detail) return activity;
    return {
      ...detail,
      title: activity.title,
      performers: union(activity.performers, detail.performers),
      controlledBy: union(activity.controlledBy, detail.controlledBy),
      usedBy: union(activity.usedBy, detail.usedBy),
    };
  });
  // Kept even without a step, so that apply can refuse them by name.
  return [...merged, ...sent.filter((d) => !fromSteps.some((a) => sameTitle(a.title, d.title)))];
}

/** Activity details that no activity of the proposal would receive. */
export function unplacedActivityDetails(proposal: ModelProposal): string[] {
  const placed = [
    ...(proposal.chain ?? []).filter((n) => n.kind === "activity").map((n) => n.title),
    ...(proposal.branches ?? [])
      .filter((b) => (b.toKind ?? "activity") === "activity")
      .map((b) => b.toTitle),
  ];
  return (proposal.activities ?? [])
    .filter((a) => a.performers?.length || a.controlledBy?.length || a.usedBy?.length)
    .filter((a) => !placed.some((title) => sameTitle(title, a.title)))
    .map((a) => a.title);
}

/**
 * Normalize legacy/hand-built proposals, then run the same finalize checks as text-to-model
 * (alternation, namingChecks, repairHints) when a methodology pack is provided.
 */
export function normalizeProposal(proposal: ModelProposal, pack?: MethodologyPack): ModelProposal {
  let chain: ProposedChainNode[];
  let activities: ProposedActivityDetail[];
  const branches = proposal.branches ?? [];

  if (proposal.chain?.length && proposal.activities) {
    chain = enrichChainFromStepIo(proposal.chain, proposal.steps ?? []);
    applyReuseHints(chain, proposal.reuseHints);
    activities = proposal.activities;
  } else {
    chain = [];
    activities = [];
    for (const step of proposal.steps) {
      const ot = step.objectType.toLowerCase().replace(/[_\s-]/g, "");
      if (ot.includes("business") || ot === "businessobject") {
        pushBoUnique(chain, step.title);
      } else if (
        ot === "gateway" ||
        ot === "decision" ||
        ot === "vägval" ||
        ot === "vagval" ||
        ot === "eller" ||
        ot === "or" ||
        ot === "xor"
      ) {
        chain.push({
          kind: "or",
          title: step.title,
          objectType: "or",
        });
      } else if (ot === "and" || ot === "och") {
        chain.push({ kind: "and", title: step.title, objectType: "and" });
      } else if (ot === "join" || ot.includes("forbind") || ot.includes("förbind")) {
        // drop forbidden join
      } else {
        for (const inp of step.inputs ?? []) pushBoUnique(chain, inp);
        chain.push({
          kind: "activity",
          title: step.title,
          objectType: "activity",
        });
        activities.push({
          title: step.title,
          performers: step.performers ?? (step.performerTitle ? [step.performerTitle] : []),
          controlledBy: step.controlledBy ?? step.documents ?? [],
          usedBy: step.usedBy ?? [],
        });
        for (const o of step.outputs ?? []) pushBoUnique(chain, o);
      }
    }
    applyReuseHints(chain, proposal.reuseHints);
    activities = withDetails(activities, proposal.activities ?? []);
  }

  if (pack) {
    const finalized = finalizeProposal(
      pack,
      proposal.modelType,
      proposal.title,
      chain,
      activities,
      proposal.methodologyNotes ?? [],
      branches,
      proposal.secondaryOutputs ?? [],
    );
    return {
      ...finalized,
      reuseHints: proposal.reuseHints,
      nextSuggestedTools: proposal.nextSuggestedTools ?? finalized.nextSuggestedTools,
    };
  }

  const alternation = chainAlternationIssues(chain);
  const namingChecks = [...(proposal.namingChecks ?? [])];
  for (const msg of alternation) {
    namingChecks.push({
      title: proposal.title,
      objectType: "process",
      pass: false,
      hint: msg,
    });
  }
  return {
    ...proposal,
    processTitle: proposal.processTitle ?? proposal.title,
    chain,
    activities,
    branches,
    steps: stepsFromChain(chain, activities),
    namingChecks,
    ...(alternation.length
      ? {
          repairHints: [
            "Re-propose or fix chain alternation (BO ↔ activity) before apply.",
            ...alternation.slice(0, 5),
          ],
          suggestedPrefixedText: suggestedPrefixedFromChain(proposal.title, chain, branches),
        }
      : {}),
  };
}
