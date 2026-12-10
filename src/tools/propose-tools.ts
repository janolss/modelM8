import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import {
  type ModelProposal,
  normalizeProposal,
  proposeModelFromDocument,
  proposeModelFromText,
} from "../domain/proposals.js";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import { languageId, permissionGroupHeader, repositoryId, uuid } from "./schemas.js";
import { runMutatingTool } from "./write-guard.js";

const proposedStepSchema = z.object({
  title: z.string(),
  objectType: z.string(),
  performerTitle: z.string().optional(),
  performers: z.array(z.string()).optional(),
  inputs: z.array(z.string()).optional(),
  outputs: z.array(z.string()).optional(),
  documents: z.array(z.string()).optional(),
  controlledBy: z.array(z.string()).optional(),
  usedBy: z.array(z.string()).optional(),
});

const chainKindSchema = z.preprocess(
  (v) => (v === "gateway" ? "or" : v),
  z
    .enum(["businessObject", "activity", "or", "and"])
    .describe('Exclusive choice is "or" (Regel Eller) — "gateway" is rejected/normalized to "or"'),
);

const chainNodeSchema = z.object({
  kind: chainKindSchema,
  title: z.string(),
  objectType: z.string(),
  symbolId: uuid.optional().describe("Reuse existing symbol UUID (handoff / CATALOG)"),
});

const activityDetailSchema = z.object({
  title: z.string(),
  performers: z.array(z.string()).default([]),
  controlledBy: z.array(z.string()).default([]),
  usedBy: z.array(z.string()).default([]),
  usedByTypes: z.record(z.string(), z.string()).optional(),
});

const branchSchema = z.object({
  fromTitle: z.string().describe("Vägval / or / decision title"),
  label: z.string().optional().describe("FLOW edge label, e.g. Ja / Nej"),
  toTitle: z.string(),
  toKind: z.preprocess(
    (v) => (v === "gateway" ? "or" : v),
    z.enum(["businessObject", "activity", "or", "and", "process"]).optional(),
  ),
  objectType: z.string().optional(),
});

const proposalSchema = z.object({
  modelType: z.string(),
  title: z.string(),
  processTitle: z.string().optional(),
  chain: z.array(chainNodeSchema).optional(),
  activities: z.array(activityDetailSchema).optional(),
  branches: z
    .array(branchSchema)
    .optional()
    .describe("Gateway branches with optional Ja/Nej edge labels"),
  steps: z.array(proposedStepSchema),
  reuseHints: z
    .record(z.string(), uuid)
    .optional()
    .describe(
      "title → symbolId from CATALOG / search_symbols — apply reuses these before create (avoids ZZ_ orphans)",
    ),
  methodologyNotes: z.array(z.string()).optional(),
  namingChecks: z
    .array(
      z.object({
        title: z.string(),
        objectType: z.string(),
        pass: z.boolean(),
        hint: z.string().optional(),
      }),
    )
    .optional(),
  advisories: z
    .array(z.object({ rule: z.string(), title: z.string(), severity: z.string(), hint: z.string() }))
    .optional()
    .describe("Warnings to consider (e.g. detail-level), not errors to fix; they do not block apply"),
  repairHints: z.array(z.string()).optional(),
  suggestedPrefixedText: z.string().optional(),
  nextSuggestedTools: z.array(z.string()).optional(),
});

