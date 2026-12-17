import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { TwoC8ApiError } from "../api/twoc8-client.js";
import type { ToolContext } from "../tools/context.js";
import { buildAbsoluteDocumentBody, joinRootValueAndRelativePath } from "./document-paths.js";
import { normalizeRepositoryId } from "./write-scope.js";

type Context = Pick<ToolContext, "client" | "documents" | "quality" | "writeScope"> & {
  writer: NonNullable<ToolContext["writer"]>;
};

/** Starts the error of a call that failed before its first write, so a client need not reconcile. */
export const NOTHING_WRITTEN = "Nothing was written to 2c8.";

type Args = {
  repositoryId: string;
  documentRootKey: string;
  relativePath: string;
  title: string;
  expectedSourceFile: string;
  expectedSourceSha256: string;
  probeId?: string;
};

/** A bounded temporary fixture. Existing or newly created source documents are never deleted. */
export async function runImsDocumentSmoke(ctx: Context, args: Args) {
  let writing = false;
  try {
    return await smoke(ctx, args, () => {
      writing = true;
    });
  } catch (error) {
    if (writing) throw error;
    throw new Error(`${NOTHING_WRITTEN} ${error instanceof Error ? error.message : String(error)}`);
  }
}

function folderOf(file: string, relativePath: string): string | undefined {
  const normal = file.replaceAll("\\", "/");
  const tail = `/${relativePath.replaceAll("\\", "/")}`;
  return normal.endsWith(tail) ? normal.slice(0, -tail.length) : undefined;
}

async function documentTypeTitles(ctx: Context, repositoryId: string) {
  const page = await ctx.client.request<
    { data?: Array<{ uuid?: string; name?: string }> } | Array<{ uuid?: string; name?: string }>
  >({ path: "/api/v1/repositories/{repositoryId}/languages", pathParams: { repositoryId } });
  const languages = Array.isArray(page) ? page : (page.data ?? []);
  return Object.fromEntries(
    languages.flatMap((language) =>
      language.uuid
        ? [
            [
              language.uuid,
              {
                title: language.name?.toLowerCase() === "svenska" ? "Dokument" : "Document",
                translated: true,
              },
            ],
          ]
        : [],
    ),
  );
}

