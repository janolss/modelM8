import { describe, expect, it } from "vitest";
import {
  assertClientWriteScope,
  createWriteScopeFromConfig,
  extractCreatedRepositoryId,
  WriteScope,
  WriteScopeError,
} from "./write-scope.js";

function scope(overrides: Partial<ConstructorParameters<typeof WriteScope>[0]> = {}): WriteScope {
  return new WriteScope({
    requireLockBeforeWrite: true,
    autoLockOnCreate: true,
    unlockMode: "confirm_phrase",
    unlockPhrase: "UNLOCK-TEST",
    denyRepositoryIds: ["denied-id"],
    denyRepositoryNames: [],
    ...overrides,
  });
}

describe("WriteScope", () => {
  it("blocks writes when unlocked and requireLockBeforeWrite", () => {
    const s = scope();
    expect(() => s.assertWritable("repo-a")).toThrow(WriteScopeError);
    expect(() => s.assertWritable("repo-a")).toThrow(/unlocked/);
  });

  it("allows any non-denied repo when unlocked and requireLockBeforeWrite=false", () => {
    const s = scope({ requireLockBeforeWrite: false });
    expect(() => s.assertWritable("repo-a")).not.toThrow();
    expect(() => s.assertWritable("denied-id")).toThrow(/deny list/);
  });

  it("locks and enforces matching repositoryId", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a", repositoryName: "TechSeed-IMS" });
    expect(() => s.assertWritable("repo-a")).not.toThrow();
    expect(() => s.assertWritable("repo-b")).toThrow(/outside write scope/);
  });

  it("refuses lock to denied id or name", () => {
    const s = scope({ denyRepositoryNames: ["Inera IMS"] });
    expect(() => s.lock({ repositoryId: "denied-id" })).toThrow(/denied/);
    expect(() => s.lock({ repositoryId: "repo-x", repositoryName: "Inera IMS" })).toThrow(/denied/);
  });

  it("refuses lock switch without unlock", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    expect(() => s.lock({ repositoryId: "repo-b" })).toThrow(/already locked/);
  });

  it("auto-locks on create when unlocked", () => {
    const s = scope();
    const snap = s.tryAutoLockOnCreate({
      repositoryId: "new-repo",
      repositoryName: "TechSeed-IMS",
    });
    expect(snap?.locked).toBe(true);
    expect(snap?.lockSource).toBe("create_repository");
    expect(s.snapshot().repositoryId).toBe("new-repo");
  });

  it("does not auto-lock when already locked", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    expect(s.tryAutoLockOnCreate({ repositoryId: "new-repo", repositoryName: "X" })).toBeNull();
    expect(s.snapshot().repositoryId).toBe("repo-a");
  });

  it("unlocks with confirm_phrase", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    expect(() => s.unlock("wrong")).toThrow(/does not match/);
    const snap = s.unlock("UNLOCK-TEST");
    expect(snap.locked).toBe(false);
  });

  it("rejects unlock when phrase not configured", () => {
    const s = scope({ unlockPhrase: undefined });
    s.lock({ repositoryId: "repo-a" });
    expect(() => s.unlock("anything")).toThrow(/no unlock phrase/);
  });

  it("rejects unlock in restart mode", () => {
    const s = scope({ unlockMode: "restart" });
    s.lock({ repositoryId: "repo-a" });
    expect(() => s.unlock()).toThrow(/unlockMode=restart/);
  });

  it("unlocks freely in open mode", () => {
    const s = scope({ unlockMode: "open" });
    s.lock({ repositoryId: "repo-a" });
    expect(s.unlock().locked).toBe(false);
  });
});

describe("WriteScope.releaseDeletedRepository", () => {
  it("clears the lock only for the deleted, locked repository", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a", repositoryName: "A" });
    expect(s.releaseDeletedRepository("repo-b").locked).toBe(true);
    const after = s.releaseDeletedRepository("repo-a");
    expect(after.locked).toBe(false);
    expect(after.repositoryName).toBeNull();
  });
});

