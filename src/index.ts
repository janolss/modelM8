#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { getPackageMetadata, runDoctor } from "./doctor.js";
import { loadRuntimeEnvironment } from "./environment.js";
import { startHttpServer } from "./http.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--version" || args[0] === "doctor") {
    if (args.length !== 1) {
      throw new Error(`Usage: modelm8 ${args[0]}`);
    }
    if (args[0] === "--version") {
      console.log(getPackageMetadata().version);
    } else {
      process.exitCode = runDoctor() ? 0 : 1;
    }
    return;
  }

  loadRuntimeEnvironment();
  const config = loadConfig();
  if (config.transport === "http") {
    await startHttpServer(config);
    return;
  }

  const server = createServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `modelM8 (stdio) started (writes=${config.allowWrites}, deletes=${config.allowDeletes}, writeMode=${config.writeMode}, requireLock=${config.requireLockBeforeWrite}, unlockMode=${config.unlockMode})`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
