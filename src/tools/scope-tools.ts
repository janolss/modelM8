import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { WriteScopeError } from "../domain/write-scope.js";
import { PROCESS_INSTANCE } from "../instance.js";
import { getPackageMetadata } from "../package-metadata.js";
import { runTool } from "../util/tool-result.js";
import type { ToolContext } from "./context.js";
import { repositoryId } from "./schemas.js";

async function fetchRepositoryName(ctx: ToolContext, id: string): Promise<string | undefined> {
  try {
    const repo = await ctx.client.request<{ name?: string }>({
      path: "/api/v1/repositories/{repositoryId}",
      pathParams: { repositoryId: id },
    });
    return typeof repo?.name === "string" ? repo.name.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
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
        "create_repository auto-locks when unlocked. With a name deny list supply repositoryName if lookup fails, otherwise the lock fails with name_unknown unless explicitly overridden. Only the operator should unlock.",
      inputSchema: {
        repositoryId,
        repositoryName: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional expected name; verified against get_repository when possible (mismatch → error)",
          ),
      },
    },
    async (args) =>
      runTool(async () => {
        const apiName = await fetchRepositoryName(ctx, args.repositoryId);
        if (args.repositoryName && apiName && args.repositoryName.trim() !== apiName) {
          throw new WriteScopeError(
            "name_mismatch",
            `repositoryName "${args.repositoryName}" does not match repository ${args.repositoryId} ("${apiName}").`,
          );
        }
        // Prefer API name; fall back to caller-provided name when lookup fails
        const name = apiName ?? args.repositoryName?.trim();
        if (args.repositoryName && ctx.writeScope.isDeniedName(args.repositoryName)) {
          throw new WriteScopeError(
            "denied",
            `Cannot lock write scope to denied repository name "${args.repositoryName}".`,
          );
        }
        if (name && ctx.writeScope.isDeniedName(name)) {
          throw new WriteScopeError(
            "denied",
            `Cannot lock write scope to denied repository name "${name}".`,
          );
        }
        const snapshot = ctx.writeScope.lock({
          repositoryId: args.repositoryId,
          repositoryName: name,
          source: "explicit",
        });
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