describe("extractCreatedRepositoryId", () => {
  it("reads id/uuid/repositoryId", () => {
    expect(extractCreatedRepositoryId({ id: "a" })).toBe("a");
    expect(extractCreatedRepositoryId({ uuid: "b" })).toBe("b");
    expect(extractCreatedRepositoryId({ repositoryId: "c" })).toBe("c");
    expect(extractCreatedRepositoryId(null)).toBeUndefined();
  });
});

describe("assertClientWriteScope", () => {
  it("lets relation script checks through, but not saving or running relations", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    const check = {
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/relations/check",
      pathParams: { repositoryId: "repo-b" },
    };
    const checkSaved = {
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/relations/{relationId}/check",
      pathParams: { repositoryId: "repo-b", relationId: "r1" },
    };
    expect(() => assertClientWriteScope(s, check)).not.toThrow();
    expect(() => assertClientWriteScope(s, checkSaved)).not.toThrow();
    expect(() =>
      assertClientWriteScope(s, {
        ...checkSaved,
        pathParams: { repositoryId: "repo-b", relationId: ".." },
      }),
    ).toThrow(/no write rule/);
    expect(() =>
      assertClientWriteScope(s, {
        ...check,
        path: "/api/v1/repositories/{repositoryId}/relations",
      }),
    ).toThrow(/outside write scope/);
  });

  it("lets query, list, matrix and relation execution through while locked elsewhere or unlocked", () => {
    for (const locked of [false, true]) {
      const s = scope();
      if (locked) s.lock({ repositoryId: "repo-a" });
      for (const [path, pathParams] of [
        ["/api/v1/repositories/{repositoryId}/queries/execute", { repositoryId: "repo-b" }],
        ["/api/v1/repositories/{repositoryId}/lists/execute", { repositoryId: "repo-b" }],
        [
          "/api/v1/repositories/{repositoryId}/lists/{listId}/execute",
          { repositoryId: "repo-b", listId: "l1" },
        ],
        [
          "/api/v1/repositories/{repositoryId}/matrices/{matrixId}/execute",
          { repositoryId: "repo-b", matrixId: "m1" },
        ],
        ["/api/v1/repositories/{repositoryId}/relations/execute", { repositoryId: "repo-b" }],
        [
          "/api/v1/repositories/{repositoryId}/relations/{relationId}/execute",
          { repositoryId: "repo-b", relationId: "r1" },
        ],
      ] as const) {
        expect(() => assertClientWriteScope(s, { method: "POST", path, pathParams })).not.toThrow();
      }
      expect(() =>
        assertClientWriteScope(s, {
          method: "POST",
          path: "/api/v1/repositories/{repositoryId}/matrices",
          pathParams: { repositoryId: "repo-b" },
        }),
      ).toThrow(/Write blocked/);
    }
  });

  it("allows document resolution without affecting write scope enforcement", () => {
    const s = scope();
    const path =
      "/api/v1/repositories/{repositoryId}/documents/sources/{sourceId}/documents/resolve";
    const request = {
      method: "POST",
      path,
      pathParams: { repositoryId: "repo-b", sourceId: "mt.documents" },
    };
    expect(() => assertClientWriteScope(s, request)).not.toThrow();
    expect(s.snapshot().locked).toBe(false);
    s.lock({ repositoryId: "repo-a" });
    expect(() => assertClientWriteScope(s, request)).not.toThrow();
    expect(() => assertClientWriteScope(s, { ...request, method: "DELETE" })).toThrow(
      /no write rule/,
    );
    expect(() => assertClientWriteScope(s, { ...request, path: `${path}/other` })).toThrow(
      /no write rule/,
    );
    for (const sourceId of ["..", "x/y", "%2e%2e", "x\\y"]) {
      expect(() =>
        assertClientWriteScope(s, { ...request, pathParams: { repositoryId: "repo-b", sourceId } }),
      ).toThrow(/no write rule/);
    }
    expect(() =>
      assertClientWriteScope(s, {
        ...request,
        path: "/api/v1/repositories/{repositoryId}/mt-documents",
      }),
    ).toThrow(/outside write scope/);
  });

  it("checks the repository of a listed write and ignores GET", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    const path = "/api/v1/repositories/{repositoryId}/models";
    expect(() =>
      assertClientWriteScope(s, { method: "GET", path, pathParams: { repositoryId: "repo-b" } }),
    ).not.toThrow();
    expect(() =>
      assertClientWriteScope(s, { method: "POST", path, pathParams: { repositoryId: "repo-b" } }),
    ).toThrow(/outside write scope/);
    expect(() =>
      assertClientWriteScope(s, { method: "POST", path, pathParams: { repositoryId: "repo-a" } }),
    ).not.toThrow();
  });

  it("refuses a write that is not in the operation table, locked or not", () => {
    for (const locked of [false, true]) {
      const s = scope();
      if (locked) s.lock({ repositoryId: "repo-a" });
      for (const call of [
        { method: "POST", pathParams: { repositoryId: "repo-a" } },
        {
          method: "POST",
          path: "/api/v1/repositories/{repositoryId}/models/{modelId}/versions/accept",
          pathParams: { repositoryId: "repo-a", modelId: "m1" },
          body: { repository: "repo-b" },
        },
        { method: "DELETE", path: "/api/v1/api-keys/{apiKeyId}", pathParams: { apiKeyId: "k" } },
        { method: "PUT", path: "/api/v1/repositories/{repositoryId}/models" },
      ]) {
        expect(() => assertClientWriteScope(s, call)).toThrow(/no write rule/);
      }
    }
  });

  it("refuses a listed write without its repository path parameter", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    expect(() =>
      assertClientWriteScope(s, {
        method: "POST",
        path: "/api/v1/repositories/{repositoryId}/symbols",
        pathParams: {},
      }),
    ).toThrow(/without a repositoryId/);
  });

  it("checks the repository fields the table lists for a body", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    const call = {
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/document-types",
      pathParams: { repositoryId: "repo-a" },
    };
    expect(() =>
      assertClientWriteScope(s, { ...call, body: { repositoryId: "repo-a" } }),
    ).not.toThrow();
    expect(() => assertClientWriteScope(s, { ...call, body: { name: "x" } })).not.toThrow();
    expect(() => assertClientWriteScope(s, { ...call, body: { repositoryId: "repo-b" } })).toThrow(
      /outside write scope/,
    );
    expect(() => assertClientWriteScope(s, { ...call, body: { repositoryId: 7 } })).toThrow(
      /not a repository ID/,
    );
  });

  it("always refuses draft API paths, locked or not", () => {
    const s = scope();
    const draftCalls = [
      { method: "POST" as const, path: "/api/v1/repositories/draft/models" },
      {
        method: "POST" as const,
        path: "/api/v1/repositories/{repositoryId}/models/{modelId}/versions/accept",
        pathParams: { repositoryId: "draft", modelId: "m1" },
      },
    ];
    for (const call of draftCalls) {
      expect(() => assertClientWriteScope(s, call)).toThrow(
        /draft repository is not a write target/,
      );
    }
    s.lock({ repositoryId: "repo-a" });
    for (const call of draftCalls) {
      expect(() => assertClientWriteScope(s, call)).toThrow(
        /draft repository is not a write target/,
      );
    }
  });

  it("blocks create_repository while locked", () => {
    const s = scope();
    s.lock({ repositoryId: "repo-a" });
    expect(() =>
      assertClientWriteScope(s, {
        method: "POST",
        path: "/api/v1/repositories",
      }),
    ).toThrow(/Cannot create_repository while write scope is locked/);
  });

  it("allows create_repository when unlocked", () => {
    const s = scope();
    expect(() =>
      assertClientWriteScope(s, {
        method: "POST",
        path: "/api/v1/repositories",
      }),
    ).not.toThrow();
  });

  it("refuses the draft alias as a write target, locked or not", () => {
    const s = scope();
    expect(() => s.assertWritable("draft")).toThrow(/draft repository is not a write target/);
    s.lock({ repositoryId: "repo-a" });
    expect(() => s.assertWritable("Draft")).toThrow(/draft repository is not a write target/);
  });
});

