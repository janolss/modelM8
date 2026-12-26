import { expect, it, vi } from "vitest";
import { verifyImsBinding } from "./ims-binding.js";

it("requires a fresh read of the exact symbol and type in the chosen repository", async () => {
  const request = vi.fn().mockResolvedValue({ uuid: "s", objectType: "APPLICATION" });
  const client = { request } as unknown as Parameters<typeof verifyImsBinding>[0];
  await expect(verifyImsBinding(client, "r", "s", "application")).resolves.toEqual({
    repositoryId: "r",
    symbolId: "s",
    objectType: "application",
  });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ pathParams: { repositoryId: "r", symbolId: "s" } }),
  );
  await expect(verifyImsBinding(client, "r", "s", "core_document")).rejects.toThrow("mismatch");
  await expect(verifyImsBinding(client, "r", "x", "application")).rejects.toThrow("mismatch");
  await expect(verifyImsBinding(client, "draft", "s", "application")).rejects.toThrow("repository");
  request.mockResolvedValueOnce({ uuid: "s", objectType: "BUSINESS_OBJECT" });
  await expect(verifyImsBinding(client, "r", "s", "businessObject")).resolves.toMatchObject({
    objectType: "businessObject",
  });
  request.mockRejectedValueOnce(new Error("not found"));
  await expect(verifyImsBinding(client, "r", "s", "application")).rejects.toThrow("not found");
});
