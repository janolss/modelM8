import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { TwoC8ApiError } from "../api/twoc8-client.js";
import { WriteScopeError } from "../domain/write-scope.js";
import { PROCESS_INSTANCE } from "../instance.js";
import { getPackageMetadata } from "../package-metadata.js";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import { repositoryId } from "./schemas.js";

type RepositoryLookup = { found: true; name?: string } | { found: false } | { found: undefined };

/** The repository as 2c8 knows it: its name, missing (404), or unknown because the lookup failed. */
async function lookUpRepository(
  ctx: Pick<ToolContext, "client">,
  id: string,
): Promise<RepositoryLookup> {
  try {
    const repo = await ctx.client.request<{ name?: string }>({
      path: "/api/v1/repositories/{repositoryId}",
      pathParams: { repositoryId: id },
    });
    const name = typeof repo?.name === "string" ? repo.name.trim() || undefined : undefined;
    return { found: true, name };
  } catch (error) {
    if (error instanceof TwoC8ApiError && error.status === 404) {
      return { found: false };
    }
    return { found: undefined };
  }
}

/**
 * lock_write_repository. With a name deny list the name must come from 2c8: a name the caller
 * supplies is checked against the list but never replaces the name 2c8 could not give, unless
 * TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME allows it.
 */
export async function lockWriteRepository(
  ctx: Pick<ToolContext, "client" | "writeScope">,
  args: { repositoryId: string; repositoryName?: string },
) {
  const lookup = await lookUpRepository(ctx, args.repositoryId);
  if (lookup.found === false) {
    throw new WriteScopeError(
      "invalid",
      `Repository ${args.repositoryId} does not exist (2c8 answered 404). Nothing was locked.`,
    );
  }
  const apiName = lookup.found ? lookup.name : undefined;
  const callerName = args.repositoryName?.trim() || undefined;
  if (callerName && apiName && callerName !== apiName) {
    throw new WriteScopeError(
      "name_mismatch",
      `repositoryName "${callerName}" does not match repository ${args.repositoryId} ("${apiName}").`,
    );
  }
  if (callerName && ctx.writeScope.isDeniedName(callerName)) {
    throw new WriteScopeError(
      "denied",
      `Cannot lock write scope to denied repository name "${callerName}".`,
    );
  }
  const policy = ctx.writeScope.getPolicy();
  if (!apiName && policy.denyRepositoryNames.length && !policy.allowUnknownRepositoryName) {
    throw new WriteScopeError(
      "name_unknown",
      "name_unknown: 2c8 did not give the repository name, so the name deny list cannot be checked. " +
        "A name supplied by the caller is not enough. Retry when 2c8 answers, or ask the operator.",
    );
  }
  // The API name when known; with no name deny list (or the explicit override) the caller's name.
  const name = apiName ?? callerName;
  return ctx.writeScope.lock({
    repositoryId: args.repositoryId,
    repositoryName: name,
    source: "explicit",
  });
}

/**
 * get_write_scope answer: the lock snapshot plus the loaded write configuration
 * and the process identity. Values come from the parsed config, never from the
 * environment, and carry no base URL, key or other secret.
 */
export function writeScopeReport(ctx: Pick<ToolContext, "config" | "writeScope">) {
  const { config } = ctx;
  return {
    ...ctx.writeScope.snapshot(),
    config: {
      writeMode: config.writeMode,
      writeModeSource: config.writeModeSource,
      allowWrites: config.allowWrites,
      allowDeletes: config.allowDeletes,
      allowRepositoryDelete: config.allowRepositoryDelete,
      allowUnknownRepositoryName: config.allowUnknownRepositoryName ?? false,
      requireLockBeforeWrite: config.requireLockBeforeWrite,
      unlockMode: config.unlockMode,
    },
    instance: {
      instanceId: PROCESS_INSTANCE.instanceId,
      startedAt: PROCESS_INSTANCE.startedAt,
      modelm8Version: getPackageMetadata().version,
    },
  };
}

export function registerScopeTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "get_write_scope",
    {
      description:
        "Return the current write-scope lock (target repositoryId), deny lists and unlock policy, " +
        "the effective write configuration (config: writeMode, allowWrites, allowDeletes, …) and " +
        "this process's identity (instance: instanceId, startedAt, modelm8Version). " +
        "Call before writes when unsure. Read tools are never scoped.",
      inputSchema: {},
    },
    async () => runTool(async () => writeScopeReport(ctx)),
  );

  server.registerTool(
    "lock_write_repository",
    {
      description:
        "Lock mutating MCP tools to one repositoryId for this modelM8 process. " +
        "Required before writes when requireLockBeforeWrite is enabled (default). " +
        "create_repository auto-locks when unlocked. With a name deny list the name must come from 2c8: if the lookup fails the lock fails with name_unknown, even with repositoryName, unless the operator allowed unknown names. A repository 2c8 does not know is never locked. Only the operator should unlock.",
      inputSchema: {
        repositoryId,
        repositoryName: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional expected name; checked against the name from 2c8 (mismatch → error) and against the name deny list",
          ),
      },
    },
    async (args) =>
      runTool(async () => {
        const snapshot = await lockWriteRepository(ctx, args);
        return {
          data: snapshot,
          methodologyNotes: [
            "Write scope locked. Mutating tools will reject other repositoryIds until unlock/restart.",
          ],
          nextSuggestedTools: ["get_write_scope", "list_languages", "find_models"],
        };
      }),
  );

  server.registerTool(
    "unlock_write_repository",
    {
      description:
        "Clear the write-scope lock so a different repository can be locked. " +
        "Subject to server unlock policy (confirm phrase, restart-only, or open). " +
        "Operators supply confirm when required; agents must not guess or retry unlock.",
      inputSchema: {
        confirm: z
          .string()
          .optional()
          .describe("Operator confirmation value when unlock policy requires it"),
      },
    },
    async (args) =>
      runTool(async () => {
        const snapshot = ctx.writeScope.unlock(args.confirm);
        return {
          data: snapshot,
          methodologyNotes: [
            snapshot.locked
              ? "Write scope still locked."
              : "Write scope unlocked. Call lock_write_repository before further writes.",
          ],
          nextSuggestedTools: snapshot.locked
            ? ["get_write_scope"]
            : ["lock_write_repository", "get_write_scope"],
        };
      }),
  );
}
