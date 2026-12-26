import { z } from "zod/v4";
import {
  ACTIVITY_TYPES,
  APPLICATION_TYPES,
  DOCUMENT_OBJECT_TYPES,
  lightNormType,
} from "../util/model-type-sets.js";

// K01: a dedicated two-activity fixture. Expectations come from the write receipt,
// independently of the canvas returned by 2c8. Never infer identity from labels.
const id = z.string().trim().min(1);
const ref = z.union([id, z.object({ uuid: id }).transform((v) => v.uuid)]);
const box = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
const vertex = z.object({
  uuid: id,
  objectType: id.optional(),
  labels: z.record(id, box).optional(),
  y: z.number(),
  height: z.number().positive(),
  symbol: z.union([id, z.object({ uuid: id, objectType: id.optional() })]),
});
const input = z.object({
  activities: z.tuple([id, id]),
  application: id,
  requirement: id,
  document: id,
  canvas: z.object({
    vertices: z.array(vertex),
    edges: z.array(
      z.object({
        fromVertex: ref,
        toVertex: ref,
        edgeType: id,
        hideArrow: z.boolean().optional(),
        uuid: id.optional(),
      }),
    ),
  }),
});

export function checkActivityProbe(snapshot: unknown) {
  const { activities, application, requirement, document, canvas } = input.parse(snapshot);
  const vertices = new Map(canvas.vertices.map((v) => [v.uuid, v]));
  if (
    vertices.size !== canvas.vertices.length ||
    new Set(activities).size !== 2 ||
    new Set([application, requirement, document]).size !== 3
  ) {
    throw new Error("Expected unique placement IDs, two activities and three distinct symbol IDs");
  }
  const findings: string[] = [];
  for (const [i, a] of canvas.vertices.entries()) {
    for (const b of canvas.vertices.slice(i + 1)) {
      for (const [lang, r] of Object.entries(a.labels ?? {})) {
        const s = b.labels?.[lang];
        if (
          s &&
          Math.min(r.x + r.width, s.x + s.width) > Math.max(r.x, s.x) &&
          Math.min(r.y + r.height, s.y + s.height) > Math.max(r.y, s.y)
        )
          findings.push(`label-overlap:${lang}:${a.uuid}:${b.uuid}`);
      }
    }
  }
  const observed: Array<{
    symbol: string;
    placement: string;
    activity: string;
    objectType: string;
    edgeType: string;
    edgeId?: string;
    gap: number;
  }> = [];
  type Vertex = z.infer<typeof vertex>;
  const type = (v: Vertex) =>
    typeof v.symbol === "string" ? v.objectType : (v.symbol.objectType ?? v.objectType);
  const symbol = (v: Vertex) => (typeof v.symbol === "string" ? v.symbol : v.symbol.uuid);
  const expected = [
    { id: application, types: APPLICATION_TYPES, edges: ["IS_USED_BY", "IS_USED_BY"] },
    { id: requirement, types: new Set(["requirement", "krav"]), edges: ["CONTROLS", "CONTROLS"] },
    { id: document, types: DOCUMENT_OBJECT_TYPES, edges: ["CONTROLS", "IS_USED_BY"] },
  ];
  for (const activity of activities) {
    const v = vertices.get(activity);
    if (!v || !ACTIVITY_TYPES.has(lightNormType(type(v))))
      findings.push(`invalid-activity:${activity}`);
  }
  for (const item of expected) {
    const placements = canvas.vertices.filter((v) => symbol(v) === item.id);
    if (placements.length !== 2) findings.push(`placement-count:${item.id}`);
    const targets = new Set<string>();
    for (const v of placements) {
      const objectType = type(v) ?? "";
      if (
        !item.types.has(lightNormType(objectType)) ||
        (v.objectType && !item.types.has(lightNormType(v.objectType)))
      )
        findings.push(`wrong-type:${v.uuid}`);
      const links = canvas.edges.filter((e) => e.fromVertex === v.uuid || e.toVertex === v.uuid);
      if (links.length !== 1) findings.push(`link-count:${v.uuid}`);
      for (const edge of links) {
        if (edge.hideArrow) findings.push(`hidden-arrow:${v.uuid}`);
        if (edge.fromVertex !== v.uuid) {
          findings.push(`reversed:${v.uuid}`);
          continue;
        }
        const target = vertices.get(edge.toVertex);
        const index = activities.indexOf(edge.toVertex);
        if (!target || index < 0 || targets.has(edge.toVertex)) {
          findings.push(`wrong-target:${v.uuid}`);
          continue;
        }
        targets.add(edge.toVertex);
        const relation = item.edges[index];
        if (lightNormType(edge.edgeType) !== lightNormType(relation))
          findings.push(`wrong-relation:${v.uuid}`);
        const gap =
          relation === "CONTROLS" ? target.y - v.y - v.height : v.y - target.y - target.height;
        if (gap <= 0) findings.push(`wrong-side:${v.uuid}`);
        observed.push({
          symbol: item.id,
          placement: v.uuid,
          activity: target.uuid,
          edgeId: edge.uuid,
          edgeType: edge.edgeType,
          objectType,
          gap,
        });
      }
    }
    for (const activity of activities)
      if (!targets.has(activity)) findings.push(`missing:${item.id}:${activity}`);
  }
  return { ok: findings.length === 0, findings, observed };
}
