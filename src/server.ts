import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DEFAULT_MAX_CONCURRENT_REQUESTS,
  sharedRequestLimiter,
  TwoC8Client,
} from "./api/twoc8-client.js";
import type { AppConfig } from "./config.js";
import { ConfigurationService } from "./domain/configuration.js";
import { DocumentsService } from "./domain/documents.js";
import { DuplicateService } from "./domain/duplicates.js";
import { ProcessReader } from "./domain/process-reader.js";
import { ProcessWriter } from "./domain/process-writer.js";
import { QualityService } from "./domain/quality.js";
import {
  assertClientWriteScope,
  createWriteScopeFromConfig,
  type WriteScope,
} from "./domain/write-scope.js";
import { registerDiagnosticCapability } from "./mcp/diagnostic-capability.js";
import { SERVER_INSTRUCTIONS } from "./mcp/instructions.js";
import { registerMethodologyPrompts } from "./mcp/prompts.js";
import { registerMethodologyResources } from "./mcp/resources.js";
import { loadMethodologyPack, type MethodologyPack } from "./methodology/loader.js";
import { getPackageMetadata } from "./package-metadata.js";
import type { ToolContext } from "./tools/context.js";
import { registerAllTools } from "./tools/index.js";
import type { ProposalStore } from "./tools/propose-tools.js";

export interface CreateServerOptions {
  /** Methodology pack loaded once per process; loaded here when absent. */
  pack?: MethodologyPack;
  /** Process-wide write scope. Required for HTTP so lock survives across requests. */
  proposals?: ProposalStore;
  writeScope?: WriteScope;
}

export function createServer(config: AppConfig, options: CreateServerOptions = {}): McpServer {
  const pack = options.pack ?? loadMethodologyPack(config.knowledgeDir);
  const version = getPackageMetadata().version;

  const server = new McpServer(
    {
      name: "modelM8",
      version,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  const writeScope = options.writeScope ?? createWriteScopeFromConfig(config);

  const client = new TwoC8Client(config.baseUrl, config.apiKey, {
    timeoutMs: config.requestTimeoutMs,
    retries: config.requestRetries,
    limiter: sharedRequestLimiter(config.maxConcurrentRequests ?? DEFAULT_MAX_CONCURRENT_REQUESTS),
  });
  if (config.allowWrites || config.allowDeletes) {
    client.setBeforeMutatingRequest((options) => {
      assertClientWriteScope(writeScope, options);
    });
  }

  const reader = new ProcessReader(client);
  const documents = new DocumentsService(client);
  const configuration = new ConfigurationService(client);
  const quality = new QualityService(client, reader, documents);
  const duplicates = new DuplicateService(client, quality, documents);
  const writer = config.allowWrites || config.allowDeletes ? new ProcessWriter(client, pack) : null;

  const ctx: ToolContext = {
    proposals: options.proposals,
    client,
    pack,
    config,
    reader,
    writer,
    documents,
    configuration,
    quality,
    duplicates,
    writeScope,
  };

  registerMethodologyResources(server, pack);
  registerDiagnosticCapability(server, version);
  registerMethodologyPrompts(server);
  registerAllTools(server, ctx);

  return server;
}
