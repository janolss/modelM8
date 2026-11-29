import { createRequire } from "node:module";
import { loadConfig } from "./config.js";
import { loadRuntimeEnvironment } from "./environment.js";
import { loadMethodologyPack } from "./methodology/loader.js";

const require = createRequire(import.meta.url);

export function getPackageMetadata(): { version: string; engines: { node: string } } {
  return require("../package.json") as { version: string; engines: { node: string } };
}

export function runDoctor(): boolean {
  let ok = true;
  function report(status: "OK" | "WARN" | "FAIL", message: string): void {
    console.log(`${status} ${message}`);
    if (status === "FAIL") ok = false;
  }

  const metadata = getPackageMetadata();
  const minimum = /^>=(\d+)$/.exec(metadata.engines.node);
  if (!minimum || Number(process.versions.node.split(".")[0]) < Number(minimum[1])) {
    report("FAIL", `Node.js ${process.versions.node}; required: ${metadata.engines.node}`);
  } else {
    report("OK", `Node.js ${process.versions.node}; required: ${metadata.engines.node}`);
  }

  const env = loadRuntimeEnvironment();
  if (env.mode === "production") {
    report("OK", "dotenv loading disabled for packaged production");
  } else if (!env.error) {
    report("OK", "dotenv configuration loaded");
  } else if ((env.error as NodeJS.ErrnoException).code === "ENOENT") {
    report("WARN", "dotenv configuration not found; using environment variables");
  } else {
    report("FAIL", "dotenv configuration could not be read");
  }

  let missing = false;
  for (const name of ["TWO_C8_BASE_URL", "TWO_C8_API_KEY"]) {
    if (process.env[name]?.trim()) {
      report("OK", `${name} is set`);
    } else {
      report("FAIL", `${name} is missing`);
      missing = true;
    }
  }

  if (!missing) {
    try {
      loadConfig([]);
      report("OK", "application configuration accepted");
    } catch {
      report("FAIL", "application configuration invalid; check PORT");
    }
  }

  try {
    loadMethodologyPack(process.env.KNOWLEDGE_DIR?.trim() || undefined);
    report("OK", "methodology knowledge pack loaded");
  } catch {
    report("FAIL", "methodology knowledge pack could not be loaded; check KNOWLEDGE_DIR and files");
  }

  return ok;
}
