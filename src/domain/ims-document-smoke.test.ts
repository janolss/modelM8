import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TwoC8ApiError } from "../api/twoc8-client.js";
import { runImsDocumentSmoke } from "./ims-document-smoke.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "ims-smoke-test-"));
  dirs.push(dir);
  await writeFile(path.join(dir, "source.pdf"), "source");
  const writer = {
    createProcessModel: vi.fn().mockResolvedValue({ data: { uuid: "model" } }),
    addProcessStep: vi.fn().mockResolvedValue({ data: { symbolId: "symbol" } }),
    deleteModel: vi.fn().mockResolvedValue({}),
    deleteSymbols: vi.fn().mockResolvedValue({ data: { deleted: ["symbol"], errors: [] } }),
  };
  const documents = {
    listRoots: vi
      .fn()
      .mockResolvedValue({ roots: [{ key: "docs", value: pathToFileURL(`${dir}/`).href }] }),
    listTypes: vi.fn().mockResolvedValue({ documentTypes: [{ uuid: "type" }] }),
    listLanguageIds: vi.fn().mockResolvedValue(["sv", "en"]),
    createOrReuseMtDocument: vi
      .fn()
      .mockResolvedValueOnce({ documentId: "doc", reused: false })
      .mockResolvedValueOnce({ documentId: "doc", reused: true }),
    linkDocumentsToSymbol: vi.fn().mockResolvedValue({}),
    unlinkDocumentsFromSymbol: vi.fn().mockResolvedValue({}),
  };
  const quality = {
    verifyDocumentLinks: vi.fn().mockResolvedValue({
      data: {
        allPass: true,
        truncated: false,
        documentCount: 1,
        checkedCount: 2,
        languageIds: ["sv", "en"],
      },
    }),
  };
  const writeScope = { snapshot: vi.fn().mockReturnValue({ locked: true, repositoryId: "repo" }) };
  const client = {
    request: vi
      .fn()
      .mockResolvedValueOnce({ data: [{ uuid: "description-type" }] })
      .mockResolvedValueOnce({ documents: [{ id: "doc" }] })
      .mockRejectedValue(new TwoC8ApiError(404, "", "GET", "/fixture")),
  };
  const ctx = { writer, documents, quality, writeScope, client };
  const args = {
    repositoryId: "repo",
    documentRootKey: "docs",
    relativePath: "source.pdf",
    title: "Källa",
    expectedSourceFile: path.join(dir, "source.pdf"),
    expectedSourceSha256: createHash("sha256").update("source").digest("hex"),
    probeId: "11111111-1111-4111-8111-111111111111",
  };
  return { ctx, writer, documents, quality, writeScope, args };
}
const run = (ctx: unknown, args: Parameters<typeof runImsDocumentSmoke>[1]) =>
  runImsDocumentSmoke(ctx as Parameters<typeof runImsDocumentSmoke>[0], args);

