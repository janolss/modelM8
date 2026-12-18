import { readAllPages } from "../api/paginate.js";
import type { RequestOptions, TwoC8Client } from "../api/twoc8-client.js";
import type { LocalizedTitle, Page } from "../api/types.js";
import { pickTitle } from "../util/titles.js";
import { normalizeDocumentRootValue } from "./document-paths.js";
import {
  isUiMatrixXml,
  MATRIX_KEY,
  MATRIX_PLUGIN,
  matrixUuidOf,
  toUiMatrixXml,
} from "./matrix-storage.js";
import { normalizeRepositoryId } from "./write-scope.js";

function sameRepositoryId(a: string | undefined, b: string): boolean {
  return typeof a === "string" && normalizeRepositoryId(a) === normalizeRepositoryId(b);
}

/**
 * Repository configuration and analysis definitions: model contexts, custom
 * relations, matrices, document/description types, document roots, the
 * repository itself, timestamps, configuration templates and single canvas
 * vertices. Behaviour verified on a 2c8 sandbox backend (MT 2026.1-u4); see
 * docs/dev/API-ALIGNMENT-PLAN.md, Phase 0.
 */

type Client = Pick<TwoC8Client, "request">;
type Titles = Record<string, LocalizedTitle>;

export interface PageArgs {
  startAt?: string | number;
  maxResults?: string | number;
}

interface ModelContextView {
  uuid?: string;
  repository?: string;
  models?: Array<{ uuid?: string; version?: string }>;
}

interface RelationView {
  uuid?: string;
  titles?: Titles;
  actionObject?: string;
  script?: string;
  columns?: string[];
}

interface RelationCheck {
  script?: string;
  compilable?: boolean;
  resultType?: string;
}

export interface ModelVersionRef {
  modelId: string;
  /** Model version number; "0" is the current working version. */
  version: string;
}

function pageQuery(args: PageArgs): RequestOptions["query"] {
  return { startAt: args.startAt, maxResults: args.maxResults };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status: unknown }).status === 404
  );
}

export class ConfigurationService {
  constructor(private readonly client: Client) {}

  // ── Canvas vertices ────────────────────────────────────────────────────

