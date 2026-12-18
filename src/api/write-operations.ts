/**
 * Every 2c8 operation modelM8 sends that changes data, and where its target repository is.
 * TwoC8Client checks each mutating request against this table before sending it (see
 * assertClientWriteScope); a mutating operation without a row is refused, so a new endpoint must
 * be added here, with its target, before it can be used. openapi-coverage.test.ts keeps the
 * table and the calls in src/ in step.
 *
 * Requests that only read (GET and READ_ONLY_POST_PATHS) are not listed.
 */
export interface WriteOperation {
  /**
   * "path": pathParams.repositoryId is the repository written to.
   * "new": the request creates a repository (create_repository).
   */
  target: "path" | "new";
  /** Body fields that also name a repository; when present they must be writable too. */
  bodyRepositoryFields?: readonly string[];
}

const PATH: WriteOperation = { target: "path" };

export const WRITE_OPERATIONS: ReadonlyMap<string, WriteOperation> = new Map([
  ["POST /api/v1/repositories", { target: "new" }],
  ["PATCH /api/v1/repositories/{repositoryId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/description-types", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/document-roots", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/document-roots/{documentRootId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/document-roots/{documentRootId}", PATH],
  [
    "POST /api/v1/repositories/{repositoryId}/document-types",
    { target: "path", bodyRepositoryFields: ["repositoryId"] },
  ],
  [
    "PATCH /api/v1/repositories/{repositoryId}/document-types/{documentTypeId}",
    { target: "path", bodyRepositoryFields: ["repositoryId"] },
  ],
  ["DELETE /api/v1/repositories/{repositoryId}/document-types/{documentTypeId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/layer-types", PATH],
  ["POST /api/v1/repositories/{repositoryId}/matrices", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/matrices/{matrixId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/matrices/{matrixId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/model-contexts", PATH],
  ["PUT /api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/model-contexts/{modelContextId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/models", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/models/{modelId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/models/{modelId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from", PATH],
  [
    "DELETE /api/v1/repositories/{repositoryId}/models/{modelId}/broken-down-from/{breakdownId}",
    PATH,
  ],
  ["PATCH /api/v1/repositories/{repositoryId}/models/{modelId}/canvas", PATH],
  ["POST /api/v1/repositories/{repositoryId}/models/{modelId}/canvas/edges", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/models/{modelId}/canvas/edges/{edgeId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/models/{modelId}/canvas/vertices/{vertexId}", PATH],
  [
    "PATCH /api/v1/repositories/{repositoryId}/models/{modelId}/descriptions/{descriptionTypeId}",
    PATH,
  ],
  ["POST /api/v1/repositories/{repositoryId}/models/{modelId}/layers", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/models/{modelId}/layers/{layerTypeId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/models/{modelId}/versions", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/models/{modelId}/versions", PATH],
  ["POST /api/v1/repositories/{repositoryId}/mt-documents", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/mt-documents/{documentId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/mt-documents/{documentId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/plugin-data", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/plugin-data/{pluginDataId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/plugin-data/{pluginDataId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/relations", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/relations/{relationId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/relations/{relationId}", PATH],
  ["POST /api/v1/repositories/{repositoryId}/symbols", PATH],
  ["PATCH /api/v1/repositories/{repositoryId}/symbols/{symbolId}", PATH],
  ["DELETE /api/v1/repositories/{repositoryId}/symbols/{symbolId}", PATH],
  [
    "PATCH /api/v1/repositories/{repositoryId}/symbols/{symbolId}/descriptions/{descriptionTypeId}",
    PATH,
  ],
]);
