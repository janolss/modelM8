/**
 * POST endpoints that only read: resolving documents, checking relation
 * scripts and executing queries, lists, matrices and relations. Read tools are
 * never scoped, so these must not need a lock either. Every path parameter
 * must be a plain segment.
 */
export const READ_ONLY_POST_PATHS = new Set([
  "/api/v1/repositories/{repositoryId}/documents/sources/{sourceId}/documents/resolve",
  "/api/v1/repositories/{repositoryId}/relations/check",
  "/api/v1/repositories/{repositoryId}/relations/{relationId}/check",
  "/api/v1/repositories/{repositoryId}/queries/execute",
  "/api/v1/repositories/{repositoryId}/lists/execute",
  "/api/v1/repositories/{repositoryId}/lists/{listId}/execute",
  "/api/v1/repositories/{repositoryId}/matrices/{matrixId}/execute",
  "/api/v1/repositories/{repositoryId}/relations/execute",
  "/api/v1/repositories/{repositoryId}/relations/{relationId}/execute",
]);
