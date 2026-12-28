import type { MethodologyPack } from "../methodology/loader.js";
import {
  checkBusinessObjectValue,
  checkTitles,
  foreignTitleMarkers,
  isJointName,
  isPlaceholderPerformer,
  proseLanguage,
  resolveTitleLanguage,
} from "../methodology/rules-engine.js";
import { GraphError, readImsProposal } from "./ims-proposal.js";
import { repeatedObjectFindings } from "./process-review.js";
import { processWideDocumentChecks } from "./proposals/checks.js";

type Severity = "error" | "review" | "warning";
type Finding = {
  code: string;
  severity: Severity;
  path: string;
  observed: unknown;
  expected: string;
  fixes: string[];
  evidence: string[];
};
const norm = (s: string) => s.normalize("NFC").toLowerCase().trim().replace(/\s+/gu, " ");
const constraints = (s: string): string[] =>
  norm(s).match(
    /\d+(?:[.,]\d+)?|(?<!\p{L})(?:två|tre|fyra|fem|one|two|three|four|five|arbetsdag\w*|kalenderdag\w*|dagar|timmar|working days?|business days?|calendar days?|days?|hours?|unless|except|if|inte|ej|om|utom|undantag|not|before|after|före|efter)(?!\p{L})/gu,
  ) ?? [];

