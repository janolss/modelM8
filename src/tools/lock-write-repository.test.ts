import { describe, expect, it } from "vitest";
import { TwoC8ApiError, type TwoC8Client } from "../api/twoc8-client.js";
import { createWriteScopeFromConfig } from "../domain/write-scope.js";
import { lockWriteRepository } from "./scope-tools.js";

const ID = "0b6f6f7e-1111-4222-8333-944444444444";

function setup(
  answer: { name?: string } | Error,
  policy: { denyRepositoryNames?: string[]; allowUnknownRepositoryName?: boolean } = {},
) {
  const client = {
    request: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as TwoC8Client;
  const writeScope = createWriteScopeFromConfig({
    requireLockBeforeWrite: true,
    autoLockOnCreate: true,
    unlockMode: "confirm_phrase",
    denyRepositoryIds: [],
    denyRepositoryNames: policy.denyRepositoryNames ?? [],
    allowUnknownRepositoryName: policy.allowUnknownRepositoryName,
  });
  return { ctx: { client, writeScope }, writeScope };
}

describe("lock_write_repository", () => {
  it("locks with the name from 2c8", async () => {
    const { ctx } = setup({ name: "Sandbox" }, { denyRepositoryNames: ["Production"] });
    const snapshot = await lockWriteRepository(ctx, { repositoryId: ID });
    expect(snapshot).toMatchObject({ locked: true, repositoryId: ID, repositoryName: "Sandbox" });
  });

  it("refuses a denied name from 2c8 even when the caller gives another name", async () => {
    const { ctx } = setup({ name: "Production" }, { denyRepositoryNames: ["production"] });
    await expect(lockWriteRepository(ctx, { repositoryId: ID })).rejects.toThrow(/denied/);
    await expect(
      lockWriteRepository(ctx, { repositoryId: ID, repositoryName: "Sandbox" }),
    ).rejects.toThrow(/does not match/);
  });

  it("does not let a caller's name stand in for a failed lookup when names are denied", async () => {
    const { ctx, writeScope } = setup(new TwoC8ApiError(503, "", "GET", "/x"), {
      denyRepositoryNames: ["Production"],
    });
    await expect(
      lockWriteRepository(ctx, { repositoryId: ID, repositoryName: "Sandbox" }),
    ).rejects.toThrow(/name_unknown/);
    expect(writeScope.snapshot().locked).toBe(false);
  });

  it("keeps the caller's name as fallback when the operator allows unknown names", async () => {
    const { ctx } = setup(new Error("connection failed"), {
      denyRepositoryNames: ["Production"],
      allowUnknownRepositoryName: true,
    });
    await expect(
      lockWriteRepository(ctx, { repositoryId: ID, repositoryName: "Production" }),
    ).rejects.toThrow(/denied/);
    const snapshot = await lockWriteRepository(ctx, {
      repositoryId: ID,
      repositoryName: "Sandbox",
    });
    expect(snapshot.repositoryName).toBe("Sandbox");
  });

  it("uses the caller's name without a name deny list", async () => {
    const { ctx } = setup(new Error("connection failed"));
    const snapshot = await lockWriteRepository(ctx, {
      repositoryId: ID,
      repositoryName: "Sandbox",
    });
    expect(snapshot).toMatchObject({ locked: true, repositoryName: "Sandbox" });
  });

  it("never locks a repository 2c8 does not know", async () => {
    const { ctx, writeScope } = setup(new TwoC8ApiError(404, "", "GET", "/x"));
    await expect(lockWriteRepository(ctx, { repositoryId: ID })).rejects.toThrow(/does not exist/);
    expect(writeScope.snapshot().locked).toBe(false);
  });
});
