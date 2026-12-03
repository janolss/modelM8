import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import { jsonBody, MAX_PAGINATION_RESULTS, repositoryId, uuid } from "./schemas.js";
import { runMutatingTool } from "./write-guard.js";

const page = {
  startAt: z.coerce.number().int().min(0).optional().describe("Pagination start index"),
  maxResults: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGINATION_RESULTS)
    .optional()
    .describe(`Max results to return (1–${MAX_PAGINATION_RESULTS})`),
};

const titles = z
  .record(z.string(), z.object({ title: z.string().min(1) }).passthrough())
  .describe("Titles per language: { [languageId]: { title } } (list_languages)");

const modelVersions = z
  .array(
    z.object({
      modelId: uuid,
      version: z.coerce
        .string()
        .regex(/^\d+$/)
        .describe('Model version number; "0" is the current working version'),
    }),
  )
  .min(1)
  .describe('Models with versions, e.g. [{ modelId, version: "0" }]');

const columns = z.array(z.string().min(1)).min(1).describe('Result columns, e.g. ["entity.title"]');

const actionObject = z
  .string()
  .min(1)
  .describe(
    "Object kind the relation starts from, e.g. ROLE, INDIVIDUAL, PROCESS (as in get_relation)",
  );

/** Always on: reading configuration, analysis definitions and single vertices. */
export function registerConfigurationReadTools(server: McpServer, ctx: ToolContext): void {
  const svc = ctx.configuration;

  server.registerTool(
    "list_canvas_vertices",
    {
      description:
        "List the vertices on a model canvas (paged). Use fields (e.g. uuid,x,y,symbol) to keep the answer small. For flow, I/O and RACI prefer get_process_flow.",
      inputSchema: {
        repositoryId,
        modelId: uuid,
        fields: z.string().optional().describe("Comma-separated vertex fields"),
        ...page,
      },
    },
    async ({ repositoryId: id, modelId, fields, startAt, maxResults }) =>
      runTool(() =>
        svc.listCanvasVertices({
          repositoryId: id,
          modelId,
          fields,
          page: { startAt, maxResults },
        }),
      ),
  );

  server.registerTool(
    "get_canvas_vertex",
    {
      description: "Get one canvas vertex (position, size, symbol, label settings, layer).",
      inputSchema: {
        repositoryId,
        modelId: uuid,
        vertexId: uuid,
        fields: z.string().optional().describe("Comma-separated vertex fields"),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runTool(() => svc.getCanvasVertex({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "list_timestamps",
    {
      description:
        "List repository timestamps (uuid, type, title, time), e.g. import or export points.",
      inputSchema: { repositoryId, ...page },
    },
    async ({ repositoryId: id, startAt, maxResults }) =>
      runTool(() => svc.listTimestamps({ repositoryId: id, page: { startAt, maxResults } })),
  );

  server.registerTool(
    "get_timestamp",
    {
      description: "Get one repository timestamp.",
      inputSchema: { repositoryId, timestampId: uuid },
    },
    async ({ repositoryId: id, timestampId }) =>
      runTool(() => svc.getTimestamp({ repositoryId: id, timestampId })),
  );

  server.registerTool(
    "list_configuration_templates",
    {
      description: "List the server's repository configuration templates (not repository-scoped).",
      inputSchema: { ...page },
    },
    async ({ startAt, maxResults }) =>
      runTool(() => svc.listConfigurationTemplates({ page: { startAt, maxResults } })),
  );

  server.registerTool(
    "get_configuration_template",
    {
      description: "Get one repository configuration template with its config.",
      inputSchema: { configurationTemplateId: uuid },
    },
    async (args) => runTool(() => svc.getConfigurationTemplate(args)),
  );

  server.registerTool(
    "list_model_contexts",
    {
      description:
        "List model contexts (sets of model versions) of a repository. Contexts of other repositories that the backend also returns are left out and counted in hiddenFromOtherRepositories.",
      inputSchema: { repositoryId, ...page },
    },
    async ({ repositoryId: id, startAt, maxResults }) =>
      runTool(() => svc.listModelContexts({ repositoryId: id, page: { startAt, maxResults } })),
  );

  server.registerTool(
    "get_model_context",
    {
      description: "Get one model context. Fails when the context belongs to another repository.",
      inputSchema: { repositoryId, modelContextId: uuid },
    },
    async ({ repositoryId: id, modelContextId }) =>
      runTool(() => svc.getModelContext({ repositoryId: id, modelContextId })),
  );

  server.registerTool(
    "get_document_type",
    {
      description: "Get one document type by UUID (list_document_types lists them all).",
      inputSchema: { repositoryId, documentTypeId: uuid },
    },
    async ({ repositoryId: id, documentTypeId }) =>
      runTool(() => svc.getDocumentType({ repositoryId: id, documentTypeId })),
  );

  server.registerTool(
    "get_document_root",
    {
      description: "Get one document root by UUID (list_document_roots lists them all).",
      inputSchema: { repositoryId, documentRootId: uuid },
    },
    async ({ repositoryId: id, documentRootId }) =>
      runTool(() => svc.getDocumentRoot({ repositoryId: id, documentRootId })),
  );

  server.registerTool(
    "get_description_type",
    {
      description: "Get one description type by UUID (list_description_types lists them all).",
      inputSchema: { repositoryId, descriptionTypeId: uuid },
    },
    async ({ repositoryId: id, descriptionTypeId }) =>
      runTool(() => svc.getDescriptionType({ repositoryId: id, descriptionTypeId })),
  );

  server.registerTool(
    "check_relation_script",
    {
      description:
        "Check whether a custom relation script compiles, without saving anything. Pass relationId to check a saved relation, or script + actionObject for a new one. Returns compilable and resultType.",
      inputSchema: {
        repositoryId,
        relationId: uuid.optional().describe("Saved relation to check"),
        script: z.string().min(1).optional().describe("Relation script to check"),
        actionObject: actionObject.optional(),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runTool(() => svc.checkRelationScript({ repositoryId: id, ...args })),
  );
}

/** TWO_C8_ALLOW_WRITES: changing configuration and analysis definitions. */
export function registerConfigurationWriteTools(server: McpServer, ctx: ToolContext): void {
  const svc = ctx.configuration;

  server.registerTool(
    "update_repository",
    {
      description:
        "Rename the repository (PATCH /repositories/{repositoryId}). Only the name can be changed.",
      inputSchema: { repositoryId, name: z.string().min(1).describe("New repository name") },
    },
    async ({ repositoryId: id, name }) =>
      runMutatingTool(ctx, id, () => svc.updateRepository({ repositoryId: id, name })),
  );

  server.registerTool(
    "update_document_type",
    {
      description: "Change the titles of a document type (partial update).",
      inputSchema: { repositoryId, documentTypeId: uuid, titles },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.updateDocumentType({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "update_document_root",
    {
      description:
        "Change a document root's titles, key or value (partial update). The value is normalised like create_document_root. Existing document links are not rewritten; run verify_document_links afterwards.",
      inputSchema: {
        repositoryId,
        documentRootId: uuid,
        titles: titles.optional(),
        key: z.string().min(1).optional(),
        value: z.string().min(1).optional().describe("Base URL or folder (https://… or file:///…)"),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.updateDocumentRoot({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "update_description_type",
    {
      description:
        "Change a description type's titles and/or connectedTo (the object types it applies to). Partial update; dataType and inputType stay as they are.",
      inputSchema: {
        repositoryId,
        descriptionTypeId: uuid,
        titles: titles.optional(),
        connectedTo: z
          .array(z.record(z.string(), z.unknown()))
          .min(1)
          .optional()
          .describe("Full list: [{ type, position, hidden }], as in get_description_type"),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.updateDescriptionType({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "create_relation",
    {
      description:
        "Create a custom relation (saved analysis script). The script is checked first and refused if it does not compile.",
      inputSchema: {
        repositoryId,
        titles,
        actionObject,
        script: z.string().min(1).describe("Relation script, as in get_relation_script"),
        columns,
        sourceObject: z.string().optional(),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.createRelation({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "update_relation",
    {
      description:
        "Change a custom relation's titles, actionObject, script or columns (partial update). A changed script or actionObject is checked first and refused if it does not compile.",
      inputSchema: {
        repositoryId,
        relationId: uuid,
        titles: titles.optional(),
        actionObject: actionObject.optional(),
        script: z.string().min(1).optional(),
        columns: columns.optional(),
      },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.updateRelation({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "create_matrix",
    {
      description:
        'Create a matrix. Body MtbMatrixDto: titles { [languageId]: "title" } (plain strings), xlist and ylist (list UUIDs from get_lists, checked first), relations [{ type: "RELATIONS", edgeType }], xqueryGrouping/yqueryGrouping NONE|MODEL|FILTER_BY_MODEL, hideEmpty. See get_matrix for a complete example.',
      inputSchema: { repositoryId, matrix: jsonBody },
    },
    async ({ repositoryId: id, matrix }) =>
      runMutatingTool(ctx, id, () => svc.createMatrix({ repositoryId: id, matrix })),
  );

  server.registerTool(
    "update_matrix",
    {
      description:
        "Change a matrix (PATCH with MtbMatrixDto fields). Changed xlist/ylist are checked first.",
      inputSchema: { repositoryId, matrixId: uuid, matrix: jsonBody },
    },
    async ({ repositoryId: id, matrixId, matrix }) =>
      runMutatingTool(ctx, id, () => svc.updateMatrix({ repositoryId: id, matrixId, matrix })),
  );

  server.registerTool(
    "create_model_context",
    {
      description:
        "Create a model context: a named set of model versions in this repository. Every model and version is checked first; the backend would otherwise drop unknown ones silently.",
      inputSchema: { repositoryId, models: modelVersions },
    },
    async ({ repositoryId: id, models }) =>
      runMutatingTool(ctx, id, () => svc.createModelContext({ repositoryId: id, models })),
  );

  server.registerTool(
    "update_model_context",
    {
      description:
        "Replace the whole model list of a model context (PUT). Pass every model that should remain.",
      inputSchema: { repositoryId, modelContextId: uuid, models: modelVersions },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.updateModelContext({ repositoryId: id, ...args })),
  );
}

/** TWO_C8_ALLOW_DELETES: removing configuration and analysis definitions. */
export function registerConfigurationDeleteTools(server: McpServer, ctx: ToolContext): void {
  const svc = ctx.configuration;

  server.registerTool(
    "delete_relation",
    {
      description:
        "Permanently delete a custom relation. Refused while a matrix refers to it unless force is true. Irreversible — confirm with get_relation first.",
      inputSchema: { repositoryId, relationId: uuid, force: z.boolean().optional() },
    },
    async ({ repositoryId: id, ...args }) =>
      runMutatingTool(ctx, id, () => svc.deleteRelation({ repositoryId: id, ...args })),
  );

  server.registerTool(
    "delete_matrix",
    {
      description: "Permanently delete a matrix. Irreversible — confirm with get_matrix first.",
      inputSchema: { repositoryId, matrixId: uuid },
    },
    async ({ repositoryId: id, matrixId }) =>
      runMutatingTool(ctx, id, () => svc.deleteMatrix({ repositoryId: id, matrixId })),
  );

  server.registerTool(
    "delete_model_context",
    {
      description:
        "Permanently delete a model context of this repository (refused for another repository's context). Irreversible.",
      inputSchema: { repositoryId, modelContextId: uuid },
    },
    async ({ repositoryId: id, modelContextId }) =>
      runMutatingTool(ctx, id, () => svc.deleteModelContext({ repositoryId: id, modelContextId })),
  );

  server.registerTool(
    "delete_document_type",
    {
      description:
        "Permanently delete a document type. The backend also deletes it while documents use it; they then lose the type. Irreversible.",
      inputSchema: { repositoryId, documentTypeId: uuid },
    },
    async ({ repositoryId: id, documentTypeId }) =>
      runMutatingTool(ctx, id, () => svc.deleteDocumentType({ repositoryId: id, documentTypeId })),
  );

  server.registerTool(
    "delete_document_root",
    {
      description:
        "Permanently delete a document root. Documents keep their absolute URLs. Irreversible.",
      inputSchema: { repositoryId, documentRootId: uuid },
    },
    async ({ repositoryId: id, documentRootId }) =>
      runMutatingTool(ctx, id, () => svc.deleteDocumentRoot({ repositoryId: id, documentRootId })),
  );

  server.registerTool(
    "delete_description_type",
    {
      description:
        "Permanently delete a description type and the descriptions stored with it. Irreversible.",
      inputSchema: { repositoryId, descriptionTypeId: uuid },
    },
    async ({ repositoryId: id, descriptionTypeId }) =>
      runMutatingTool(ctx, id, () =>
        svc.deleteDescriptionType({ repositoryId: id, descriptionTypeId }),
      ),
  );

  if (!ctx.config.allowRepositoryDelete) {
    return;
  }

  server.registerTool(
    "delete_repository",
    {
      description:
        "Permanently delete the LOCKED repository with everything in it. Requires TWO_C8_ALLOW_REPOSITORY_DELETE=true, a lock on this repository, and confirmName equal to its exact name (ask the user). Refuses templates and the Lite draft repository. Unlocks the write scope afterwards.",
      inputSchema: {
        repositoryId: uuid.describe("Repository UUID; must be the locked repository"),
        confirmName: z
          .string()
          .min(1)
          .describe("The repository's exact name, confirmed by the user"),
      },
    },
    async ({ repositoryId: id, confirmName }) =>
      runMutatingTool(ctx, id, async () => {
        const scope = ctx.writeScope.snapshot();
        if (!scope.locked || scope.repositoryId !== id) {
          throw new Error(
            "Refused: delete_repository needs an explicit lock on this repository (lock_write_repository).",
          );
        }
        const repo = await svc.getRepository(id);
        if (
          ctx.writeScope.isDeniedId(id) ||
          (repo.name && ctx.writeScope.isDeniedName(repo.name))
        ) {
          throw new Error("Refused: the repository is on the write deny list.");
        }
        const result = await svc.deleteRepository({ repositoryId: id, confirmName });
        const writeScope = ctx.writeScope.releaseDeletedRepository(id);
        return { ...result, writeScope };
      }),
  );
}
