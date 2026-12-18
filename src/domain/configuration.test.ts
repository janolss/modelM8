import { describe, expect, it } from "vitest";
import { type RequestOptions, TwoC8ApiError } from "../api/twoc8-client.js";
import { ConfigurationService } from "./configuration.js";

const REPO = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const M1 = "33333333-3333-4333-8333-333333333333";
const M2 = "44444444-4444-4444-8444-444444444444";

type Handler = (o: RequestOptions) => unknown;

/** Fake client: answers by "METHOD path" and records every call. */
function fakeClient(routes: Record<string, Handler | unknown>) {
  const calls: RequestOptions[] = [];
  const client = {
    calls,
    async request<T>(o: RequestOptions): Promise<T> {
      calls.push(o);
      const key = `${o.method ?? "GET"} ${o.path}`;
      if (!(key in routes)) throw new Error(`unexpected call ${key}`);
      const route = routes[key];
      return (typeof route === "function" ? (route as Handler)(o) : route) as T;
    },
  };
  return client;
}

const notFound = () => {
  throw new TwoC8ApiError(404, "", "GET", "x");
};

const P = "/api/v1/repositories/{repositoryId}";

describe("model contexts", () => {
  it("lists only contexts of the requested repository", async () => {
    const client = fakeClient({
      [`GET ${P}/model-contexts`]: {
        startAt: 0,
        data: [
          { uuid: "a", repository: OTHER, models: [] },
          { uuid: "b", repository: REPO, models: [] },
        ],
      },
    });
    const out = await new ConfigurationService(client).listModelContexts({ repositoryId: REPO });
    expect(out.modelContexts.map((c) => c.uuid)).toEqual(["b"]);
    expect(out.hiddenFromOtherRepositories).toBe(1);
  });

  it("refuses to read or delete another repository's context", async () => {
    const client = fakeClient({
      [`GET ${P}/model-contexts/{modelContextId}`]: { uuid: "a", repository: OTHER },
    });
    const svc = new ConfigurationService(client);
    await expect(svc.getModelContext({ repositoryId: REPO, modelContextId: "a" })).rejects.toThrow(
      /belongs to another repository/,
    );
    await expect(
      svc.deleteModelContext({ repositoryId: REPO, modelContextId: "a" }),
    ).rejects.toThrow(/belongs to another repository/);
    expect(client.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("checks models and versions before creating", async () => {
    const client = fakeClient({
      [`GET ${P}/models/{modelId}`]: (o: RequestOptions) =>
        o.pathParams?.modelId === M1 ? { uuid: M1 } : notFound(),
      [`GET ${P}/models/{modelId}/versions/{versionNumber}`]: notFound,
    });
    const svc = new ConfigurationService(client);
    await expect(
      svc.createModelContext({
        repositoryId: REPO,
        models: [
          { modelId: M1, version: "3" },
          { modelId: M2, version: "0" },
        ],
      }),
    ).rejects.toThrow(/model .* has no version 3; model .* not found in repository/);
    expect(client.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("removes a context again when the backend dropped a model", async () => {
    const client = fakeClient({
      [`GET ${P}/models/{modelId}`]: { uuid: M1 },
      [`POST ${P}/model-contexts`]: { uuid: "ctx", repository: REPO, models: [] },
      [`DELETE ${P}/model-contexts/{modelContextId}`]: { ok: true },
    });
    await expect(
      new ConfigurationService(client).createModelContext({
        repositoryId: REPO,
        models: [{ modelId: M1, version: "0" }],
      }),
    ).rejects.toThrow(/dropped .*incomplete context was removed/);
    const del = client.calls.find((c) => c.method === "DELETE");
    expect(del?.pathParams?.modelContextId).toBe("ctx");
  });

  it("sends the model list as [{ uuid, version }] and replaces it with PUT", async () => {
    const stored = { uuid: "ctx", repository: REPO, models: [{ uuid: M1, version: "0" }] };
    const client = fakeClient({
      [`GET ${P}/models/{modelId}`]: { uuid: M1 },
      [`GET ${P}/model-contexts/{modelContextId}`]: stored,
      [`PUT ${P}/model-contexts/{modelContextId}`]: stored,
    });
    await new ConfigurationService(client).updateModelContext({
      repositoryId: REPO,
      modelContextId: "ctx",
      models: [{ modelId: M1, version: "0" }],
    });
    expect(client.calls.find((c) => c.method === "PUT")?.body).toEqual([
      { uuid: M1, version: "0" },
    ]);
  });
});

describe("custom relations", () => {
  it("refuses to create a relation whose script does not compile", async () => {
    const client = fakeClient({
      [`POST ${P}/relations/check`]: { compilable: false, resultType: "UNCOMPILABLE" },
    });
    await expect(
      new ConfigurationService(client).createRelation({
        repositoryId: REPO,
        titles: { en: { title: "R" } },
        actionObject: "ROLE",
        script: "list { nonsense",
        columns: ["entity.title"],
      }),
    ).rejects.toThrow(/does not compile/);
    expect(client.calls.some((c) => c.path === `${P}/relations` && c.method === "POST")).toBe(
      false,
    );
  });

  it("creates with uiGenerated false after a successful check", async () => {
    const client = fakeClient({
      [`POST ${P}/relations/check`]: { compilable: true, resultType: "MODEL" },
      [`POST ${P}/relations`]: (o: RequestOptions) => ({ uuid: "r1", ...(o.body as object) }),
    });
    const out = await new ConfigurationService(client).createRelation({
      repositoryId: REPO,
      titles: { en: { title: "R" } },
      actionObject: "ROLE",
      script: "list {}",
      columns: ["entity.title"],
    });
    expect(out.relation).toMatchObject({ uuid: "r1", uiGenerated: false, actionObject: "ROLE" });
  });

  it("checks a changed script against the stored actionObject before patching", async () => {
    const client = fakeClient({
      [`GET ${P}/relations/{relationId}`]: { uuid: "r1", actionObject: "ROLE", script: "old" },
      [`POST ${P}/relations/check`]: { compilable: true },
      [`PATCH ${P}/relations/{relationId}`]: { ok: true },
    });
    await new ConfigurationService(client).updateRelation({
      repositoryId: REPO,
      relationId: "r1",
      script: "new",
    });
    expect(client.calls.find((c) => c.path.endsWith("/check"))?.body).toEqual({
      actionObject: "ROLE",
      script: "new",
    });
    expect(client.calls.find((c) => c.method === "PATCH")?.body).toEqual({ script: "new" });
  });

  it("refuses to delete a relation a matrix refers to, unless forced", async () => {
    const client = fakeClient({
      [`GET ${P}/matrices`]: { data: [{ uuid: "m1", relations: [{ relation: "r1" }] }] },
      [`DELETE ${P}/relations/{relationId}`]: { ok: true },
    });
    const svc = new ConfigurationService(client);
    await expect(svc.deleteRelation({ repositoryId: REPO, relationId: "r1" })).rejects.toThrow(
      /matrices m1 refer/,
    );
    await expect(
      svc.deleteRelation({ repositoryId: REPO, relationId: "r1", force: true }),
    ).resolves.toEqual({ deleted: "r1" });
  });

  it("asks for the relation script as text/plain", async () => {
    const client = fakeClient({ [`GET ${P}/relations/{relationId}/script`]: "list {}" });
    const out = await new ConfigurationService(client).getRelationScript({
      repositoryId: REPO,
      relationId: "r1",
    });
    expect(out.script).toBe("list {}");
    expect(client.calls[0]?.headers).toEqual({ Accept: "text/plain" });
  });
});

describe("matrices", () => {
  it("refuses unknown lists before the backend fails with 500", async () => {
    const client = fakeClient({ [`GET ${P}/lists/{listId}`]: notFound });
    await expect(
      new ConfigurationService(client).createMatrix({
        repositoryId: REPO,
        matrix: { xlist: "x", ylist: "y", relations: [{ type: "RELATIONS" }] },
      }),
    ).rejects.toThrow(/xlist x is not a list/);
  });

  it("requires both lists and at least one relation", async () => {
    const svc = new ConfigurationService(fakeClient({}));
    await expect(
      svc.createMatrix({ repositoryId: REPO, matrix: { xlist: "x", relations: [{}] } }),
    ).rejects.toThrow(/xlist and ylist/);
    await expect(
      svc.createMatrix({ repositoryId: REPO, matrix: { xlist: "x", ylist: "y", relations: [] } }),
    ).rejects.toThrow(/relations must contain/);
  });

  const API_XML = `<matrix><field-value name="uuid" value="${M1}"/><title value="A" language="sv"/><relation type="RELATIONS" edgeType="RACI_RESPONSIBLE" icon="U"/></matrix>`;
  const matrix = { xlist: "x", ylist: "y", relations: [{ type: "RELATIONS" }] };

  it("stores a new matrix again as plugin data in the UI's form, under the same UUID", async () => {
    const client = fakeClient({
      [`GET ${P}/lists/{listId}`]: {},
      [`POST ${P}/matrices`]: { uuid: M1 },
      [`GET ${P}/plugin-data/{pluginDataId}/text-content`]: API_XML,
      [`DELETE ${P}/plugin-data/{pluginDataId}`]: undefined,
      [`POST ${P}/plugin-data`]: { uuid: "entry" },
      [`GET ${P}/matrices/{matrixId}`]: { uuid: M1 },
    });
    const out = await new ConfigurationService(client).createMatrix({ repositoryId: REPO, matrix });
    expect(out).toEqual({ uuid: M1, storedForUi: true });
    const steps = client.calls.map((c) => `${c.method ?? "GET"} ${c.path.replace(P, "")}`);
    expect(steps.slice(2)).toEqual([
      "POST /matrices",
      "GET /plugin-data/{pluginDataId}/text-content",
      "DELETE /plugin-data/{pluginDataId}",
      "POST /plugin-data",
      "GET /matrices/{matrixId}",
    ]);
    expect(client.calls[4]?.pathParams?.pluginDataId).toBe(M1);
    const body = client.calls[5]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ key: "matrix", root: true });
    expect(String(body.textContent)).toMatch(
      /^<\?xml[^>]*\?><entity><annotated>.*<custom><titles>/,
    );
  });

  it("removes a new matrix again when it cannot be stored for the UI", async () => {
    const client = fakeClient({
      [`GET ${P}/lists/{listId}`]: {},
      [`POST ${P}/matrices`]: { uuid: M1 },
      [`GET ${P}/plugin-data/{pluginDataId}/text-content`]: "<oops/>",
      [`GET ${P}/plugin-data`]: { data: [] },
      [`DELETE ${P}/matrices/{matrixId}`]: undefined,
    });
    await expect(
      new ConfigurationService(client).createMatrix({ repositoryId: REPO, matrix }),
    ).rejects.toThrow(/could not be stored in the form the 2c8 UI reads.*It was removed again/);
  });

  it("finds a matrix made in the UI by the UUID in its data, and rewrites it after a change", async () => {
    const uiMade = API_XML.replace(M1, M2);
    const client = fakeClient({
      [`PATCH ${P}/matrices/{matrixId}`]: undefined,
      [`GET ${P}/plugin-data/{pluginDataId}/text-content`]: (o: RequestOptions) => {
        if (o.pathParams?.pluginDataId === M2) notFound();
        return o.pathParams?.pluginDataId === "e2" ? uiMade : API_XML;
      },
      [`GET ${P}/plugin-data`]: {
        total: 3,
        data: [
          { uuid: "q", key: "query" },
          { uuid: "e1", key: "matrix" },
          { uuid: "e2", key: "matrix" },
        ],
      },
      [`PATCH ${P}/plugin-data/{pluginDataId}`]: undefined,
      [`GET ${P}/matrices/{matrixId}`]: { uuid: M2 },
    });
    const out = await new ConfigurationService(client).updateMatrix({
      repositoryId: REPO,
      matrixId: M2,
      matrix: { hideEmpty: false },
    });
    expect(out).toEqual({ updated: true, storedForUi: true, matrix: { uuid: M2 } });
    const patch = client.calls.find(
      (c) => c.method === "PATCH" && c.path.endsWith("{pluginDataId}"),
    );
    expect(patch?.pathParams?.pluginDataId).toBe("e2");
    expect(String((patch?.body as Record<string, unknown> | undefined)?.textContent)).toContain(M2);
  });
});

describe("repository", () => {
  const repo = { uuid: REPO, name: "Sandbox", template: false, draft: false };

  it("renames by sending only the name", async () => {
    const client = fakeClient({ [`PATCH ${P}`]: { ok: true }, [`GET ${P}`]: repo });
    await new ConfigurationService(client).updateRepository({ repositoryId: REPO, name: " New " });
    expect(client.calls[0]?.body).toEqual({ name: "New" });
  });

  it("deletes only with the exact name and never templates or drafts", async () => {
    for (const [stored, confirmName, error] of [
      [repo, "sandbox", /confirmName does not match/],
      [{ ...repo, template: true }, "Sandbox", /template repositories/],
      [{ ...repo, draft: true }, "Sandbox", /draft repository/],
    ] as const) {
      const client = fakeClient({ [`GET ${P}`]: stored, [`DELETE ${P}`]: { ok: true } });
      await expect(
        new ConfigurationService(client).deleteRepository({ repositoryId: REPO, confirmName }),
      ).rejects.toThrow(error);
      expect(client.calls.some((c) => c.method === "DELETE")).toBe(false);
    }
    const client = fakeClient({ [`GET ${P}`]: repo, [`DELETE ${P}`]: { ok: true } });
    await expect(
      new ConfigurationService(client).deleteRepository({
        repositoryId: REPO,
        confirmName: "Sandbox",
      }),
    ).resolves.toEqual({ deleted: REPO, name: "Sandbox" });
  });
});

describe("types and roots", () => {
  it("normalises a changed root value and refuses an empty update", async () => {
    const client = fakeClient({
      [`PATCH ${P}/document-roots/{documentRootId}`]: { ok: true },
      [`GET ${P}/document-roots/{documentRootId}`]: { uuid: "d" },
    });
    const svc = new ConfigurationService(client);
    await svc.updateDocumentRoot({
      repositoryId: REPO,
      documentRootId: "d",
      value: "https://example.com/docs",
    });
    expect(client.calls[0]?.body).toEqual({ value: "https://example.com/docs/" });
    await expect(
      svc.updateDocumentRoot({ repositoryId: REPO, documentRootId: "d" }),
    ).rejects.toThrow(/at least one/);
  });

  it("reads the type before deleting so a missing one fails cleanly", async () => {
    const client = fakeClient({
      [`GET ${P}/document-types/{documentTypeId}`]: notFound,
      [`DELETE ${P}/document-types/{documentTypeId}`]: { ok: true },
    });
    await expect(
      new ConfigurationService(client).deleteDocumentType({
        repositoryId: REPO,
        documentTypeId: "t",
      }),
    ).rejects.toThrow(/404/);
    expect(client.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("never sends an empty connectedTo for a description type", async () => {
    const svc = new ConfigurationService(fakeClient({}));
    await expect(
      svc.updateDescriptionType({ repositoryId: REPO, descriptionTypeId: "x", connectedTo: [] }),
    ).rejects.toThrow(/must not be empty/);
  });
});
