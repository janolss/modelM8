/** Run with node --import tsx scripts/check-ims-activity-probe.mjs < snapshot.json */
import { readFileSync } from "node:fs";
import { checkActivityProbe } from "../src/domain/ims-activity-probe.ts";

try {
  const result = checkActivityProbe(JSON.parse(readFileSync(0, "utf8")));
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof SyntaxError ? "Invalid JSON" : error.message);
  process.exitCode = 2;
}
