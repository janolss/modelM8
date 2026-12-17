import type { MethodologyPack } from "../../methodology/loader.js";
import {
  checkBusinessObjectValue,
  checkNaming,
  methodologyNotesForObject,
} from "../../methodology/rules-engine.js";
import type {
  ModelProposal,
  ProposedActivityDetail,
  ProposedBranch,
  ProposedChainNode,
  ProposedStep,
} from "./types.js";

/**
 * Checks on a proposal and the step it becomes final: naming, detail level, alternation and
 * process-wide documents.
 */

export function stepsFromChain(
  chain: ProposedChainNode[],
  activities: ProposedActivityDetail[],
): ProposedStep[] {
  const byTitle = new Map(activities.map((a) => [a.title.toLowerCase(), a]));
  return chain.map((node) => {
    if (node.kind === "activity") {
      const detail = byTitle.get(node.title.toLowerCase());
      return {
        title: node.title,
        objectType: "activity",
        performers: detail?.performers,
        performerTitle: detail?.performers?.[0],
        controlledBy: detail?.controlledBy,
        usedBy: detail?.usedBy,
        documents: detail?.controlledBy,
      };
    }
    return {
      title: node.title,
      objectType: node.objectType,
    };
  });
}

/**
 * Documents (controlledBy, or a mall on the used-by list) repeated on half of the activities are
 * process-wide: they belong on the process symbol, not as a satellite under every step. The same
 * rule review_process_model applies after the build, caught here before anything is built.
 */
export function processWideDocumentChecks(
  pack: MethodologyPack | undefined,
  activities: ProposedActivityDetail[],
): ModelProposal["namingChecks"] {
  if (activities.length < 3) return [];
  const count = new Map<string, { title: string; n: number }>();
  const bump = (title: string) => {
    const key = title.trim().toLowerCase();
    const cur = count.get(key) ?? { title: title.trim(), n: 0 };
    cur.n++;
    count.set(key, cur);
  };
  for (const a of activities) {
    for (const d of new Set((a.controlledBy ?? []).map((x) => x.trim()))) bump(d);
    for (const u of new Set((a.usedBy ?? []).map((x) => x.trim()))) {
      if (a.usedByTypes?.[u] === "core_document") bump(u);
    }
  }
  const half = Math.max(3, Math.ceil(activities.length / 2));
  const hint =
    pack?.naming?.rules?.find((r) => r.id === "process-wide-document-fan-out")?.hint?.trim() ??
    "A document that applies to most steps belongs on the process, not under every activity.";
  return [...count.values()]
    .filter((d) => d.n >= half)
    .map((d) => ({
      title: d.title,
      objectType: "core_document",
      pass: false,
      hint: `"${d.title}" is on ${d.n} of ${activities.length} activities. ${hint}`,
      rule: "process-wide-document-fan-out",
    }));
}

/**
 * detail-level: many activities is a warning to consider whether the level is too detailed, never a
 * rule. Signals: the activity count, one role on almost every activity (no handovers), and business
 * objects that are status echoes rather than deliverables. Limits and hint come from naming.yaml.
 */
export function detailLevelAdvice(
  pack: MethodologyPack | undefined,
  processTitle: string,
  activities: ProposedActivityDetail[],
  namingChecks: ModelProposal["namingChecks"],
  boCount: number,
): NonNullable<ModelProposal["advisories"]> {
  const rule = pack?.naming?.rules?.find((r) => r.id === "detail-level");
  const lim = rule?.limits ?? {};
  const toReview = lim.activitiesToReview ?? 10;
  const share = lim.sameRoleShare ?? 0.8;
  const roleMin = lim.sameRoleMinActivities ?? 5;
  const n = activities.length;
  const signals: string[] = [];
  const few = lim.activitiesFew ?? 3;
  if (n >= toReview) signals.push(`${n} activities`);
  else if (n > 0 && n <= few)
    signals.push(
      `only ${n} activities: the process may be cut too small or continue in the next part of the source`,
    );
  const withRole = activities.filter((a) => (a.performers ?? []).length > 0);
  if (withRole.length >= roleMin) {
    const count = new Map<string, number>();
    for (const a of withRole)
      for (const p of new Set(a.performers)) count.set(p, (count.get(p) ?? 0) + 1);
    const [role, k] = [...count.entries()].sort((x, y) => y[1] - x[1])[0] ?? ["", 0];
    if (role && k / withRole.length >= share) {
      signals.push(
        `"${role}" performs ${k} of ${withRole.length} activities with a role, so few handovers between roles`,
      );
    }
  }
  const echoes = namingChecks.filter((c) => c.pass === false && c.rule === "status-echo").length;
  if (boCount >= 3 && echoes >= Math.ceil(boCount / 2)) {
    signals.push(
      `${echoes} of ${boCount} business objects echo the activity instead of naming a deliverable`,
    );
  }
  if (!signals.length) return [];
  const hint =
    rule?.hint?.replace(/\s+/g, " ").trim() ??
    "Consider whether the level is too detailed (a warning, not an error). Raise the level or split into subprocesses.";
  return [
    {
      rule: "detail-level",
      title: processTitle,
      severity: rule?.severity ?? "warning",
      hint: `${signals.join("; ")}. ${hint}`,
    },
  ];
}

