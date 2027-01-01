import { randomUUID } from "node:crypto";
import * as z from "zod/v4";
import { NOTHING_WRITTEN } from "../domain/ims-document-smoke.js";
import { ImsDrawer } from "../domain/ims-draw.js";
import { renameInProposal } from "../domain/proposals/rename.js";
import { repeatedBusinessObjects } from "../domain/proposals/repeated-objects.js";
import {
  type ModelProposal,
  normalizeProposal,
  proposeModelFromDocument,
  proposeModelFromText,
  unplacedActivityDetails,
} from "../domain/proposals.js";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import {
  languageId,
  MAX_TEXT_CHARS,
  permissionGroupHeader,
  repositoryId,
  uuid,
} from "./schemas.js";
import { strictTools, type ToolRegistrar } from "./strict.js";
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
  controlledByTypes: z
    .record(z.string(), z.enum(["requirement", "core_document"]))
    .optional()
    .describe("Type per controlledBy title. Default core_document."),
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

export class ProposalStore {
  private entries = new Map<string, { proposal: ModelProposal; expires: number }>();
  keep(proposal: ModelProposal) {
    const proposalId = randomUUID();
    this.entries.set(proposalId, {
      proposal,
      expires: Date.now() + 30 * 60_000,
    });
    if (this.entries.size > 20) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    return { proposalId, ...proposal };
  }
  get(id: string) {
    const entry = this.entries.get(id);
    if (entry && entry.expires > Date.now()) return entry.proposal;
    this.entries.delete(id);
    return undefined;
  }
}
export function registerProposeTools(server: ToolRegistrar, ctx: ToolContext): void {
  const kept = ctx.proposals ?? new ProposalStore();
  server.registerTool(
    "propose_model_from_text",
    {
      description:
        'Text-to-model → FLOW + RACI/CONTROLS/IS_USED_BY + vägval branches. FIRST read get_methodology(document-to-model): it describes the text format (Process:/Input:/Aktivitet: … — ansvarig: … — används: …/Mall:/Styrdokument:/Output:/Vägval:) and the rules the checks apply. Prefixed lines in document order: Activity: then Output:/Business object: (flushed immediately — never reordered). Vägval:/Ja:/Nej: (Nej = real activity, not Output:). Free prose skipped in prefix mode. On alternation fail: repairHints + suggestedPrefixedText. Exclusive choice objectType is "or" — resolve_branching_object_type first. NEVER gateway or join.',
      inputSchema: {
        text: z.string().min(1).max(MAX_TEXT_CHARS),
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
        kept.keep(proposeModelFromText(ctx.pack, text, modelType ?? "process", language)),
      ),
  );

  server.registerTool(
    "propose_model_from_document",
    {
      description:
        "Propose one detail flow from extracted document contents in text or documentText. A URL or path alone is rejected. sourceUrl is metadata.",
      inputSchema: {
        text: z.string().max(MAX_TEXT_CHARS).optional().describe("Document body or extracted text"),
        documentText: z.string().max(MAX_TEXT_CHARS).optional().describe("Alias for text"),
        title: z.string().optional(),
        sourceUrl: z.string().optional(),
      },
    },
    async ({ text, documentText, ...args }) =>
      runTool(async () => {
        if (text !== undefined && documentText !== undefined && text !== documentText)
          throw new Error("Send the same document content in text or documentText.");
        const content = (text ?? documentText)?.trim();
        if (
          !content ||
          (content.length <= 2048 &&
            /^(?:\/|~|https?:\/\/|file:\/\/|[a-z]:[\\/])\S*$/i.test(content))
        )
          throw new Error(
            "Provide the document contents in text or documentText. Extract the text first if you have a path or URL.",
          );
        return kept.keep(proposeModelFromDocument(ctx.pack, { ...args, text: content }));
      }),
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

  const imsTarget = {
    repositoryId,
    proposal: z.record(z.string(), z.unknown()).describe("Structured IMS v1 proposal graph"),
  };

  server.registerTool(
    "check_ims_model",
    {
      description:
        "Read a model back and compare it with the IMS proposal it was drawn from: missing, wrong type, direction, target or side, duplicates and overlapping symbols or labels. Read-only.",
      inputSchema: {
        ...imsTarget,
        modelId: uuid,
        symbols: z
          .record(z.string(), uuid)
          .describe("Node id to symbol id, as draw_ims_proposal returned it"),
      },
    },
    async (args) => runTool(() => new ImsDrawer(ctx.client, ctx.pack).check(args)),
  );

  // The writer also exists when only deletes are enabled, so the write gate is checked too.
  if (ctx.writer && ctx.config.allowWrites) {
    strictTools(server).registerTool(
      "draw_ims_proposal",
      {
        description:
          "Draw a checked IMS v1 proposal graph as a detail model, with typed symbols and computed layout, then read it back. Refuses a proposal with validation errors or a type the repository lacks. Only adds: run again with the returned modelId to complete or confirm; nothing is moved or deleted.",
        inputSchema: {
          ...imsTarget,
          modelId: uuid.optional().describe("Model to draw into; otherwise a new one"),
          symbols: z
            .record(z.string(), uuid)
            .optional()
            .describe("Node id to an existing symbol that must be used"),
          previousDescriptions: z.record(z.string(), z.record(z.string(), z.string())).optional(),
          descriptions: z
            .record(z.string(), z.record(z.string(), z.string()))
            .optional()
            .describe(
              "Activity id to its description per locale (sv_SE), for the languages other than the proposal's. Only missing texts are written.",
            ),
        },
      },
      async (args) =>
        runMutatingTool(ctx, args.repositoryId, () =>
          new ImsDrawer(ctx.client, ctx.pack).draw(args),
        ),
    );

    const writer = ctx.writer;
    strictTools(server).registerTool(
      "apply_model_proposal",
      {
        description:
          "Apply a proposal: FLOW (BO↔activity↔or/vägval), branches with Ja/Nej, RACI/CONTROLS/IS_USED_BY. Pass proposalId from propose_model_from_text/document — do not type the proposal out again. To correct names, send the same proposalId with renames { old name: new name }; only to change what the model holds, propose again with corrected text. Supply exactly one of proposalId (last 20, up to 30 minutes per server process) or the full reviewed proposal. On failed rollback inspect structuredContent.createdModelId before retrying. Exclusive choice creates as objectType or (Regel Eller). NEVER gateway/join. reuseHints { title→symbolId } reuses CATALOG symbols (avoids ZZ_ orphans).",
        inputSchema: {
          repositoryId,
          languageId,
          proposalId: uuid.optional().describe("Id returned by propose_model_from_text/document"),
          proposal: proposalSchema.optional().describe("Only when there is no proposalId"),
          reuseHints: z
            .record(z.string(), uuid)
            .optional()
            .describe("Optional top-level title→symbolId map merged into proposal.reuseHints"),
          renames: z
            .record(z.string(), z.string().min(1))
            .optional()
            .describe(
              "Names to correct, { old name: new name }, replaced wherever the proposal has them. Use this instead of proposing again when only names are wrong.",
            ),
          modelId: uuid
            .optional()
            .describe(
              "Existing model to append to; otherwise creates new. The process symbol already in the model is kept: a detail model shows its process once, in the top-left corner.",
            ),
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
              `${NOTHING_WRITTEN} Unknown proposalId. It may have expired, been evicted or the server restarted. Propose again or send the full proposal as proposal instead of proposalId.`,
            );
          }
          const corrected = args.renames ? renameInProposal(source, args.renames) : source;
          const proposal = normalizeProposal(
            {
              ...corrected,
              reuseHints: {
                ...(source.reuseHints ?? {}),
                ...(args.reuseHints ?? {}),
              },
            },
            ctx.pack,
          );
          const unplaced = unplacedActivityDetails(proposal);
          if (unplaced.length) {
            throw new Error(
              `${NOTHING_WRITTEN} activities names ${unplaced.map((t) => `"${t}"`).join(", ")}, which is no activity of the proposal, so its roles, systems and documents would be lost.`,
            );
          }
          const repeated = repeatedBusinessObjects(proposal);
          if (repeated.length) {
            throw new Error(
              `${NOTHING_WRITTEN} ${repeated.map((t) => `"${t}"`).join(", ")} stands more than once in the flow. A business object may be in an activity flow only once. Propose again: name what each activity itself produces, or make activities that only work on the same object into one activity.`,
            );
          }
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
