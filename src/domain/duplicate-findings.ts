import type { FlowStep } from "../api/types.js";
import { type NamedObject, twinsOf } from "./object-twins.js";
import type { ReviewFinding } from "./process-review.js";

/**
 * The model's objects that the repository holds twice. A twin that no model shows is left
 * alone: nobody can mistake it, and a finding could not be settled by correcting this model.
 */
export async function duplicateObjectFindings(
  steps: FlowStep[],
  objects: NamedObject[],
  inUse: (symbolId: string) => Promise<boolean>,
): Promise<ReviewFinding[]> {
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    const object = objects.find((o) => o.uuid === step.symbolId);
    if (!object?.uuid || seen.has(object.uuid)) continue;
    seen.add(object.uuid);
    const names = Object.values(object.titles ?? {}).map((t) => t?.title ?? "");
    for (const twin of twinsOf(objects, object, names)) {
      if (!twin.uuid || !(await inUse(twin.uuid))) continue;
      const title = step.title ?? names[0] ?? "?";
      findings.push({
        id: "duplicate-object",
        severity: "error",
        category: "methodology",
        message: `"${title}" is stored as two objects (${object.uuid} on this model and ${twin.uuid}). An object is stored once and may be shown in many places.`,
        suggestion: `Show the other object here instead: retarget_vertex_symbol to ${twin.uuid}. Give one of them another name only if they really are different things.`,
        titles: [title],
        vertexIds: step.vertexId ? [step.vertexId] : [],
      });
      break;
    }
  }
  return findings;
}