export function validateIms(pack: MethodologyPack, raw: unknown) {
  const findings: Finding[] = [];
  const add = (
    code: string,
    severity: Severity,
    path: string,
    observed: unknown,
    expected: string,
    fix: string,
    evidence: string[] = [],
  ) => findings.push({ code, severity, path, observed, expected, fixes: [fix], evidence });
  function result() {
    return {
      ok: !findings.some((f) => f.severity === "error"),
      needsReview: findings.some((f) => f.severity === "review"),
      findings,
    };
  }
  let p: ReturnType<typeof readImsProposal>;
  try {
    p = readImsProposal(raw);
  } catch (e) {
    if (!(e instanceof GraphError)) throw e;
    add(
      e.message,
      "error",
      e.path,
      e.observed,
      "Valid IMS v1 graph",
      "Correct the indicated field and revalidate.",
      e.evidence,
    );
    return result();
  }
  const sources = new Map(p.sources.map((s) => [s.id, s.quote]));
  const objects = new Map(p.objects.map((o) => [o.id, o]));
  const flow = p.relations.filter((r) => r.type === "FLOW");
  const incoming = (id: string) => flow.filter((r) => r.to === id);
  const outgoing = (id: string) => flow.filter((r) => r.from === id);
  const seen = new Set<string>();
  for (const r of p.relations) {
    const key = JSON.stringify([r.from, r.to, r.type, r.condition]);
    if (seen.has(key))
      add(
        "duplicate-relation",
        "error",
        `${r.id}/type`,
        r.type,
        "One relation per association",
        "Remove the duplicate.",
        r.evidence,
      );
    seen.add(key);
  }
  for (const item of [...p.activities, ...(p.gateways ?? []), ...p.objects, ...p.relations]) {
    if (!item.evidence.length)
      add(
        "missing-evidence",
        "error",
        `${item.id}/evidence`,
        [],
        "At least one passage",
        "Cite the relevant range.",
      );
  }
  for (const q of p.openQuestions)
    add(
      "open-question",
      "review",
      `${q.target}/${q.field}`,
      q.question,
      "Resolved evidence",
      "Check the source and answer the question.",
    );
  const named = [
    { ...p, id: p.processId, type: "process", evidence: [] as string[] },
    ...p.activities.map((a) => ({ ...a, type: "activity" })),
    ...p.objects,
    ...(p.gateways ?? []),
  ];
  const sourceNamed = ["role", "application", "core_document"];
  const names = p.objects.filter((o) => sourceNamed.includes(o.type)).map((o) => o.title);
  const withoutNames = (title: string) =>
    names.reduce(
      (rest, name) =>
        rest.replace(
          new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "giu"),
          " ",
        ),
      title,
    );
  for (const item of named) {
    for (const [lang, title] of [[p.language, item.title], ...Object.entries(item.titles ?? {})]) {
      const path =
        item.id + (title === item.title && lang === p.language ? "/title" : `/titles/${lang}`);
      for (const issue of checkTitles(
        pack,
        [{ title, objectType: item.type }],
        lang.split("_")[0],
      )) {
        const joined = isJointName(title);
        // An organisation often has roles, systems and documents with names in another language.
        // The source's own name is right, so the language is only pointed out.
        // The same holds for a sentence that mentions one of them.
        const properName =
          issue.rule === "title-language" &&
          (sourceNamed.includes(item.type) ||
            !checkTitles(
              pack,
              [{ title: withoutNames(title), objectType: item.type }],
              lang.split("_")[0],
            ).some((left) => left.rule === "title-language"));
        // A word that a source in the same language uses itself may be the house term.
        const primary = resolveTitleLanguage(pack, lang.split("_")[0]);
        const foreign = primary ? foreignTitleMarkers(pack, title, primary)?.words : undefined;
        const quoted = item.evidence.map((id) => sources.get(id) ?? "").join(" ");
        const houseTerm =
          issue.rule === "title-language" &&
          Boolean(foreign?.length) &&
          proseLanguage(pack, quoted) === primary &&
          foreign?.every((word) =>
            norm(quoted)
              .split(/[^\p{L}]+/u)
              .includes(word),
          );
        add(
          issue.rule,
          properName ? "warning" : joined || houseTerm ? "review" : "error",
          path,
          title,
          `Follow naming rules for ${item.type} (${lang})`,
          issue.hint,
          item.evidence,
        );
      }
      if (isJointName(title))
        add(
          "possible-list",
          "review",
          path,
          title,
          "One concept",
          "Check whether this is one established name.",
          item.evidence,
        );
      if (
        item.type === "role" &&
        (isPlaceholderPerformer(title) || /^\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+$/u.test(title))
      )
        add(
          "possible-person",
          "review",
          path,
          title,
          "A role or position",
          "Confirm the responsibility independently of the person.",
          item.evidence,
        );
    }
  }
  const bos = p.objects.filter((o) => o.type === "businessObject");
  for (const finding of repeatedObjectFindings(
    bos.map((o) => ({ symbolId: o.catalogId ?? norm(o.title), vertexId: o.id, title: o.title })),
    true,
  )) {
    for (const id of finding.vertexIds ?? [])
      add(
        finding.id,
        "error",
        `${id}/title`,
        objects.get(id)?.title,
        "One placement per business object",
        finding.suggestion ?? "Reuse the existing node.",
        objects.get(id)?.evidence,
      );
  }
  for (const o of p.objects) {
    if (!p.relations.some((r) => r.from === o.id || r.to === o.id))
      add(
        "unplaced-object",
        "error",
        `${o.id}/id`,
        o.title,
        "Object connected to the process",
        "Link the object or remove it.",
        o.evidence,
      );
    if (o.statement && o.type !== "requirement")
      add(
        "misclassified-requirement",
        "error",
        `${o.id}/type`,
        o.type,
        "Only a requirement carries a statement",
        "Create a separate requirement.",
        o.evidence,
      );
    if (o.type === "requirement") {
      const statement = o.statement ?? "";
      const quotes = o.evidence.map((id) => sources.get(id) ?? "").join(" ");
      if (!statement)
        add(
          "missing-statement",
          "error",
          `${o.id}/statement`,
          null,
          "Full requirement",
          "Restore the source sentence.",
          o.evidence,
        );
      else if (
        // Text from a PDF is often cut in the middle of a word, so the spaces are left out.
        !norm(quotes).replaceAll(" ", "").includes(norm(statement).replaceAll(" ", "")) ||
        constraints(quotes).some((t) => !constraints(statement).includes(t))
      )
        add(
          "requirement-fidelity",
          "review",
          `${o.id}/statement`,
          statement,
          "Keep numbers, units, exceptions and conditions",
          "Compare with the cited passage.",
          o.evidence,
        );
    }
    if (o.type === "businessObject") {
      for (const prev of incoming(o.id).length ? incoming(o.id) : [undefined]) {
        const check = checkBusinessObjectValue(
          pack,
          o.title,
          p.activities.find((a) => a.id === prev?.from)?.title,
        );
        if (!check.pass)
          add(
            check.rule ?? "business-object-value",
            check.rule === "status-echo" ? "warning" : "review",
            `${o.id}/title`,
            o.title,
            "Name the value produced",
            check.hint ?? "Describe the result.",
            o.evidence,
          );
      }
    }
  }
  const starts = bos.filter((o) => !incoming(o.id).length && outgoing(o.id).length);
  const ends = bos.filter((o) => incoming(o.id).length && !outgoing(o.id).length);
  const walk = (seeds: typeof bos, reverse: boolean) => {
    const reached = new Set(seeds.map((o) => o.id));
    for (const id of reached)
      for (const edge of reverse ? incoming(id) : outgoing(id))
        reached.add(reverse ? edge.from : edge.to);
    return reached;
  };
  const forward = walk(starts, false),
    back = walk(ends, true);
  if (!starts.length || !ends.length || !p.activities.length)
    add(
      "flow-boundaries",
      "error",
      `${p.processId}/relations`,
      [starts.length, ends.length],
      "Start, activity and end",
      "Connect value-bearing input and output objects.",
    );
  for (const node of [...bos, ...p.activities, ...(p.gateways ?? [])]) {
    if (!forward.has(node.id) || !back.has(node.id))
      add(
        "unreachable",
        "error",
        `${node.id}/id`,
        node.title,
        "Reachable from start and able to reach an end",
        "Connect the missing path.",
        node.evidence,
      );
  }
  for (const g of p.gateways ?? []) {
    const paths = outgoing(g.id);
    if (
      incoming(g.id).length !== 1 ||
      new Set(paths.map((r) => r.to)).size < 2 ||
      (g.type === "or" &&
        (paths.some((r) => !r.condition) ||
          new Set(paths.map((r) => norm(r.condition ?? ""))).size !== paths.length))
    )
      add(
        "gateway-paths",
        "error",
        `${g.id}/paths`,
        paths.map((r) => r.condition),
        "One input and distinct branches with conditions for OR",
        "Check each branch.",
        g.evidence,
      );
  }
  const details = p.activities.map((a) => {
    const ins = incoming(a.id),
      outs = outgoing(a.id);
    if (!ins.length || !outs.length)
      add(
        "activity-io",
        "error",
        `${a.id}/relations`,
        [ins.length, outs.length],
        "Both input and output",
        "Identify the value before and after the activity.",
        a.evidence,
      );
    if (ins.length > 1 && !a.inputMode)
      add(
        "input-logic",
        "warning",
        `${a.id}/inputMode`,
        ins.map((r) => objects.get(r.from)?.title ?? r.from),
        "Whether all inputs are needed or any one is enough",
        "Set inputMode to all or any.",
        a.evidence,
      );
    if (
      ins.some((i) =>
        outs.some(
          (o) =>
            i.from === o.to ||
            norm(objects.get(i.from)?.title ?? "") === norm(objects.get(o.to)?.title ?? ""),
        ),
      )
    )
      add(
        "same-io",
        "review",
        `${a.id}/relations`,
        a.title,
        "A meaningful change",
        "Compare input and output.",
        a.evidence,
      );
    const docs = (type: string) =>
      p.relations
        .filter((r) => r.to === a.id && r.type === type)
        .map((r) => objects.get(r.from))
        .filter((o) => o?.type === "core_document")
        .map((o) => o?.title ?? "");
    const usedBy = docs("IS_USED_BY");
    return {
      title: a.title,
      performers: [],
      controlledBy: docs("CONTROLS"),
      usedBy,
      usedByTypes: Object.fromEntries(usedBy.map((t) => [t, "core_document"])),
    };
  });
  for (const issue of processWideDocumentChecks(pack, details)) {
    const o = p.objects.find((o) => o.type === "core_document" && o.title === issue.title);
    if (o)
      add(
        "document-fan-out",
        "review",
        `${o.id}/title`,
        o.title,
        "Activity-specific document",
        issue.hint ?? "Check scope.",
        o.evidence,
      );
  }
  return result();
}
