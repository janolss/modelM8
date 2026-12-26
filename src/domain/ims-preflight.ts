import { lightNormType } from "../util/model-type-sets.js";

// Pass the resolved type list for the target model and repository. An empty
// list is not proof of support. No fallback from REQUIREMENT to CORE_DOCUMENT.
export function requireImsTypes(available: readonly string[], required: Iterable<string>) {
  const known = new Set(available.map((t) => lightNormType(t)));
  const missing = [...new Set(required)].filter((t) => !known.has(lightNormType(t)));
  if (missing.length) throw new Error(`missing-symbol-type: ${missing.join(", ")}`);
}
