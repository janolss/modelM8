/**
 * The shape of a model proposal: chain, steps, branches and activity details.
 */

/** Node on the main FLOW spine (business object, activity, or rule/gateway). */
export interface ProposedChainNode {
  /** kind "or" = exclusive Regel (Eller); create objectType is "or". */
  kind: "businessObject" | "activity" | "or" | "and";
  title: string;
  objectType: string;
  /** Optional existing symbol UUID (handoff / CATALOG reuse). Prefer over create. */
  symbolId?: string;
}

/** Per-activity relations outside the FLOW spine. */
export interface ProposedActivityDetail {
  title: string;
  performers: string[];
  /** CORE_DOCUMENT or requirement titles linked with CONTROLS. */
  controlledBy: string[];
  /** Object type per controlledBy title that is not a core_document (a requirement). */
  controlledByTypes?: Record<string, string>;
  /** APPLICATION or CORE_DOCUMENT titles linked with IS_USED_BY. */
  usedBy: string[];
  /** Object type hint per usedBy title (default application vs core_document). */
  usedByTypes?: Record<string, string>;
  /**
   * Where each usedBy type came from: "explicit" (Mall:, a "— mall:" key, "System:") or "guessed"
   * (a plain "används:" item typed by its words). Say the type in the text to remove a guess.
   */
  usedByTypeSource?: Record<string, "explicit" | "guessed">;
}

/**
 * Branch from a gateway (Regel Eller/vägval). Main-path answers that continue
 * the chain should also appear here so FLOW edge labels (Ja/Nej) are applied.
 * Side-path targets not in `chain` are created below the gateway on apply.
 */
export interface ProposedBranch {
  fromTitle: string;
  /** Answer on the FLOW edge label, e.g. Ja / Nej. */
  label?: string;
  toTitle: string;
  toKind?: "businessObject" | "activity" | "or" | "and" | "process";
  objectType?: string;
  /** Primary value artefact for a side-branch activity (from Output: while suppressSpineOutputs). */
  outputTitle?: string;
  /** Extra branch terminals stacked under the primary (not on FLOW spine). */
  secondaryOutputs?: string[];
}

/** Legacy step shape kept for backward-compatible apply/Zod. */
export interface ProposedStep {
  title: string;
  objectType: string;
  performerTitle?: string;
  performers?: string[];
  inputs?: string[];
  outputs?: string[];
  documents?: string[];
  controlledBy?: string[];
  usedBy?: string[];
}

export interface ModelProposal {
  modelType: string;
  title: string;
  /** Process chevron title (defaults to title). */
  processTitle?: string;
  /** Ordered FLOW chain: BO → activity → BO → … (may include gateway/and). Never join. */
  chain?: ProposedChainNode[];
  /** Activity-level RACI / CONTROLS / IS_USED_BY. */
  activities?: ProposedActivityDetail[];
  /** Vägval/gateway branch edges (optional Ja/Nej labels). */
  branches?: ProposedBranch[];
  /**
   * Extra terminal BOs stacked under the primary spine output (multi-output).
   * Not part of chain alternation — apply places them as secondaryOutputs.
   */
  secondaryOutputs?: string[];
  /** Derived/legacy linear steps (compat). */
  steps: ProposedStep[];
  /**
   * Title → existing symbol UUID (from CATALOG / search_symbols).
   * apply_model_proposal seeds its cache from this before create.
   */
  reuseHints?: Record<string, string>;
  methodologyNotes: string[];
  /**
   * Warnings to consider, not errors to fix (for example detail-level). Shown as they are; they do
   * not block apply_model_proposal and are not part of namingChecks.
   */
  advisories?: Array<{ rule: string; title: string; severity: string; hint: string }>;
  namingChecks: Array<{
    title: string;
    objectType: string;
    pass: boolean;
    hint?: string;
    /** Stable id of the failed rule (status-echo, document-as-object, joint-name, title-length, …). */
    rule?: string;
  }>;
  /** When alternation fails: short repair tips for the agent. */
  repairHints?: string[];
  /** When alternation fails: suggested prefixed text to re-propose. */
  suggestedPrefixedText?: string;
  nextSuggestedTools: string[];
}