describe("IMS document smoke", () => {
  it("says that nothing was written when a precondition fails", async () => {
    const { ctx, writer, documents, args } = await fixture();
    ctx.client.request = vi.fn().mockResolvedValue({ data: [] });
    await expect(run(ctx, args)).rejects.toThrow(
      /^Nothing was written to 2c8\. No description type .*create_description_type/,
    );
    expect(writer.createProcessModel).not.toHaveBeenCalled();
    expect(documents.createOrReuseMtDocument).not.toHaveBeenCalled();
  });

  it("makes the document root and document type itself when they are missing", async () => {
    const { ctx, documents, args } = await fixture();
    const created = vi.fn().mockResolvedValue({});
    Object.assign(documents, { createDocumentRoot: created, createDocumentType: created });
    documents.listRoots.mockResolvedValue({ roots: [] });
    documents.listTypes
      .mockResolvedValueOnce({ documentTypes: [] })
      .mockResolvedValue({ documentTypes: [{ uuid: "type" }] });
    ctx.client.request = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ uuid: "description-type" }] })
      .mockResolvedValueOnce({ data: [{ uuid: "sv", name: "Svenska" }] })
      .mockResolvedValueOnce({ documents: [{ id: "doc" }] })
      .mockRejectedValue(new TwoC8ApiError(404, "", "GET", "/fixture"));
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: true, documentTypeIds: ["type"] });
    expect(created).toHaveBeenCalledTimes(2);
  });

  it("checks reuse and every language and removes only its own fixture", async () => {
    const { ctx, writer, documents, quality, args } = await fixture();
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({
      passed: true,
      cleanupVerified: true,
      reused: true,
      allPass: true,
      attachmentVerified: true,
      documentId: "doc",
      languageIds: ["sv", "en"],
    });
    expect(writer.createProcessModel).toHaveBeenCalledWith(
      expect.objectContaining({ title: `IMS smoke ${args.probeId}` }),
    );
    expect(writer.addProcessStep).toHaveBeenCalledWith(
      expect.objectContaining({ forceCreate: true }),
    );
    expect(documents.createOrReuseMtDocument).toHaveBeenCalledTimes(2);
    const body = documents.createOrReuseMtDocument.mock.calls[0][1] as {
      languages: Record<string, { content: string }>;
    };
    expect(body.languages.sv.content).toBe(body.languages.en.content);
    expect(quality.verifyDocumentLinks).toHaveBeenCalledWith(
      expect.not.objectContaining({ languageId: expect.anything() }),
    );
    expect(documents.linkDocumentsToSymbol).toHaveBeenCalledTimes(2);
    expect(documents.unlinkDocumentsFromSymbol).toHaveBeenCalledOnce();
    expect(writer.deleteModel).toHaveBeenCalledWith({ repositoryId: "repo", modelId: "model" });
    expect(writer.deleteSymbols).toHaveBeenCalledWith({
      repositoryId: "repo",
      symbolIds: ["symbol"],
    });
  });
  it("rejects missing or duplicate document attachments", async () => {
    const { ctx, args } = await fixture();
    ctx.client.request
      .mockReset()
      .mockResolvedValueOnce({ data: [{ uuid: "description-type" }] })
      .mockResolvedValueOnce({ documents: [{ id: "doc" }, { id: "doc" }] })
      .mockRejectedValue(new TwoC8ApiError(404, "", "GET", "/fixture"));
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({
      passed: false,
      attachmentVerified: false,
      cleanupVerified: true,
    });
  });
  it("rejects an empty or incomplete language read-back even if it reports allPass", async () => {
    const { ctx, quality, args } = await fixture();
    quality.verifyDocumentLinks.mockResolvedValue({
      data: {
        allPass: true,
        truncated: false,
        documentCount: 1,
        checkedCount: 0,
        languageIds: ["sv", "en"],
      },
    });
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: false, allPass: false, cleanupVerified: true });
  });
  it("fails when the temporary objects still exist after deletion", async () => {
    const { ctx, args } = await fixture();
    ctx.client.request
      .mockReset()
      .mockResolvedValueOnce({ data: [{ uuid: "description-type" }] })
      .mockResolvedValueOnce({ documents: [{ id: "doc" }] })
      .mockResolvedValue({ uuid: "still-present" });
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: false, cleanupVerified: false });
  });
  it("rejects a root that resolves to another file", async () => {
    const { ctx, writer, args } = await fixture();
    const other = path.join(path.dirname(args.expectedSourceFile), "other.pdf");
    await writeFile(other, "different");
    await expect(run(ctx, { ...args, expectedSourceFile: other })).rejects.toThrow(
      "does not identify",
    );
    expect(writer.createProcessModel).not.toHaveBeenCalled();
  });
  it("requires a description type before creating a fixture", async () => {
    const { ctx, writer, args } = await fixture();
    ctx.client.request.mockReset().mockResolvedValue({ data: [] });
    await expect(run(ctx, args)).rejects.toThrow("No description type");
    expect(writer.createProcessModel).not.toHaveBeenCalled();
  });
  it("rejects a changed source before modifying the repository", async () => {
    const { ctx, writer, args } = await fixture();
    await writeFile(args.expectedSourceFile, "changed");
    await expect(run(ctx, args)).rejects.toThrow("changed since import");
    expect(writer.createProcessModel).not.toHaveBeenCalled();
  });
  it("fails if a source changes during the smoke test", async () => {
    const { ctx, quality, args } = await fixture();
    quality.verifyDocumentLinks.mockImplementation(async () => {
      await writeFile(args.expectedSourceFile, "changed");
      return {
        data: {
          allPass: true,
          truncated: false,
          documentCount: 1,
          checkedCount: 2,
          languageIds: ["sv", "en"],
        },
      };
    });
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: false, cleanupVerified: true });
  });
  it("fails closed when cleanup cannot be confirmed", async () => {
    const { ctx, writer, args } = await fixture();
    writer.deleteModel.mockRejectedValue(new Error("unavailable"));
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: false, cleanupVerified: false });
    expect(result.data.cleanupErrors).toHaveLength(1);
  });
  it("does not write when the source does not exist", async () => {
    const { ctx, writer, args } = await fixture();
    await expect(run(ctx, { ...args, relativePath: "missing.pdf" })).rejects.toThrow();
    expect(writer.createProcessModel).not.toHaveBeenCalled();
  });
  it("does not pass when the second link does not reuse the document", async () => {
    const { ctx, documents, args } = await fixture();
    ctx.client.request
      .mockReset()
      .mockResolvedValueOnce({ data: [{ uuid: "description-type" }] })
      .mockRejectedValue(new TwoC8ApiError(404, "", "GET", "/fixture"));
    documents.createOrReuseMtDocument
      .mockReset()
      .mockResolvedValueOnce({ documentId: "doc", reused: false })
      .mockResolvedValueOnce({ documentId: "other", reused: false });
    const result = await run(ctx, args);
    expect(result.data).toMatchObject({ passed: false, cleanupVerified: true, reused: false });
    expect(documents.unlinkDocumentsFromSymbol).toHaveBeenCalledOnce();
  });
});