export function registerProposeTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "propose_model_from_text",
    {
      description:
        'Text-to-model → FLOW + RACI/CONTROLS/IS_USED_BY + vägval branches. FIRST read get_methodology(document-to-model): it describes the text format (Process:/Input:/Aktivitet: … — ansvarig: … — används: …/Mall:/Styrdokument:/Output:/Vägval:) and the rules the checks apply. Prefixed lines in document order: Activity: then Output:/Business object: (flushed immediately — never reordered). Vägval:/Ja:/Nej: (Nej = real activity, not Output:). Free prose skipped in prefix mode. On alternation fail: repairHints + suggestedPrefixedText. Exclusive choice objectType is "or" — resolve_branching_object_type first. NEVER gateway or join.',
      inputSchema: {
        text: z.string().min(1),
        modelType: z.string().optional().describe("Defaults to process"),
        language: z
          .string()
          .optional()
          .describe(
            "Primary language of the model (sv, en, Svenska, English …). Titles that clearly belong to another language get a title-language check.",
          ),
      },
    },
    async ({ text, modelType, language }) =>
      runTool(async () => proposeModelFromText(ctx.pack, text, modelType ?? "process", language)),
  );

  server.registerTool(
    "propose_model_from_document",
    {
      description:
        "Document-to-model: extract a candidate process from document text/URL metadata (no writes).",
      inputSchema: {
        text: z.string().min(1).describe("Document body or extracted text"),
        title: z.string().optional(),
        sourceUrl: z.string().optional(),
      },
    },
    async (args) => runTool(async () => proposeModelFromDocument(ctx.pack, args)),
  );

  server.registerTool(
    "propose_process_map_from_models",
    {
      description:
        "Propose overview chain FROM detail scopes only (get_detail_process_scope per model). BO titles/symbolIds come from detail inputs/outputs — never invent. Review readyForCreate, then create_process_map({ detailModelIds: same list }).",
      inputSchema: {
        repositoryId,
        modelIds: z
          .array(uuid)
          .min(1)
          .describe("Detail process model UUIDs to place on the overview"),
        title: z.string().optional().describe("Suggested overview title"),
      },
    },
    async (args) => runTool(() => ctx.reader.proposeProcessMapFromModels(args)),
  );

  server.registerTool(
    "validate_process_map_bridges",
    {
      description:
        "Validate overview SCOPE: each process's left/right BO must match that detail's inputs/outputs; a handoff between two detailed processes is verified only when its symbolId matches both detail scopes. Matching titles or missing UUIDs do not establish the same symbol. Call before create if building chain manually; prefer create_process_map(detailModelIds) instead.",
      inputSchema: {
        repositoryId,
        chain: z
          .array(
            z.object({
              kind: z.enum(["businessObject", "process"]),
              title: z.string().min(1),
              symbolId: uuid
                .optional()
                .describe(
                  "Symbol UUID; required to verify a handoff between two detailed processes",
                ),
              detailModelId: uuid.optional(),
            }),
          )
          .min(1),
      },
    },
    async (args) => runTool(() => ctx.reader.validateProcessMapBoBridges(args)),
  );

  if (ctx.writer) {
    const writer = ctx.writer;
    server.registerTool(
      "apply_model_proposal",
      {
        description:
          "Apply proposal: FLOW (BO↔activity↔or/vägval), branches with Ja/Nej, RACI/CONTROLS/IS_USED_BY. Exclusive choice creates as objectType or (Regel Eller). NEVER gateway/join. Pass proposal.reuseHints { title→symbolId } or chain[].symbolId from CATALOG to reuse handoff BOs (avoids ZZ_ orphans).",
        inputSchema: {
          repositoryId,
          languageId,
          proposal: proposalSchema,
          reuseHints: z
            .record(z.string(), uuid)
            .optional()
            .describe("Optional top-level title→symbolId map merged into proposal.reuseHints"),
          modelId: uuid.optional().describe("Existing model to append to; otherwise creates new"),
          permissionGroup: permissionGroupHeader,
          owner: uuid.optional(),
          group: uuid.optional(),
        },
      },
      async (args) =>
        runMutatingTool(ctx, args.repositoryId, () => {
          const proposal = normalizeProposal(
            {
              ...(args.proposal as ModelProposal),
              reuseHints: {
                ...((args.proposal as ModelProposal).reuseHints ?? {}),
                ...(args.reuseHints ?? {}),
              },
            },
            ctx.pack,
          );
          return writer.applyProposal({
            repositoryId: args.repositoryId,
            languageId: args.languageId,
            proposal,
            modelId: args.modelId,
            permissionGroup: args.permissionGroup,
            owner: args.owner,
            group: args.group,
          });
        }),
    );
  }
}