async function smoke(ctx: Context, args: Args, startWriting: () => void) {
  const { repositoryId, documentRootKey, relativePath, title } = args;
  const scope = ctx.writeScope.snapshot();
  if (!scope.locked || scope.repositoryId !== normalizeRepositoryId(repositoryId))
    throw new Error("Target repository must be locked before document smoke");
  const { roots } = await ctx.documents.listRoots(repositoryId);
  const existingRoot = roots.find((item) => item.key === documentRootKey);
  // Without the root, the selected file says where it is: its path minus relativePath.
  const rootValue = existingRoot?.value ?? folderOf(args.expectedSourceFile, relativePath);
  if (!rootValue) throw new Error("The requested document root is unavailable");
  let { documentTypes } = await ctx.documents.listTypes(repositoryId);
  const languageIds = await ctx.documents.listLanguageIds(repositoryId);
  if (!languageIds.length) throw new Error("No repository language is available");
  const descriptions = await ctx.client.request<unknown>({
    path: "/api/v1/repositories/{repositoryId}/description-types",
    pathParams: { repositoryId },
  });
  const entries = Array.isArray(descriptions)
    ? descriptions
    : descriptions &&
        typeof descriptions === "object" &&
        "data" in descriptions &&
        Array.isArray(descriptions.data)
      ? descriptions.data
      : [];
  const descriptionTypeIds = entries
    .map((item) => item?.uuid)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (!descriptionTypeIds.length)
    throw new Error(
      "No description type with an ID is available. Create one with create_description_type.",
    );
  const absoluteUrl = joinRootValueAndRelativePath(rootValue, relativePath);
  if (!absoluteUrl.startsWith("file:///"))
    throw new Error("Document smoke requires a local source file");
  const actualFile = await realpath(fileURLToPath(absoluteUrl));
  const expectedFile = await realpath(args.expectedSourceFile);
  if (actualFile !== expectedFile || !(await stat(actualFile)).isFile())
    throw new Error("Document link does not identify the selected source file");
  async function sourceMatches(): Promise<boolean> {
    const hash = createHash("sha256");
    let total = 0;
    for await (const chunk of createReadStream(actualFile)) {
      total += chunk.length;
      if (total > 64 * 1024 * 1024) throw new Error("Document source exceeds the import limit");
      hash.update(chunk);
    }
    return hash.digest("hex") === args.expectedSourceSha256;
  }
  if (!(await sourceMatches())) throw new Error("Document source has changed since import");
  if (!existingRoot) {
    startWriting();
    await ctx.documents.createDocumentRoot(repositoryId, {
      key: documentRootKey,
      value: rootValue,
      titles: Object.fromEntries(languageIds.map((id) => [id, { title: documentRootKey }])),
    });
  }
  if (!documentTypes.some((type) => type.uuid)) {
    startWriting();
    await ctx.documents.createDocumentType(repositoryId, {
      titles: await documentTypeTitles(ctx, repositoryId),
    });
    ({ documentTypes } = await ctx.documents.listTypes(repositoryId));
    if (!documentTypes.some((type) => type.uuid))
      throw new Error("The document type was not found after it was created");
  }
  const titles = Object.fromEntries(languageIds.map((id) => [id, title]));
  const body = buildAbsoluteDocumentBody({
    documentRootValue: rootValue,
    relativePath,
    title,
    languageId: languageIds[0],
    extraTitles: titles,
    documentTypes: documentTypes
      .map((type) => type.uuid)
      .filter((id): id is string => Boolean(id))
      .slice(0, 1),
  });
  const fixture = `IMS smoke ${args.probeId ?? randomUUID()}`;
  let modelId: string | undefined;
  let symbolId: string | undefined;
  let documentId: string | undefined;
  let linked = false;
  let step = "create-model";
  let failure: string | undefined;
  let reused = false;
  let allPass = false;
  let attachmentVerified = false;
  const cleanupErrors: string[] = [];
  let modelAbsent = false;
  let symbolAbsent = false;
  startWriting();
  try {
    const model = await ctx.writer.createProcessModel({
      repositoryId,
      title: fixture,
      languageId: languageIds[0],
    });
    const data = model.data as { uuid?: string; model?: { uuid?: string } };
    modelId = data?.uuid ?? data?.model?.uuid;
    if (!modelId) throw new Error("Temporary model ID missing");
    step = "create-symbol";
    const added = await ctx.writer.addProcessStep({
      repositoryId,
      modelId,
      title: fixture,
      languageId: languageIds[0],
      forceCreate: true,
    });
    symbolId = added.data.symbolId;
    if (!symbolId) throw new Error("Temporary symbol ID missing");
    step = "create-document";
    const first = await ctx.documents.createOrReuseMtDocument(repositoryId, body);
    documentId = first.documentId;
    if (!documentId) throw new Error("Document ID missing");
    step = "link-document";
    await ctx.documents.linkDocumentsToSymbol({
      repositoryId,
      symbolId,
      documentIds: [documentId],
    });
    linked = true;
    step = "reuse-document";
    const second = await ctx.documents.createOrReuseMtDocument(repositoryId, body);
    reused = second.reused && second.documentId === documentId;
    if (!reused) throw new Error("Second document creation did not reuse the same document");
    step = "verify-attachment";
    await ctx.documents.linkDocumentsToSymbol({
      repositoryId,
      symbolId,
      documentIds: [documentId],
    });
    const symbol = await ctx.client.request<{
      documents?: Array<string | { id?: string; uuid?: string }>;
    }>({
      path: "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
      pathParams: { repositoryId, symbolId },
      query: { projection: "ALL" },
    });
    const refs = (symbol.documents ?? []).map((ref) =>
      typeof ref === "string" ? ref : (ref.id ?? ref.uuid),
    );
    attachmentVerified = refs.length === 1 && refs[0] === documentId;
    if (!attachmentVerified) throw new Error("Document attachment was not confirmed exactly once");
    step = "verify-languages";
    const verification = await ctx.quality.verifyDocumentLinks({
      repositoryId,
      documentIds: [documentId],
      checkFileExists: true,
    });
    const verifiedLanguages = verification.data.languageIds;
    allPass =
      verification.data.allPass === true &&
      verification.data.truncated === false &&
      verification.data.documentCount === 1 &&
      verification.data.checkedCount === languageIds.length &&
      verifiedLanguages.length === languageIds.length &&
      languageIds.every((id) => verifiedLanguages.includes(id));
    if (!allPass) throw new Error("Document links were not verified for every active language");
    step = "cleanup";
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    if (linked && symbolId && documentId) {
      try {
        await ctx.documents.unlinkDocumentsFromSymbol({
          repositoryId,
          symbolId,
          documentIds: [documentId],
        });
      } catch (error) {
        cleanupErrors.push(`unlink: ${String(error)}`);
      }
    }
    if (modelId) {
      try {
        await ctx.writer.deleteModel({ repositoryId, modelId });
      } catch (error) {
        cleanupErrors.push(`model: ${String(error)}`);
      }
    }
    if (symbolId) {
      try {
        const deleted = await ctx.writer.deleteSymbols({ repositoryId, symbolIds: [symbolId] });
        if (deleted.data.errors.length || !deleted.data.deleted.includes(symbolId))
          cleanupErrors.push("symbol deletion was not confirmed");
      } catch (error) {
        cleanupErrors.push(`symbol: ${String(error)}`);
      }
    }
  }
  async function absent(path: string, idKey: "modelId" | "symbolId", id: string): Promise<boolean> {
    try {
      await ctx.client.request({ path, pathParams: { repositoryId, [idKey]: id } });
      return false;
    } catch (error) {
      return error instanceof TwoC8ApiError && error.status === 404;
    }
  }
  if (modelId && symbolId && cleanupErrors.length === 0) {
    modelAbsent = await absent(
      "/api/v1/repositories/{repositoryId}/models/{modelId}",
      "modelId",
      modelId,
    );
    symbolAbsent = await absent(
      "/api/v1/repositories/{repositoryId}/symbols/{symbolId}",
      "symbolId",
      symbolId,
    );
    if (!modelAbsent || !symbolAbsent)
      cleanupErrors.push("temporary fixture absence was not verified");
  }
  const cleanupVerified = Boolean(
    modelId && symbolId && modelAbsent && symbolAbsent && cleanupErrors.length === 0,
  );
  if (!failure && !(await sourceMatches().catch(() => false)))
    failure = "Document source changed during the smoke test";
  const passed = !failure && cleanupVerified && reused && allPass && attachmentVerified;
  return {
    data: {
      passed,
      cleanupVerified,
      repositoryId,
      documentRootKey,
      relativePath,
      absoluteUrl,
      languageIds,
      descriptionTypeIds,
      documentTypeIds: documentTypes
        .map((type) => type.uuid)
        .filter((id): id is string => Boolean(id)),
      documentId,
      reused,
      allPass,
      attachmentVerified,
      fixture,
      modelId,
      symbolId,
      step,
      failure,
      cleanupErrors,
    },
    methodologyNotes: [
      "Only the temporary model and force-created symbol are removed; the source document is retained for reuse.",
      "After mass document linking, match document roots in the 2c8 UI.",
    ],
  };
}
