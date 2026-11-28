import { readFileSync } from "node:fs";

export function loadJaineCompatibility() {
  const compatibility = JSON.parse(
    readFileSync(new URL("./jaine-compatibility.json", import.meta.url), "utf8"),
  );
  if (
    typeof compatibility.jaine !== "string" ||
    !/^=(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(compatibility.jaine) ||
    typeof compatibility.jaineRevision !== "string" ||
    !/^[0-9a-f]{40}$/.test(compatibility.jaineRevision)
  ) {
    throw new Error("Invalid JAIne compatibility version or revision");
  }
  return {
    jaine: compatibility.jaine,
    jaineRevision: compatibility.jaineRevision,
  };
}
