import type { MethodologyPack } from "../../methodology/loader.js";
import { classifyUsedBy } from "../../methodology/rules-engine.js";
import { finalizeProposal } from "./checks.js";
import {
  ACTIVITY_HINTS,
  APP_HINTS,
  BO_HINTS,
  BRANCH_HINTS,
  capitalizeFirst,
  cleanTitle,
  DOC_HINTS,
  GATEWAY_HINTS,
  gatewayKind,
  gatewayObjectTypeFromLine,
  guessObjectType,
  hasPrefixedStructure,
  INPUT_HINTS,
  isFreeProseInPrefixedMode,
  isMetaOrInstructionLine,
  normalizeRole,
  OUTPUT_HINTS,
  PROCESS_TITLE,
  parseInlineActivityAnnotations,
  ROLE_HINTS,
  USED_BY_HINTS,
} from "./text.js";
import type {
  ModelProposal,
  ProposedActivityDetail,
  ProposedBranch,
  ProposedChainNode,
} from "./types.js";

/**
 * A proposal from prefixed lines (Process:, Aktivitet:, Output:, Vägval: …).
 */

export function proposeFromPrefixedLines(
  pack: MethodologyPack,
  text: string,
  modelType: string,
): ModelProposal {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let title = "Ny process";
  const chain: ProposedChainNode[] = [];
  const activities: ProposedActivityDetail[] = [];
  const branches: ProposedBranch[] = [];
  let pendingPerformers: string[] = [];
  let pendingGatewayTitle: string | undefined;
  /** Last exclusive vägval — accepts Ja:/Nej: even after spine Output/Activity cleared pending. */
  let lastExclusiveGatewayTitle: string | undefined;
  let gatewayBranchCount = 0;
  const docs: string[] = [];
  const usedBy: string[] = [];
  const usedByTypes: Record<string, string> = {};
  const guessedTypes = new Set<string>();
  const typeSources = (items: string[]) =>
    Object.fromEntries(
      items.map((u) => [u, guessedTypes.has(u) ? "guessed" : "explicit"]),
    ) as Record<string, "explicit" | "guessed">;
  /** Inputs buffer until the next activity (then flush before it). */
  const inputs: string[] = [];
  const skippedProse: string[] = [];
  /** Activity titles already claimed by Ja:/Nej: — skip duplicate Activity: on spine. */
  const branchTargetTitles = new Set<string>();
  /**
   * After a side branch (2nd+ Ja/Nej answer), suppress Output:/BO on the spine
   * so Nej-side artefacts do not flatten as consecutive BOs after the Ja terminal.
   * Instead attach them to the last side branch as outputTitle / secondaryOutputs.
   */
  let suppressSpineOutputs = false;
  /** Index into branches[] of the last side-branch (gatewayBranchCount > 1). */
  let lastSideBranchIndex: number | undefined;
  /** Process-level extras after the primary spine terminal (multi-output). */
  const secondaryOutputs: string[] = [];
  const strictPrefixed = hasPrefixedStructure(lines);

  const attachBranchOutput = (t: string) => {
    if (lastSideBranchIndex === undefined) return false;
    const b = branches[lastSideBranchIndex];
    if (!b) return false;
    if (!b.outputTitle) {
      b.outputTitle = t;
    } else {
      b.secondaryOutputs = [...(b.secondaryOutputs ?? []), t];
    }
    return true;
  };

  const flushBo = (t: string) => {
    chain.push({
      kind: "businessObject",
      title: t,
      objectType: "businessObject",
    });
  };

  const pushActivity = (stepTitle: string) => {
    chain.push({
      kind: "activity",
      title: stepTitle,
      objectType: "activity",
    });
    activities.push({
      title: stepTitle,
      performers: [...pendingPerformers],
      controlledBy: [...docs],
      usedBy: [...usedBy],
      usedByTypes: { ...usedByTypes },
      usedByTypeSource: typeSources(usedBy),
    });
    pendingPerformers = [];
    docs.length = 0;
    usedBy.length = 0;
    guessedTypes.clear();
    for (const k of Object.keys(usedByTypes)) delete usedByTypes[k];
  };

  const resolveBranchTarget = (
    raw: string,
  ): { title: string; kind: ProposedChainNode["kind"]; objectType: string } => {
    const t = raw.trim();
    if (/\?\s*$/.test(t)) {
      return { title: t, kind: "or", objectType: "or" };
    }
    // Explicit BO / Output: on a branch → treat as BO (will fail naming check; prefer activity)
    if (BO_HINTS.test(t) || OUTPUT_HINTS.test(t) || INPUT_HINTS.test(t)) {
      return {
        title: cleanTitle(t) || t,
        kind: "businessObject",
        objectType: "businessObject",
      };
    }
    if (/^(process|processmodell)\s*[:\-–]/i.test(t)) {
      return {
        title: cleanTitle(t),
        kind: "activity",
        objectType: "activity",
      };
    }
    return { title: cleanTitle(t) || t, kind: "activity", objectType: "activity" };
  };

  const pushActivityAnnotated = (
    stepTitle: string,
    extra?: {
      performers?: string[];
      usedBy?: string[];
      usedByTypes?: Record<string, string>;
      controlledBy?: string[];
    },
  ) => {
    for (const p of extra?.performers ?? []) {
      if (p && !pendingPerformers.includes(p)) pendingPerformers.push(p);
    }
    for (const d of extra?.controlledBy ?? []) {
      if (d && !docs.includes(d)) docs.push(d);
    }
    for (const u of extra?.usedBy ?? []) {
      if (u && !usedBy.includes(u)) {
        usedBy.push(u);
        if (!usedByTypes[u]) {
          const explicit = extra?.usedByTypes?.[u];
          usedByTypes[u] = explicit ?? classifyUsedBy(u);
          if (!explicit) guessedTypes.add(u);
        }
      }
    }
    pushActivity(stepTitle);
  };

  for (const line of lines) {
    if (isMetaOrInstructionLine(line)) {
      continue;
    }

    if (
      PROCESS_TITLE.test(line) ||
      (chain.length === 0 && !line.includes(":") && lines.indexOf(line) === 0)
    ) {
      if (PROCESS_TITLE.test(line) || lines.indexOf(line) === 0) {
        const cleaned = cleanTitle(line);
        if (cleaned && PROCESS_TITLE.test(line)) {
          title = cleaned;
          continue;
        }
        if (
          lines.indexOf(line) === 0 &&
          !ACTIVITY_HINTS.test(line) &&
          !GATEWAY_HINTS.test(line) &&
          !BRANCH_HINTS.test(line) &&
          !BO_HINTS.test(line) &&
          !OUTPUT_HINTS.test(line) &&
          !INPUT_HINTS.test(line)
        ) {
          title = cleaned || title;
          continue;
        }
      }
    }

    if (ROLE_HINTS.test(line)) {
      const roles = cleanTitle(line)
        .split(/\s*,\s*/)
        .map((r) => normalizeRole(r))
        .filter(Boolean);
      // Attach to the latest spine activity when RACI follows Activity: (Inera dialect)
      const lastAct = [...chain].reverse().find((n) => n.kind === "activity");
      if (lastAct) {
        const detail = activities.find(
          (a) => a.title.toLowerCase() === lastAct.title.toLowerCase(),
        );
        if (detail) {
          for (const r of roles) {
            if (r && !detail.performers.includes(r)) detail.performers.push(r);
          }
          continue;
        }
      }
      pendingPerformers.push(...roles);
      continue;
    }
    if (DOC_HINTS.test(line)) {
      docs.push(cleanTitle(line));
      continue;
    }
    if (APP_HINTS.test(line) || USED_BY_HINTS.test(line)) {
      const t = cleanTitle(line);
      usedBy.push(t);
      // 'Mall:' is explicit; a bare 'Används:' / 'Verktyg:' line is a system unless it names a document.
      usedByTypes[t] = APP_HINTS.test(line)
        ? "application"
        : /^mall\s*[:\-–]/i.test(line)
          ? "core_document"
          : classifyUsedBy(t);
      if (!APP_HINTS.test(line) && !/^mall\s*[:\-–]/i.test(line)) guessedTypes.add(t);
      continue;
    }
    // Explicit "Business object:" → spine BO immediately (document order)
    if (BO_HINTS.test(line)) {
      const t = cleanTitle(line);
      if (!t) continue;
      if (suppressSpineOutputs) {
        attachBranchOutput(t);
        continue;
      }
      // Multi-output: second+ BO after a spine BO → secondaryOutputs (not consecutive-BO fail)
      const last = chain[chain.length - 1];
      if (last?.kind === "businessObject") {
        secondaryOutputs.push(t);
        continue;
      }
      flushBo(t);
      continue;
    }
    if (INPUT_HINTS.test(line)) {
      if (suppressSpineOutputs) continue;
      const t = cleanTitle(line);
      if (t) inputs.push(t);
      continue;
    }
    // Output: flush immediately after the preceding activity — never buffer past the next one
    if (OUTPUT_HINTS.test(line)) {
      const t = cleanTitle(line);
      if (!t) continue;
      if (suppressSpineOutputs) {
        attachBranchOutput(t);
        continue;
      }
      const last = chain[chain.length - 1];
      if (last?.kind === "businessObject") {
        secondaryOutputs.push(t);
        continue;
      }
      flushBo(t);
      continue;
    }

    // Vägval / Regel / Gateway → always create as or/and (never objectType gateway)
    if (GATEWAY_HINTS.test(line)) {
      for (const inp of inputs) flushBo(inp);
      inputs.length = 0;
      const ot = gatewayObjectTypeFromLine(line);
      const kind = gatewayKind(ot);
      const stepTitle = cleanTitle(line);
      if (!stepTitle) continue;
      chain.push({ kind, title: stepTitle, objectType: ot });
      pendingGatewayTitle = kind === "or" || kind === "and" ? stepTitle : undefined;
      if (kind === "or") {
        lastExclusiveGatewayTitle = stepTitle;
      }
      gatewayBranchCount = 0;
      suppressSpineOutputs = false;
      continue;
    }

    // Ja: / Nej: after a vägval (prefer pending; fall back to last exclusive gateway)
    if (BRANCH_HINTS.test(line)) {
      const gatewayForBranch = pendingGatewayTitle ?? lastExclusiveGatewayTitle;
      if (!gatewayForBranch) {
        // No open vägval — ignore rather than inventing an activity
        continue;
      }
      const labelMatch = line.match(BRANCH_HINTS);
      const labelRaw = labelMatch?.[1] ?? "";
      const label = /^(ja|yes)$/i.test(labelRaw)
        ? "Ja"
        : /^(nej|no)$/i.test(labelRaw)
          ? "Nej"
          : capitalizeFirst(labelRaw);
      const targetRaw = line.replace(BRANCH_HINTS, "").trim();
      if (!targetRaw) continue;
      const annotated = parseInlineActivityAnnotations(targetRaw);
      const target = resolveBranchTarget(targetRaw);
      const activityTitle =
        target.kind === "activity" ? annotated.title || target.title : target.title;
      gatewayBranchCount += 1;
      branches.push({
        fromTitle: gatewayForBranch,
        label,
        toTitle: activityTitle,
        toKind: target.kind,
        objectType: target.objectType,
      });
      branchTargetTitles.add(activityTitle.toLowerCase());
      // First answer continues on the main spine; further answers are side branches only
      if (gatewayBranchCount === 1) {
        suppressSpineOutputs = false;
        if (target.kind === "or" || target.kind === "and") {
          chain.push({
            kind: target.kind,
            title: activityTitle,
            objectType:
              target.objectType === "gateway" || target.objectType === "or"
                ? "or"
                : target.objectType,
          });
          pendingGatewayTitle = activityTitle;
          lastExclusiveGatewayTitle = activityTitle;
          gatewayBranchCount = 0;
        } else if (target.kind === "businessObject") {
          flushBo(activityTitle);
        } else {
          pushActivityAnnotated(activityTitle, annotated);
        }
      } else {
        // Side branch: never on main chain; suppress following Output:/BO until next spine Activity
        suppressSpineOutputs = true;
        lastSideBranchIndex = branches.length - 1;
        if (target.kind === "activity") {
          const already = activities.some(
            (a) => a.title.toLowerCase() === activityTitle.toLowerCase(),
          );
          if (!already) {
            activities.push({
              title: activityTitle,
              performers: [...(annotated.performers ?? []), ...pendingPerformers],
              controlledBy: [...(annotated.controlledBy ?? []), ...docs],
              usedBy: [...(annotated.usedBy ?? []), ...usedBy],
              usedByTypes: { ...usedByTypes },
            });
            pendingPerformers = [];
            docs.length = 0;
            usedBy.length = 0;
            for (const k of Object.keys(usedByTypes)) delete usedByTypes[k];
          }
        }
      }
      continue;
    }

    // Strict prefix mode: skip free prose rather than inventing activities
    if (strictPrefixed && isFreeProseInPrefixedMode(line) && !ACTIVITY_HINTS.test(line)) {
      skippedProse.push(line.slice(0, 80));
      continue;
    }
    if (
      strictPrefixed &&
      !ACTIVITY_HINTS.test(line) &&
      !GATEWAY_HINTS.test(line) &&
      !BRANCH_HINTS.test(line) &&
      !ROLE_HINTS.test(line) &&
      !DOC_HINTS.test(line) &&
      !APP_HINTS.test(line) &&
      !USED_BY_HINTS.test(line) &&
      !line.includes(":") &&
      guessObjectType(line) === "activity"
    ) {
      skippedProse.push(line.slice(0, 80));
      continue;
    }

    const objectType = guessObjectType(line);
    if (objectType === "skip") continue;

    if (objectType === "or" || objectType === "and" || objectType === "gateway") {
      for (const inp of inputs) flushBo(inp);
      inputs.length = 0;
      const ot = objectType === "gateway" || objectType === "or" ? "or" : objectType;
      const kind = gatewayKind(ot);
      const stepTitle = cleanTitle(line);
      if (!stepTitle) continue;
      chain.push({ kind, title: stepTitle, objectType: ot });
      pendingGatewayTitle = kind === "or" || kind === "and" ? stepTitle : undefined;
      if (kind === "or") {
        lastExclusiveGatewayTitle = stepTitle;
      }
      gatewayBranchCount = 0;
      suppressSpineOutputs = false;
      continue;
    }

    if (objectType === "activity") {
      for (const inp of inputs) {
        if (!suppressSpineOutputs) flushBo(inp);
      }
      inputs.length = 0;

      const annotated = parseInlineActivityAnnotations(line);
      const actKey = annotated.title.toLowerCase();
      // Already placed via Ja:/Nej: — do not re-append on the spine (esp. Nej after Handover)
      if (branchTargetTitles.has(actKey)) {
        const onChain = chain.some(
          (n) => n.kind === "activity" && n.title.toLowerCase() === actKey,
        );
        if (onChain) {
          // Merge any extra performers onto existing activity detail
          const detail = activities.find((a) => a.title.toLowerCase() === actKey);
          if (detail) {
            for (const p of annotated.performers) {
              if (p && !detail.performers.includes(p)) detail.performers.push(p);
            }
          }
          suppressSpineOutputs = false;
        }
        // Side-branch target: keep suppressSpineOutputs so following Output: stays off spine
        pendingGatewayTitle = undefined;
        continue;
      }
      suppressSpineOutputs = false;
      pushActivityAnnotated(annotated.title, annotated);
      // Keep lastExclusiveGatewayTitle so a late Nej: still attaches
      pendingGatewayTitle = undefined;
    } else if (objectType === "businessObject") {
      const stepTitle = cleanTitle(line);
      if (stepTitle) {
        if (suppressSpineOutputs) {
          attachBranchOutput(stepTitle);
        } else {
          const last = chain[chain.length - 1];
          if (last?.kind === "businessObject") {
            secondaryOutputs.push(stepTitle);
          } else {
            flushBo(stepTitle);
          }
        }
      }
      // Do not clear lastExclusiveGatewayTitle — Nej: may follow Outputs on the Ja path
      pendingGatewayTitle = undefined;
    } else if (objectType === "role") {
      const roles = cleanTitle(line)
        .split(/\s*,\s*/)
        .map((r) => normalizeRole(r))
        .filter(Boolean);
      pendingPerformers.push(...roles);
    } else if (objectType === "core_document") {
      const stepTitle = cleanTitle(line);
      if (stepTitle) docs.push(stepTitle);
    } else if (objectType === "application") {
      const stepTitle = cleanTitle(line);
      if (stepTitle) {
        usedBy.push(stepTitle);
        usedByTypes[stepTitle] = "application";
      }
    }
  }

  for (const inp of inputs) flushBo(inp);
  inputs.length = 0;

  if (chain.length === 0) {
    for (const line of lines.slice(0, 20)) {
      if (isMetaOrInstructionLine(line)) continue;
      const objectType = guessObjectType(line);
      if (objectType === "skip" || objectType === "role") continue;
      if (objectType === "businessObject") {
        const t = cleanTitle(line);
        if (t && t !== title) flushBo(t);
        continue;
      }
      if (objectType === "activity") {
        const annotated = parseInlineActivityAnnotations(line);
        if (annotated.title && annotated.title !== title) {
          pushActivityAnnotated(annotated.title, annotated);
        }
      }
    }
  }

  return finalizeProposal(
    pack,
    modelType,
    title,
    chain,
    activities,
    [
      "Extracted from prefixed / structured lines (Output:/Business object: flushed in document order).",
      ...(branches.length
        ? ["Parsed vägval/gateway branches — review branches[].label (Ja/Nej) before apply."]
        : []),
      ...(skippedProse.length
        ? [
            `Skipped ${skippedProse.length} unprefixed prose line(s) in strict prefix mode (use Activity:/Output: or omit).`,
          ]
        : []),
      ...(secondaryOutputs.length
        ? [
            `secondaryOutputs=[${secondaryOutputs.join(", ")}] — stacked under primary terminal, not on spine alternation.`,
          ]
        : []),
    ],
    branches,
    secondaryOutputs,
  );
}
