import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { NOTHING_WRITTEN } from "../domain/ims-document-smoke.js";
import {
  type ModelProposal,
  normalizeProposal,
  proposeModelFromDocument,
  proposeModelFromText,
  unplacedActivityDetails,
} from "../domain/proposals.js";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import { languageId, permissionGroupHeader, repositoryId, uuid } from "./schemas.js";
import { strictTools } from "./strict.js";
import { runMutatingTool } from "./write-guard.js";

const proposedStepSchema = z.strictObject({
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

const chainNodeSchema = z.strictObject({
  kind: chainKindSchema,
  title: z.string(),
  objectType: z.string(),
  symbolId: uuid.optional().describe("Reuse existing symbol UUID (handoff / CATALOG)"),
});

const activityDetailSchema = z.strictObject({
  title: z.string(),
  performers: z.array(z.string()).default([]),
  controlledBy: z.array(z.string()).default([]),
  usedBy: z.array(z.string()).default([]),
  usedByTypes: z.record(z.string(), z.string()).optional(),
  usedByTypeSource: z.record(z.string(), z.enum(["explicit", "guessed"])).optional(),
});

const branchSchema = z.strictObject({
  fromTitle: z.string().describe("Vägval / or / decision title"),
  label: z.string().optional().describe("FLOW edge label, e.g. Ja / Nej"),
  toTitle: z.string(),
  toKind: z.preprocess(
    (v) => (v === "gateway" ? "or" : v),
    z.enum(["businessObject", "activity", "or", "and", "process"]).optional(),
  ),
  objectType: z.string().optional(),
  outputTitle: z.string().optional(),
  secondaryOutputs: z.array(z.string()).optional(),
});

export const proposalSchema = z.strictObject({
  proposalId: z.string().optional(),
  secondaryOutputs: z.array(z.string()).optional(),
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
  namingChecksPassed: z
    .number()
    .optional()
    .describe("How many naming checks passed; only the failing ones are listed in namingChecks"),
  namingChecks: z
    .array(
      z.strictObject({
        title: z.string(),
        objectType: z.string(),
        pass: z.boolean(),
        hint: z.string().optional(),
        rule: z.string().optional(),
      }),
    )
    .optional(),
  advisories: z
    .array(
      z.strictObject({
        rule: z.string(),
        title: z.string(),
        severity: z.string(),
        hint: z.string(),
      }),
    )
    .optional()
    .describe(
      "Warnings to consider (e.g. detail-level), not errors to fix; they do not block apply",
    ),
  repairHints: z.array(z.string()).optional(),
  suggestedPrefixedText: z.string().optional(),
  nextSuggestedTools: z.array(z.string()).optional(),
});

/**
 * What a caller is shown of the naming checks: the failing ones in full, and how many passed.
 * A passing check only repeats the rule's hint for every object, which a client then reads
 * on every later request. The kept proposal itself keeps them all.
 */
export function briefNamingChecks(checks: ModelProposal["namingChecks"] | undefined): {
  namingChecks: ModelProposal["namingChecks"];
  namingChecksPassed: number;
} {
  const all = checks ?? [];
  return {
    namingChecks: all.filter((check) => !check.pass),
    namingChecksPassed: all.filter((check) => check.pass).length,
  };
}

/** Proposals this process has made, so that apply need not have them typed out again. */
const MAX_KEPT_PROPOSALS = 20;

export function registerProposeTools(server: McpServer, ctx: ToolContext): void {
  const kept = new Map<string, ModelProposal>();
  const keep = (proposal: ModelProposal) => {
    const proposalId = randomUUID();
    kept.set(proposalId, proposal);
    if (kept.size > MAX_KEPT_PROPOSALS) kept.delete(kept.keys().next().value!);
    return { proposalId, ...proposal, ...briefNamingChecks(proposal.namingChecks) };
  };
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
      runTool(async () =>
        keep(proposeModelFromText(ctx.pack, text, modelType ?? "process", language)),
      ),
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
    async (args) => runTool(async () => keep(proposeModelFromDocument(ctx.pack, args))),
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
    strictTools(server).registerTool(
      "apply_model_proposal",
      {
        description:
          "Apply a proposal: FLOW (BO↔activity↔or/vägval), branches with Ja/Nej, RACI/CONTROLS/IS_USED_BY. Pass proposalId from propose_model_from_text/document — do not type the proposal out again; to change it, propose again with corrected text. Send proposal only for one you built by hand. Exclusive choice creates as objectType or (Regel Eller). NEVER gateway/join. reuseHints { title→symbolId } reuses CATALOG symbols (avoids ZZ_ orphans).",
        inputSchema: {
          repositoryId,
          languageId,
          proposalId: uuid.optional().describe("Id returned by propose_model_from_text/document"),
          proposal: proposalSchema.optional().describe("Only when there is no proposalId"),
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
          if (Boolean(args.proposalId) === Boolean(args.proposal)) {
            throw new Error(`${NOTHING_WRITTEN} Send either proposalId or proposal.`);
          }
          const source = args.proposalId
            ? kept.get(args.proposalId)
            : (args.proposal as ModelProposal);
          if (!source) {
            throw new Error(
              `${NOTHING_WRITTEN} Unknown proposalId. Call propose_model_from_text again and use the new id.`,
            );
          }
          const proposal = normalizeProposal(
            {
              ...source,
              reuseHints: { ...(source.reuseHints ?? {}), ...(args.reuseHints ?? {}) },
            },
            ctx.pack,
          );
          const unplaced = unplacedActivityDetails(proposal);
          if (unplaced.length) {
            throw new Error(
              `${NOTHING_WRITTEN} activities names ${unplaced.map((t) => `"${t}"`).join(", ")}, which is no activity of the proposal, so its roles, systems and documents would be lost.`,
            );
          }
          return ctx.writer!.applyProposal({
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