function buildNamingChecks(
  pack: MethodologyPack,
  chain: ProposedChainNode[],
  activities: ProposedActivityDetail[],
  branches: ProposedBranch[] = [],
): ModelProposal["namingChecks"] {
  const checks: ModelProposal["namingChecks"] = [];
  let previousActivityTitle: string | undefined;
  for (const node of chain) {
    if (node.kind === "businessObject") {
      const c = checkBusinessObjectValue(pack, node.title, previousActivityTitle);
      checks.push({
        title: node.title,
        objectType: node.objectType,
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
    } else if (node.kind === "or" || node.kind === "and") {
      const c = checkNaming(pack, node.objectType, node.title);
      checks.push({
        title: node.title,
        objectType: node.objectType,
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
    } else {
      const c = checkNaming(pack, node.objectType, node.title);
      checks.push({
        title: node.title,
        objectType: node.objectType,
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
      previousActivityTitle = node.title;
    }
  }
  for (const b of branches) {
    const ot = b.objectType ?? (b.toKind === "businessObject" ? "businessObject" : "activity");
    if (ot === "or" || ot === "gateway" || ot === "decision" || b.toKind === "or") {
      const c = checkNaming(pack, "or", b.toTitle);
      checks.push({
        title: b.toTitle,
        objectType: "or",
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
    }
  }
  for (const act of activities) {
    for (const p of act.performers) {
      const c = checkNaming(pack, "role", p);
      checks.push({
        title: p,
        objectType: "role",
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
    }
    for (const d of act.controlledBy) {
      const c = checkNaming(pack, "core_document", d);
      checks.push({
        title: d,
        objectType: "core_document",
        pass: c.pass,
        hint: c.hint,
        rule: c.rule,
      });
    }
    for (const u of act.usedBy) {
      const ot = act.usedByTypes?.[u] ?? "application";
      const c = checkNaming(pack, ot, u);
      checks.push({ title: u, objectType: ot, pass: c.pass, hint: c.hint, rule: c.rule });
    }
  }
  return checks;
}

/**
 * FLOW spine should alternate BO ↔ activity (gateway/or/and may sit between).
 * Flags consecutive same-kind spine nodes and bogus "Output: …" activity titles.
 */
export function chainAlternationIssues(chain: ProposedChainNode[]): string[] {
  const issues: string[] = [];
  const spine = chain.filter(
    (n) =>
      n.kind === "businessObject" || n.kind === "activity" || n.kind === "or" || n.kind === "and",
  );
  for (let i = 1; i < spine.length; i++) {
    const prev = spine[i - 1];
    const cur = spine[i];
    if (prev.kind === "activity" && cur.kind === "activity") {
      issues.push(
        `Consecutive activities without BO: "${prev.title}" → "${cur.title}". Insert a value/artefact BO between them.`,
      );
    }
    if (prev.kind === "businessObject" && cur.kind === "businessObject") {
      issues.push(
        `Consecutive business objects without activity: "${prev.title}" → "${cur.title}". Insert an activity between them.`,
      );
    }
  }
  for (const n of spine) {
    if (n.kind === "activity" && /^(output|input|resultat)\s*[:\-–]/i.test(n.title.trim())) {
      issues.push(
        `Activity title looks like a BO label ("${n.title}"). Use Business object:/Output: for artefacts; keep activities as infinitive verb + noun.`,
      );
    }
  }
  return issues;
}

/** Build a re-propose template from a broken chain (document order preserved). */
export function suggestedPrefixedFromChain(
  title: string,
  chain: ProposedChainNode[],
  branches: ProposedBranch[],
): string {
  const lines: string[] = [`Process: ${title}`];
  for (const n of chain) {
    if (n.kind === "activity") lines.push(`Activity: ${n.title}`);
    else if (n.kind === "businessObject") lines.push(`Output: ${n.title}`);
    else if (n.kind === "or" || n.kind === "and") {
      lines.push(`Vägval: ${n.title}`);
    }
  }
  for (const b of branches) {
    const label = b.label ?? "Ja";
    lines.push(`${label}: ${b.toTitle}`);
  }
  lines.push(
    "",
    "# Fix: keep Activity: then Output:/Business object: in document order (never buffer Outputs past the next Activity).",
    "# Vägval Nej must name a real activity (not Output: …); put the BO on its own Output: line after that activity.",
  );
  return lines.join("\n");
}

export function finalizeProposal(
  pack: MethodologyPack,
  modelType: string,
  title: string,
  chain: ProposedChainNode[],
  activities: ProposedActivityDetail[],
  extraNotes: string[] = [],
  branches: ProposedBranch[] = [],
  secondaryOutputs: string[] = [],
): ModelProposal {
  const steps = stepsFromChain(chain, activities);
  const hasGateway = chain.some((n) => n.kind === "or" || n.kind === "and") || branches.length > 0;
  const alternation = chainAlternationIssues(chain);
  const namingChecks = buildNamingChecks(pack, chain, activities, branches);
  for (const msg of alternation) {
    namingChecks.push({
      title,
      objectType: "process",
      pass: false,
      hint: msg,
    });
  }
  // The same document on half of the activities (or more) belongs on the process, not on each step.
  namingChecks.push(...processWideDocumentChecks(pack, activities));
  const advisories = detailLevelAdvice(
    pack,
    title,
    activities,
    namingChecks,
    chain.filter((n) => n.kind === "businessObject").length,
  );
  // Vägval branches must target activities (not BO / "Output: …")
  for (const b of branches) {
    if (b.toKind === "businessObject" || /^(output|input)\s*[:\-–]/i.test(b.toTitle.trim())) {
      namingChecks.push({
        title: b.toTitle,
        objectType: "or",
        pass: false,
        hint: `Vägval branch "${b.label ?? "?"}" → "${b.toTitle}" must be a real activity (never BO / Output:…). Pattern: activity → BO → or → next activity.`,
      });
    }
  }
  const gatewayTitles = new Set(
    chain.filter((n) => n.kind === "or").map((n) => n.title.toLowerCase()),
  );
  const incompleteVagval: string[] = [];
  for (const gw of gatewayTitles) {
    const answers = branches.filter((b) => b.fromTitle.toLowerCase() === gw);
    const labels = new Set(answers.map((b) => (b.label ?? "").toLowerCase()));
    if (answers.length === 1 || (answers.length > 0 && !labels.has("nej") && !labels.has("no"))) {
      incompleteVagval.push(
        `Vägval "${answers[0]?.fromTitle ?? gw}" has ${answers.length} branch(es) — add Nej: <activity> (side branch, not on main chain after later BOs).`,
      );
    }
  }
  const repairHints =
    alternation.length > 0 || incompleteVagval.length > 0
      ? [
          ...(alternation.length
            ? [
                "Re-propose with strict prefixes only (Activity:/Output:/Business object:/Vägval:/Ja:/Nej:).",
                "Each Output: belongs to the Activity: immediately above it — do not reorder.",
                "Nej: must be an activity title (Close… / Handle…), never Output:…",
                "Omit free prose / chain notes — they become false activities.",
                ...alternation.slice(0, 5),
              ]
            : []),
          ...incompleteVagval,
        ]
      : undefined;
  const suggestedPrefixedText =
    alternation.length > 0 ? suggestedPrefixedFromChain(title, chain, branches) : undefined;
  return {
    modelType,
    title,
    processTitle: title,
    chain,
    activities,
    branches: branches.length ? branches : undefined,
    ...(secondaryOutputs.length ? { secondaryOutputs } : {}),
    steps,
    ...(repairHints ? { repairHints } : {}),
    ...(suggestedPrefixedText ? { suggestedPrefixedText } : {}),
    methodologyNotes: [
      ...methodologyNotesForObject(pack, "process"),
      ...methodologyNotesForObject(pack, "businessObject"),
      "Proposal includes FLOW chain (business objects + activities), RACI performers, CONTROLS and IS_USED_BY.",
      "FLOW business objects name value created (artefact/capability/outcome), not status echoes of the activity.",
      "Chain must alternate BO ↔ activity (vägval/or may sit between). Fix failing namingChecks — do not hand-build JSON as first response; re-propose corrected text (MCP_DEBUG → TOOL-FRICTION if you still bypass).",
      "Extra Output: after the primary terminal (or under Nej) become secondaryOutputs / branch.outputTitle — not consecutive spine BOs.",
      ...(hasGateway
        ? [
            ...methodologyNotesForObject(pack, "gateway"),
            "Vägval = Regel (Eller) = objectType or (NOT gateway). Call resolve_branching_object_type. Ja/Nej on branches[].label. NEVER join.",
          ]
        : []),
      ...(alternation.length
        ? [
            "ERROR: chain alternation failed — fix prefixed text and propose again before apply.",
            "See repairHints + suggestedPrefixedText; do not bypass propose for the whole area after two fails on one model.",
          ]
        : []),
      "Review failing namingChecks for business objects before apply_model_proposal.",
      "Pass reuseHints { title → symbolId } from CATALOG / search_symbols into apply_model_proposal to avoid ZZ_ orphans.",
      ...extraNotes,
    ],
    namingChecks,
    ...(advisories.length ? { advisories } : {}),
    nextSuggestedTools: [
      "resolve_branching_object_type",
      "validate_against_methodology",
      "search_symbols",
      "apply_model_proposal",
    ],
  };
}
