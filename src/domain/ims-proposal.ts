import { z } from "zod/v4";
import { requireImsTypes } from "./ims-preflight.js";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const text = z.string().regex(/\S/);
const language = z.string().regex(/^[a-z]{2}_[A-Z]{2}$/);
const titles = z.record(language, text);
const offset = z.int().nonnegative();
const named = {
  id,
  title: text,
  titles: titles.optional(),
  evidence: z.array(id),
  interpretation: text.optional(),
};
const source = z.strictObject({
  id,
  sourceId: id,
  textVersion: z.string().regex(/^[a-f0-9]{64}$/),
  section: text.optional(),
  startChar: offset,
  endChar: offset,
  quote: text,
});
const object = z.strictObject({
  ...named,
  type: z.enum(["businessObject", "role", "application", "core_document", "requirement"]),
  catalogId: id.optional(),
  documentRef: id.optional(),
  statement: text.optional(),
  /** Business object only: who delivers it from outside, or takes it over, in the source's words. */
  origin: text.optional(),
  recipient: text.optional(),
});
const activity = z.strictObject({
  ...named,
  /** How the work is done: steps, conditions and requirements that the overview does not show. */
  description: text.optional(),
  descriptions: titles.optional(),
  /** With several inputs: whether every one is needed or any one is enough. */
  inputMode: z.enum(["all", "any"]).optional(),
});
const relation = z.strictObject({
  id,
  from: id,
  to: id,
  type: z.enum(["FLOW", "RACI_RESPONSIBLE", "IS_USED_BY", "CONTROLS"]),
  condition: text.optional(),
  conditions: titles.optional(),
  interpretation: text.optional(),
  evidence: z.array(id),
});
export const imsV1 = z.strictObject({
  schemaVersion: z.literal(1),
  processId: id,
  revision: z.int().positive(),
  title: text,
  language,
  titles: titles.optional(),
  scope: text.optional(),
  sources: z.array(source),
  activities: z.array(activity),
  objects: z.array(object),
  gateways: z.array(z.strictObject({ ...named, type: z.enum(["or", "and"]) })).optional(),
  relations: z.array(relation),
  openQuestions: z.array(
    // A question holds the drawing back unless it says otherwise.
    z.strictObject({ id, target: id, field: id, question: text, blocking: z.boolean().optional() }),
  ),
});
export type ImsProposal = z.infer<typeof imsV1>;
export const imsSchema = z.toJSONSchema(imsV1, { reused: "ref" });

export class GraphError extends Error {
  constructor(
    code: string,
    readonly path: string,
    readonly observed: unknown,
    readonly evidence: string[] = [],
  ) {
    super(code);
  }
}