describe("createWriteScopeFromConfig / shared instance", () => {
  it("keeps lock across simulated HTTP request boundaries when reused", () => {
    const shared = createWriteScopeFromConfig({
      requireLockBeforeWrite: true,
      autoLockOnCreate: true,
      unlockMode: "confirm_phrase",
      unlockPhrase: "X",
      denyRepositoryIds: [],
      denyRepositoryNames: [],
    });
    // Request 1: create/lock
    shared.tryAutoLockOnCreate({
      repositoryId: "034c768c-717e-463c-bdeb-eb5a02798c5d",
      repositoryName: "Inera IMS",
    });
    // Request 2: get_write_scope on same process instance
    expect(shared.snapshot().locked).toBe(true);
    expect(shared.snapshot().repositoryId).toBe("034c768c-717e-463c-bdeb-eb5a02798c5d");
    // Fresh instance (old HTTP bug) would look unlocked
    const fresh = createWriteScopeFromConfig({
      requireLockBeforeWrite: true,
      autoLockOnCreate: true,
      unlockMode: "confirm_phrase",
      denyRepositoryIds: [],
      denyRepositoryNames: [],
    });
    expect(fresh.snapshot().locked).toBe(false);
  });
});

describe("repository IDs in other letter case", () => {
  const denied = "0b6f6f7e-1111-4222-8333-944444444444";
  const target = "11111111-aaaa-4bbb-8ccc-dddddddddddd";
  const caseScope = () =>
    createWriteScopeFromConfig({
      requireLockBeforeWrite: true,
      autoLockOnCreate: true,
      unlockMode: "confirm_phrase",
      denyRepositoryIds: [denied.toUpperCase()],
      denyRepositoryNames: [],
    });

  it("refuses to lock a denied ID written in capitals or with spaces", () => {
    const s = caseScope();
    expect(() => s.lock({ repositoryId: denied })).toThrow(/denied/);
    expect(() => s.lock({ repositoryId: ` ${denied.toUpperCase()} ` })).toThrow(/denied/);
    expect(s.snapshot().locked).toBe(false);
  });

  it("refuses writes to a denied ID in any letter case", () => {
    const s = createWriteScopeFromConfig({
      requireLockBeforeWrite: false,
      autoLockOnCreate: true,
      unlockMode: "open",
      denyRepositoryIds: [denied],
      denyRepositoryNames: [],
    });
    for (const [method, path] of [
      ["PATCH", "/api/v1/repositories/{repositoryId}/symbols/{symbolId}"],
      ["DELETE", "/api/v1/repositories/{repositoryId}/symbols/{symbolId}"],
      ["POST", "/api/v1/repositories/{repositoryId}/symbols"],
    ]) {
      expect(() =>
        assertClientWriteScope(s, {
          method,
          path,
          pathParams: { repositoryId: denied.toUpperCase(), symbolId: "s" },
        }),
      ).toThrow(/deny list/);
    }
  });

  it("treats the locked repository as one ID whatever its letter case", () => {
    const s = caseScope();
    s.lock({ repositoryId: target.toUpperCase() });
    expect(s.snapshot().repositoryId).toBe(target);
    expect(() => s.assertWritable(target)).not.toThrow();
    expect(() => s.assertWritable(target.toUpperCase())).not.toThrow();
    expect(() => s.lock({ repositoryId: target })).not.toThrow();
    s.releaseDeletedRepository(target.toUpperCase());
    expect(s.snapshot().locked).toBe(false);
  });
});
