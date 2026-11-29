#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { runDoctor } from "./doctor.js";
import { loadRuntimeEnvironment } from "./environment.js";
import { startHttpServer } from "./http.js";
import { getPackageMetadata } from "./package-metadata.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--version" || args[0] === "doctor") {
    if (args[0] === "--version") {
      if (args.length !== 1) throw new Error("Usage: modelm8 --version");
      console.log(getPackageMetadata().version);
    } else {
      if (args.length > 2 || (args.length === 2 && args[1] !== "--check-connection")) {
        throw new Error("Usage: modelm8 doctor [--check-connection]");
      }
      process.exitCode = (await runDoctor(args.length === 2)) ? 0 : 1;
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