  listCanvasVertices(args: {
    repositoryId: string;
    modelId: string;
    fields?: string;
    page?: PageArgs;
  }) {
    return this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices",
      pathParams: { repositoryId: args.repositoryId, modelId: args.modelId },
      query: { ...pageQuery(args.page ?? {}), fields: args.fields },
    });
  }

  getCanvasVertex(args: {
    repositoryId: string;
    modelId: string;
    vertexId: string;
    fields?: string;
  }) {
    return this.client.request({
      path: "/api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices/{vertexId}",
      pathParams: {
        repositoryId: args.repositoryId,
        modelId: args.modelId,
        vertexId: args.vertexId,
      },
      query: { fields: args.fields },
    });
  }

  // ── Timestamps and configuration templates (read only) ────────────────

  listTimestamps(args: { repositoryId: string; page?: PageArgs }) {
    return this.client.request({
      path: "/api/v1/repositories/{repositoryId}/timestamps",
      pathParams: { repositoryId: args.repositoryId },
      query: pageQuery(args.page ?? {}),
    });
  }

  getTimestamp(args: { repositoryId: string; timestampId: string }) {
    return this.client.request({
      path: "/api/v1/repositories/{repositoryId}/timestamps/{timestampId}",
      pathParams: { repositoryId: args.repositoryId, timestampId: args.timestampId },
    });
  }

  listConfigurationTemplates(args: { page?: PageArgs }) {
    return this.client.request({
      path: "/api/v1/configuration-templates",
      query: pageQuery(args.page ?? {}),
    });
  }

  getConfigurationTemplate(args: { configurationTemplateId: string }) {
    return this.client.request({
      path: "/api/v1/configuration-templates/{configurationTemplateId}",
      pathParams: { configurationTemplateId: args.configurationTemplateId },
    });
  }

  // ── Document types, document roots, description types ─────────────────

  getDocumentType(args: { repositoryId: string; documentTypeId: string }) {
    return this.client.request<{ uuid?: string; titles?: Titles }>({
      path: "/api/v1/repositories/{repositoryId}/document-types/{documentTypeId}",
      pathParams: { repositoryId: args.repositoryId, documentTypeId: args.documentTypeId },
    });
  }

  getDocumentRoot(args: { repositoryId: string; documentRootId: string }) {
    return this.client.request<{ uuid?: string; titles?: Titles; key?: string; value?: string }>({
      path: "/api/v1/repositories/{repositoryId}/document-roots/{documentRootId}",
      pathParams: { repositoryId: args.repositoryId, documentRootId: args.documentRootId },
    });
  }

  getDescriptionType(args: { repositoryId: string; descriptionTypeId: string }) {
    return this.client.request<{ uuid?: string; titles?: Titles }>({
      path: "/api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}",
      pathParams: { repositoryId: args.repositoryId, descriptionTypeId: args.descriptionTypeId },
    });
  }

  /** PATCH is partial; the backend answers 200 with an empty body. Returns the stored type. */
  async updateDocumentType(args: { repositoryId: string; documentTypeId: string; titles: Titles }) {
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/document-types/{documentTypeId}",
      pathParams: { repositoryId: args.repositoryId, documentTypeId: args.documentTypeId },
      body: { titles: args.titles },
    });
    return { updated: true, documentType: await this.getDocumentType(args) };
  }

  async updateDocumentRoot(args: {
    repositoryId: string;
    documentRootId: string;
    titles?: Titles;
    key?: string;
    value?: string;
  }) {
    const body: Record<string, unknown> = {};
    if (args.titles) body.titles = args.titles;
    if (args.key !== undefined) body.key = args.key;
    if (args.value !== undefined) body.value = normalizeDocumentRootValue(args.value);
    if (Object.keys(body).length === 0) {
      throw new Error("Provide at least one of titles, key or value");
    }
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/document-roots/{documentRootId}",
      pathParams: { repositoryId: args.repositoryId, documentRootId: args.documentRootId },
      body,
    });
    return {
      updated: true,
      documentRoot: await this.getDocumentRoot(args),
      methodologyNotes: [
        "Documents store full absolute URLs; changing a root value does not rewrite existing document links. Run verify_document_links afterwards.",
      ],
    };
  }

  /**
   * Partial update. dataType and inputType are not changed here: the only
   * verified combination is the rich-text one that create_description_type sets.
   */
  async updateDescriptionType(args: {
    repositoryId: string;
    descriptionTypeId: string;
    titles?: Titles;
    connectedTo?: Array<Record<string, unknown>>;
  }) {
    const body: Record<string, unknown> = {};
    if (args.titles) body.titles = args.titles;
    if (args.connectedTo) {
      if (args.connectedTo.length === 0) {
        throw new Error("connectedTo must not be empty (the backend rejects an empty list)");
      }
      body.connectedTo = args.connectedTo;
    }
    if (Object.keys(body).length === 0) {
      throw new Error("Provide titles and/or connectedTo");
    }
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}",
      pathParams: { repositoryId: args.repositoryId, descriptionTypeId: args.descriptionTypeId },
      body,
    });
    return { updated: true, descriptionType: await this.getDescriptionType(args) };
  }

  async deleteDocumentType(args: { repositoryId: string; documentTypeId: string }) {
    const existing = await this.getDocumentType(args);
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/document-types/{documentTypeId}",
      pathParams: { repositoryId: args.repositoryId, documentTypeId: args.documentTypeId },
    });
    return {
      deleted: args.documentTypeId,
      title: pickTitle(existing.titles),
      note: "The backend deletes a document type even while documents use it; those documents lose the type.",
    };
  }

  async deleteDocumentRoot(args: { repositoryId: string; documentRootId: string }) {
    const existing = await this.getDocumentRoot(args);
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/document-roots/{documentRootId}",
      pathParams: { repositoryId: args.repositoryId, documentRootId: args.documentRootId },
    });
    return {
      deleted: args.documentRootId,
      title: pickTitle(existing.titles),
      key: existing.key,
      value: existing.value,
      note: "Documents keep their absolute URLs; only the root used for matching in the 2c8 UI is removed.",
    };
  }

  async deleteDescriptionType(args: { repositoryId: string; descriptionTypeId: string }) {
    const existing = await this.getDescriptionType(args);
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}",
      pathParams: { repositoryId: args.repositoryId, descriptionTypeId: args.descriptionTypeId },
    });
    return { deleted: args.descriptionTypeId, title: pickTitle(existing.titles) };
  }

  // ── Repository ─────────────────────────────────────────────────────────

  getRepository(repositoryId: string) {
    return this.client.request<{
      uuid?: string;
      name?: string;
      template?: boolean;
      status?: string;
      draft?: boolean;
    }>({
      path: "/api/v1/repositories/{repositoryId}",
      pathParams: { repositoryId },
    });
  }

  /** Only the repository name is changed: the one field verified on the backend. */
  async updateRepository(args: { repositoryId: string; name: string }) {
    const name = args.name.trim();
    if (!name) {
      throw new Error("name must not be empty");
    }
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}",
      pathParams: { repositoryId: args.repositoryId },
      body: { name },
    });
    return { updated: true, repository: await this.getRepository(args.repositoryId) };
  }

  /**
   * Delete a whole repository. Callers must already have checked the write
   * scope; this method checks the confirmed name and refuses templates and drafts.
   */
  async deleteRepository(args: { repositoryId: string; confirmName: string }) {
    const repo = await this.getRepository(args.repositoryId);
    if (repo.draft) {
      throw new Error("Refused: the 2c8 Lite draft repository is never deleted by modelM8.");
    }
    if (repo.template) {
      throw new Error("Refused: template repositories are not deleted by modelM8.");
    }
    if ((repo.name ?? "") !== args.confirmName) {
      throw new Error(
        "Refused: confirmName does not match the repository name exactly. Read it with get_repository and ask the user to confirm.",
      );
    }
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}",
      pathParams: { repositoryId: args.repositoryId },
    });
    return { deleted: args.repositoryId, name: repo.name };
  }

  // ── Model contexts ─────────────────────────────────────────────────────

  /**
   * The backend lists contexts of other repositories under this repository's
   * path, so the result is filtered to contexts whose repository matches.
   */
  async listModelContexts(args: { repositoryId: string; page?: PageArgs }) {
    const page = await this.client.request<Page<ModelContextView>>({
      path: "/api/v1/repositories/{repositoryId}/model-contexts",
      pathParams: { repositoryId: args.repositoryId },
      query: pageQuery(args.page ?? {}),
    });
    const all = page.data ?? [];
    const own = all.filter((c) => sameRepositoryId(c.repository, args.repositoryId));
    return {
      startAt: page.startAt,
      maxResults: page.maxResults,
      modelContexts: own,
      hiddenFromOtherRepositories: all.length - own.length,
    };
  }

  async getModelContext(args: { repositoryId: string; modelContextId: string }) {
    const context = await this.client.request<ModelContextView>({
      path: "/api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}",
      pathParams: { repositoryId: args.repositoryId, modelContextId: args.modelContextId },
    });
    if (!sameRepositoryId(context.repository, args.repositoryId)) {
      throw new Error(
        `Model context ${args.modelContextId} belongs to another repository, not ${args.repositoryId}.`,
      );
    }
    return context;
  }

  /** The backend silently drops unknown models or versions, so check them first. */
  private async assertModelVersions(repositoryId: string, models: ModelVersionRef[]) {
    if (models.length === 0) {
      throw new Error("models must contain at least one model");
    }
    const problems: string[] = [];
    for (const m of models) {
      try {
        await this.client.request({
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}",
          pathParams: { repositoryId, modelId: m.modelId },
          query: { fields: "uuid" },
        });
      } catch (error) {
        if (!isNotFound(error)) throw error;
        problems.push(`model ${m.modelId} not found in repository`);
        continue;
      }
      if (m.version !== "0") {
        try {
          await this.client.request({
            path: "/api/v1/repositories/{repositoryId}/models/{modelId}/versions/{versionNumber}",
            pathParams: { repositoryId, modelId: m.modelId, versionNumber: m.version },
          });
        } catch (error) {
          if (!isNotFound(error)) throw error;
          problems.push(`model ${m.modelId} has no version ${m.version}`);
        }
      }
    }
    if (problems.length > 0) {
      throw new Error(`Refused: ${problems.join("; ")}`);
    }
  }

  private static missingModels(requested: ModelVersionRef[], stored: ModelContextView): string[] {
    const got = new Set((stored.models ?? []).map((m) => `${m.uuid}@${m.version}`));
    return requested
      .filter((m) => !got.has(`${m.modelId}@${m.version}`))
      .map((m) => `${m.modelId}@${m.version}`);
  }

  async createModelContext(args: { repositoryId: string; models: ModelVersionRef[] }) {
    await this.assertModelVersions(args.repositoryId, args.models);
    const created = await this.client.request<ModelContextView>({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/model-contexts",
      pathParams: { repositoryId: args.repositoryId },
      body: args.models.map((m) => ({ uuid: m.modelId, version: m.version })),
    });
    const missing = ConfigurationService.missingModels(args.models, created);
    if (missing.length > 0 && created.uuid) {
      await this.client.request({
        method: "DELETE",
        path: "/api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}",
        pathParams: { repositoryId: args.repositoryId, modelContextId: created.uuid },
      });
      throw new Error(
        `The backend dropped ${missing.join(", ")}; the incomplete context was removed again.`,
      );
    }
    return created;
  }

  /** PUT replaces the whole model list of the context. */
  async updateModelContext(args: {
    repositoryId: string;
    modelContextId: string;
    models: ModelVersionRef[];
  }) {
    await this.getModelContext(args);
    await this.assertModelVersions(args.repositoryId, args.models);
    const updated = await this.client.request<ModelContextView>({
      method: "PUT",
      path: "/api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}",
      pathParams: { repositoryId: args.repositoryId, modelContextId: args.modelContextId },
      body: args.models.map((m) => ({ uuid: m.modelId, version: m.version })),
    });
    const missing = ConfigurationService.missingModels(args.models, updated);
    if (missing.length > 0) {
      throw new Error(
        `The backend dropped ${missing.join(", ")} from model context ${args.modelContextId}; check it with get_model_context.`,
      );
    }
    return updated;
  }

  async deleteModelContext(args: { repositoryId: string; modelContextId: string }) {
    // Also guards against deleting another repository's context through this path.
    await this.getModelContext(args);
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}",
      pathParams: { repositoryId: args.repositoryId, modelContextId: args.modelContextId },
    });
    return { deleted: args.modelContextId };
  }

  // ── Custom relations ───────────────────────────────────────────────────

  /** Script only; the endpoint serves text/plain and answers 406 to JSON. */
  async getRelationScript(args: { repositoryId: string; relationId: string }) {
    const script = await this.client.request<string>({
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}/script",
      pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
      headers: { Accept: "text/plain" },
      responseType: "text",
    });
    return { relationId: args.relationId, script };
  }

  checkRelationScript(args: {
    repositoryId: string;
    relationId?: string;
    actionObject?: string;
    script?: string;
  }) {
    if (args.relationId) {
      return this.client.request<RelationCheck>({
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/relations/{relationId}/check",
        pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
      });
    }
    if (!args.script) {
      throw new Error("Provide relationId, or script (with actionObject)");
    }
    return this.client.request<RelationCheck>({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/relations/check",
      pathParams: { repositoryId: args.repositoryId },
      body: { actionObject: args.actionObject, script: args.script },
    });
  }

  /** The backend stores scripts that do not compile, so check before writing. */
  private async assertCompilable(repositoryId: string, actionObject: string, script: string) {
    const check = await this.checkRelationScript({ repositoryId, actionObject, script });
    if (!check.compilable) {
      throw new Error(
        `Refused: the relation script does not compile (resultType ${check.resultType ?? "unknown"}). Fix it and check again with check_relation_script.`,
      );
    }
    return check;
  }

  async createRelation(args: {
    repositoryId: string;
    titles: Titles;
    actionObject: string;
    script: string;
    columns: string[];
    sourceObject?: string;
  }) {
    if (args.columns.length === 0) {
      throw new Error("columns must contain at least one column, e.g. entity.title");
    }
    const check = await this.assertCompilable(args.repositoryId, args.actionObject, args.script);
    const created = await this.client.request<RelationView>({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/relations",
      pathParams: { repositoryId: args.repositoryId },
      body: {
        titles: args.titles,
        actionObject: args.actionObject,
        script: args.script,
        columns: args.columns,
        uiGenerated: false,
        ...(args.sourceObject ? { sourceObject: args.sourceObject } : {}),
      },
    });
    return { relation: created, check };
  }

  async updateRelation(args: {
    repositoryId: string;
    relationId: string;
    titles?: Titles;
    actionObject?: string;
    script?: string;
    columns?: string[];
  }) {
    const current = await this.client.request<RelationView>({
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}",
      pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
    });
    const body: Record<string, unknown> = {};
    if (args.titles) body.titles = args.titles;
    if (args.actionObject) body.actionObject = args.actionObject;
    if (args.columns) {
      if (args.columns.length === 0) throw new Error("columns must not be empty");
      body.columns = args.columns;
    }
    let check: RelationCheck | undefined;
    if (args.script !== undefined || args.actionObject) {
      const script = args.script ?? current.script ?? "";
      const actionObject = args.actionObject ?? current.actionObject ?? "";
      check = await this.assertCompilable(args.repositoryId, actionObject, script);
      if (args.script !== undefined) body.script = args.script;
    }
    if (Object.keys(body).length === 0) {
      throw new Error("Provide at least one of titles, actionObject, script or columns");
    }
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}",
      pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
      body,
    });
    const relation = await this.client.request<RelationView>({
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}",
      pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
    });
    return { updated: true, relation, check };
  }

  /** Refuses while a matrix refers to the relation, unless force is set. */
  async deleteRelation(args: { repositoryId: string; relationId: string; force?: boolean }) {
    if (!args.force) {
      const users = await this.matricesReferring(args.repositoryId, args.relationId);
      if (users.length > 0) {
        throw new Error(
          `Refused: matrices ${users.join(", ")} refer to relation ${args.relationId}. Update or delete them first, or pass force: true.`,
        );
      }
    }
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}",
      pathParams: { repositoryId: args.repositoryId, relationId: args.relationId },
    });
    return { deleted: args.relationId };
  }

  private async matricesReferring(repositoryId: string, id: string): Promise<string[]> {
    const page = await this.client.request<Page<Record<string, unknown>>>({
      path: "/api/v1/repositories/{repositoryId}/matrices",
      pathParams: { repositoryId },
      query: { maxResults: 500 },
    });
    return (page.data ?? [])
      .filter((m) => JSON.stringify({ ...m, uuid: undefined }).includes(id))
      .map((m) => String(m.uuid));
  }

  // ── Matrices ───────────────────────────────────────────────────────────

  /** Unknown list ids make the backend fail with 500, so check them first. */
  private async assertListsExist(repositoryId: string, body: Record<string, unknown>) {
    for (const key of ["xlist", "ylist"] as const) {
      const listId = body[key];
      if (listId === undefined) continue;
      if (typeof listId !== "string" || !listId) {
        throw new Error(`${key} must be a list UUID (see get_lists)`);
      }
      try {
        await this.client.request({
          path: "/api/v1/repositories/{repositoryId}/lists/{listId}",
          pathParams: { repositoryId, listId },
        });
      } catch (error) {
        if (!isNotFound(error)) throw error;
        throw new Error(
          `Refused: ${key} ${listId} is not a list in this repository (see get_lists)`,
        );
      }
    }
  }

  /**
   * Creates a matrix that the 2c8 UI can read. POST …/matrices checks the matrix and turns
   * language UUIDs into the locales of the icons, but stores XML that the UI cannot read (see
   * matrix-storage.ts). So that entry is read, removed and written again as plugin data in the
   * UI's form, as the UI itself stores a matrix. The matrix keeps its UUID.
   */
  async createMatrix(args: { repositoryId: string; matrix: Record<string, unknown> }) {
    const m = args.matrix;
    if (typeof m.xlist !== "string" || typeof m.ylist !== "string") {
      throw new Error("xlist and ylist (list UUIDs from get_lists) are required");
    }
    if (!Array.isArray(m.relations) || m.relations.length === 0) {
      throw new Error("relations must contain at least one entry");
    }
    await this.assertListsExist(args.repositoryId, m);
    const { repositoryId } = args;
    const made = await this.client.request<{ uuid?: string }>({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/matrices",
      pathParams: { repositoryId },
      // 2c8 answers 500 to a matrix without hideEmpty.
      body: { hideEmpty: true, ...m, uuid: undefined },
    });
    const matrixId = made?.uuid;
    if (!matrixId) throw new Error("2c8 answered without the UUID of the new matrix");
    let removed = false;
    try {
      const entry = await this.findMatrixEntry(repositoryId, matrixId);
      const xml = toUiMatrixXml(entry.xml);
      await this.client.request({
        method: "DELETE",
        path: "/api/v1/repositories/{repositoryId}/plugin-data/{pluginDataId}",
        pathParams: { repositoryId, pluginDataId: entry.uuid },
      });
      removed = true;
      await this.client.request({
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/plugin-data",
        pathParams: { repositoryId },
        body: { plugin: MATRIX_PLUGIN, key: MATRIX_KEY, root: true, textContent: xml },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (removed) {
        throw new Error(
          `The matrix was not created: storing it for the 2c8 UI failed (${reason}).`,
        );
      }
      const cleanup = await this.client
        .request({
          method: "DELETE",
          path: "/api/v1/repositories/{repositoryId}/matrices/{matrixId}",
          pathParams: { repositoryId, matrixId },
        })
        .then(
          () => "It was removed again.",
          () => `It could not be removed: delete matrix ${matrixId} by hand.`,
        );
      throw new Error(
        `The matrix was created through the API but could not be stored in the form the 2c8 UI reads (${reason}). ${cleanup}`,
      );
    }
    return { ...(await this.getMatrix(repositoryId, matrixId)), storedForUi: true };
  }

  /**
   * Changes a matrix (partial update) and stores the result again in the UI's form: PATCH
   * …/matrices rewrites the stored XML in the form the UI cannot read, also for a matrix that
   * was made in the UI.
   */
  async updateMatrix(args: {
    repositoryId: string;
    matrixId: string;
    matrix: Record<string, unknown>;
  }) {
    const { repositoryId, matrixId } = args;
    await this.assertListsExist(repositoryId, args.matrix);
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/matrices/{matrixId}",
      pathParams: { repositoryId, matrixId },
      body: { ...args.matrix, uuid: undefined },
    });
    const storedForUi = await this.storeMatrixForUi(repositoryId, matrixId);
    return { updated: true, storedForUi, matrix: await this.getMatrix(repositoryId, matrixId) };
  }

  /** Rewrites a stored matrix in the UI's form. False when it already was in that form. */
  async storeMatrixForUi(repositoryId: string, matrixId: string): Promise<boolean> {
    const entry = await this.findMatrixEntry(repositoryId, matrixId);
    if (isUiMatrixXml(entry.xml)) return false;
    await this.client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/plugin-data/{pluginDataId}",
      pathParams: { repositoryId, pluginDataId: entry.uuid },
      body: { textContent: toUiMatrixXml(entry.xml) },
    });
    return true;
  }

  private getMatrix(repositoryId: string, matrixId: string) {
    return this.client.request<Record<string, unknown>>({
      path: "/api/v1/repositories/{repositoryId}/matrices/{matrixId}",
      pathParams: { repositoryId, matrixId },
    });
  }

  private matrixText(repositoryId: string, pluginDataId: string) {
    return this.client.request<string>({
      path: "/api/v1/repositories/{repositoryId}/plugin-data/{pluginDataId}/text-content",
      pathParams: { repositoryId, pluginDataId },
      headers: { Accept: "text/plain" },
      responseType: "text",
    });
  }

  /**
   * The plugin data entry that stores a matrix. The API stores a matrix it creates under the
   * matrix's own UUID; the UI uses another, so the other entries are searched as well.
   */
  private async findMatrixEntry(
    repositoryId: string,
    matrixId: string,
  ): Promise<{ uuid: string; xml: string }> {
    const holds = (xml: string) => {
      try {
        return matrixUuidOf(xml)?.toLowerCase() === matrixId.toLowerCase();
      } catch {
        return false;
      }
    };
    try {
      const xml = await this.matrixText(repositoryId, matrixId);
      if (holds(xml)) return { uuid: matrixId, xml };
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const entries = await readAllPages<{ uuid?: string; key?: string; plugin?: string }>(
      this.client as TwoC8Client,
      { path: "/api/v1/repositories/{repositoryId}/plugin-data", pathParams: { repositoryId } },
    );
    for (const entry of entries) {
      if (entry.key !== MATRIX_KEY || !entry.uuid || entry.uuid === matrixId) continue;
      const xml = await this.matrixText(repositoryId, entry.uuid);
      if (holds(xml)) return { uuid: entry.uuid, xml };
    }
    throw new Error(`the stored data of matrix ${matrixId} was not found`);
  }

  async deleteMatrix(args: { repositoryId: string; matrixId: string }) {
    await this.client.request({
      method: "DELETE",
      path: "/api/v1/repositories/{repositoryId}/matrices/{matrixId}",
      pathParams: { repositoryId: args.repositoryId, matrixId: args.matrixId },
    });
    return { deleted: args.matrixId };
  }
}
