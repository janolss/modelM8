/**
 * An object is one thing in the repository, however many models show it. Two objects of the
 * same type with the same name, in any language, are one object stored twice.
 */

import { DECISION_TYPES } from "../util/model-type-sets.js";
import { stripSoftBreaks } from "../util/soft-breaks.js";
import { normalizeName } from "./duplicates.js";
import { normType } from "./reader/vertex-utils.js";

export type NamedObject = {
  uuid?: string;
  objectType?: string;
  titles?: Record<string, { title?: string } | undefined>;
};

export const sameName = (title: string) => normalizeName(stripSoftBreaks(title));

const namesOf = (object: NamedObject) =>
  new Set(
    Object.values(object.titles ?? {})
      .map((t) => sameName(t?.title ?? ""))
      .filter(Boolean),
  );

/**
 * The other objects of the same type that carry one of the names. A decision is a rule drawn
 * where the flow needs it, and several of them may well be called the same.
 */
export function twinsOf(
  all: NamedObject[],
  object: { uuid?: string; objectType?: string },
  names: Iterable<string>,
): NamedObject[] {
  const type = normType(object.objectType);
  if (DECISION_TYPES.has(type)) return [];
  const wanted = new Set([...names].map(sameName).filter(Boolean));
  return all.filter(
    (other) =>
      other.uuid !== object.uuid &&
      normType(other.objectType) === type &&
      [...namesOf(other)].some((name) => wanted.has(name)),
  );
}