export function readImsProposal(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("schemaVersion" in raw) || raw.schemaVersion !== 1)
    throw new GraphError(
      "unknown-version",
      "schemaVersion",
      typeof raw === "object" && raw && "schemaVersion" in raw ? raw.schemaVersion : null,
    );
  const result = imsV1.safeParse(raw);
  if (!result.success) {
    const bad = result.error.issues.find((i) => i.path.at(-1) === "type");
    const issue = bad ?? result.error.issues[0];
    throw new GraphError(
      bad ? (bad.path[0] === "relations" ? "wrong-relation" : "unknown-type") : "invalid-schema",
      issue.path.join("/"),
      issue.message,
    );
  }
  const p = result.data;
  const nodes = new Map<string, string>();
  for (const a of p.activities) nodes.set(a.id, "activity");
  for (const o of p.objects) nodes.set(o.id, o.type);
  for (const g of p.gateways ?? []) nodes.set(g.id, g.type);
  const claims = [...p.activities, ...p.objects, ...(p.gateways ?? []), ...p.relations];
  const ids = [p.processId, ...[...claims, ...p.sources, ...p.openQuestions].map((v) => v.id)];
  const known = new Set(ids);
  if (known.size !== ids.length) {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id))
        throw new GraphError(
          "duplicate-id",
          `${id}/id`,
          id,
          claims.find((c) => c.id === id)?.evidence,
        );
      seen.add(id);
    }
  }
  const evidence = new Set(p.sources.map((s) => s.id));
  for (const s of p.sources)
    if (s.endChar - s.startChar !== [...s.quote].length)
      throw new GraphError("invalid-range", `${s.id}/endChar`, s.endChar, [s.id]);
  for (const c of claims)
    if (c.evidence.some((e) => !evidence.has(e)))
      throw new GraphError("unknown-reference", `${c.id}/evidence`, c.evidence, c.evidence);
  for (const q of p.openQuestions)
    if (!known.has(q.target)) throw new GraphError("unknown-reference", `${q.id}/target`, q.target);
  for (const r of p.relations) {
    const a = nodes.get(r.from),
      b = nodes.get(r.to);
    if (!a || !b)
      throw new GraphError(
        "unknown-reference",
        r.id + (!a ? "/from" : "/to"),
        !a ? r.from : r.to,
        r.evidence,
      );
    const allowed = (x: string, y: string) => {
      if (r.type === "FLOW")
        return (
          (x === "activity" && y === "businessObject") ||
          (x === "businessObject" && ["activity", "or", "and"].includes(y)) ||
          (["or", "and"].includes(x) && y === "activity")
        );
      if (y !== "activity") return false;
      if (r.type === "RACI_RESPONSIBLE") return x === "role";
      return x === "core_document" || x === (r.type === "CONTROLS" ? "requirement" : "application");
    };
    if (!allowed(a, b))
      throw new GraphError(
        allowed(b, a) ? "reversed" : "wrong-relation",
        `${r.id}/type`,
        r,
        r.evidence,
      );
  }
  const flow = p.relations.filter((r) => r.type === "FLOW");
  for (const a of p.activities)
    if (a.inputMode && flow.filter((r) => r.to === a.id).length < 2)
      throw new GraphError("wrong-input-mode", `${a.id}/inputMode`, a.inputMode, a.evidence);
  for (const o of p.objects) {
    const made = flow.some((r) => r.to === o.id);
    if (o.origin && (o.type !== "businessObject" || made))
      throw new GraphError("wrong-external", `${o.id}/origin`, o.origin, o.evidence);
    if (o.recipient && (o.type !== "businessObject" || !made))
      throw new GraphError("wrong-external", `${o.id}/recipient`, o.recipient, o.evidence);
  }
  return p;
}

// A draft can be stored even when this projection must not be published.
// Preserve the graph (including gateway conditions) alongside the per-activity view.
export function prepareImsModel(raw: unknown, available: readonly string[]) {
  const p = readImsProposal(raw);
  if (
    p.openQuestions.some((q) => q.blocking !== false) ||
    !p.activities.length ||
    [...p.activities, ...p.objects, ...(p.gateways ?? []), ...p.relations].some(
      (c) => !c.evidence.length,
    ) ||
    p.objects.some((o) => o.type === "requirement" && !o.statement)
  )
    throw Error("incomplete-draft");
  requireImsTypes(available, [
    "process",
    "activity",
    ...p.objects.map((o) => o.type),
    // A repository configuration names the gateway type "gateway"; its symbols
    // are decisions, and a type list may name the two branch kinds themselves.
    ...(p.gateways?.length
      ? [
          available.find((t) => ["gateway", "decision", "or", "and"].includes(t.toLowerCase())) ??
            "gateway",
        ]
      : []),
  ]);
  const gatewayInputs = new Map<string, string[]>();
  for (const g of p.gateways ?? []) {
    const incoming = p.relations.filter((r) => r.to === g.id);
    const outgoing = p.relations.filter((r) => r.from === g.id);
    if (
      !incoming.length ||
      outgoing.length < 2 ||
      (g.type === "or" && outgoing.some((r) => !r.condition))
    )
      throw Error("incomplete-draft");
    gatewayInputs.set(
      g.id,
      incoming.map((r) => r.from),
    );
  }
  const activities = p.activities.map((a) => {
    const incoming = p.relations.filter((r) => r.to === a.id);
    const refs = (type: string) =>
      p.objects.flatMap((o) => {
        const link = incoming.find((r) => r.type === type && r.from === o.id);
        return link ? [{ ...o, ...(link.condition ? { condition: link.condition } : {}) }] : [];
      });
    const inputs = incoming
      .filter((r) => r.type === "FLOW")
      .flatMap((r) => gatewayInputs.get(r.from) ?? [r.from]);
    const outputs = p.relations
      .filter((r) => r.from === a.id && r.type === "FLOW")
      .map((r) => r.to);
    if (!inputs.length || !outputs.length) throw Error("incomplete-draft");
    return {
      ...a,
      inputs,
      outputs,
      controlledBy: refs("CONTROLS"),
      usedBy: refs("IS_USED_BY"),
      performers: refs("RACI_RESPONSIBLE"),
    };
  });
  return { ...p, activities };
}
