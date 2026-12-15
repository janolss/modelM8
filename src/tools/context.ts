import type { TwoC8Client } from "../api/twoc8-client.js";
import type { AppConfig } from "../config.js";
import type { ConfigurationService } from "../domain/configuration.js";
import type { DocumentsService } from "../domain/documents.js";
import type { DuplicateService } from "../domain/duplicates.js";
import type { ProcessReader } from "../domain/process-reader.js";
import type { ProcessWriter } from "../domain/process-writer.js";
import type { QualityService } from "../domain/quality.js";
import type { WriteScope } from "../domain/write-scope.js";
import type { MethodologyPack } from "../methodology/loader.js";
import type { ProposalStore } from "./propose-tools.js";

export interface ToolContext {
  proposals?: ProposalStore;
  client: TwoC8Client;
  pack: MethodologyPack;
  config: AppConfig;
  reader: ProcessReader;
  writer: ProcessWriter | null;
  documents: DocumentsService;
  configuration: ConfigurationService;
  quality: QualityService;
  duplicates: DuplicateService;
  writeScope: WriteScope;
}
