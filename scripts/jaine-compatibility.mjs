import { readFileSync } from "node:fs";

export function validateJaineCompatibility(compatibility) {
  if (
    !compatibility ||
    typeof compatibility !== "object" ||
    (compatibility.additionalJaine !== undefined && !Array.isArray(compatibility.additionalJaine))
  ) {
    throw new Error("Invalid JAIne compatibility metadata");
  }
  const primary = {
    jaine: compatibility.jaine,
    jaineRevision: compatibility.jaineRevision,
  };
  const versions = new Set();
  const revisions = new Set();
  const additional = compatibility.additionalJaine?.map((entry) => ({
    jaine: entry?.jaine,
    jaineRevision: entry?.jaineRevision,
  }));
  for (const entry of [primary, ...(additional ?? [])]) {
    if (
      typeof entry.jaine !== "string" ||
      !/^=(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(entry.jaine) ||
      typeof entry.jaineRevision !== "string" ||
      !/^[0-9a-f]{40}$/.test(entry.jaineRevision) ||
      versions.has(entry.jaine) ||
      revisions.has(entry.jaineRevision)
    ) {
      throw new Error("Invalid or duplicate JAIne compatibility version or revision");
    }
    versions.add(entry.jaine);
    revisions.add(entry.jaineRevision);
  }
  return additional === undefined ? primary : { ...primary, additionalJaine: additional };
}

export function loadJaineCompatibility() {
  return validateJaineCompatibility(
    JSON.parse(readFileSync(new URL("./jaine-compatibility.json", import.meta.url), "utf8")),
  );
}
