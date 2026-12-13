import { expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { ProcessReader } from "./process-reader.js";

it("shows a symbol as it is now, not as it was first read", async () => {
  let symbol: Record<string, unknown> = { uuid: "s", titles: { en: { title: "Audit" } } };
  const client = { request: async () => symbol } as unknown as TwoC8Client;
  const reader = new ProcessReader(client);
  const read = () => reader.getObjectDocuments({ repositoryId: "r", symbolId: "s" });

  expect(await read()).toMatchObject({ title: "Audit", documents: [] });
  symbol = { uuid: "s", titles: { en: { title: "Revision" } }, documents: [{ id: "d" }] };
  const after = await read();
  expect(after.title).toBe("Revision");
  expect(after.documents).toHaveLength(1);
});
