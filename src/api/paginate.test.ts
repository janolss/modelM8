import { describe, expect, it } from "vitest";
import { IncompleteListingError, pageBatches, readAllPages } from "./paginate.js";
import type { TwoC8Client } from "./twoc8-client.js";

type Query = { startAt: string; maxResults: string };

function server(answer: (startAt: number, size: number) => { data?: unknown[]; total?: number }) {
  const calls: number[] = [];
  const client = {
    request: async ({ query }: { query: Query }) => {
      calls.push(Number(query.startAt));
      return answer(Number(query.startAt), Number(query.maxResults));
    },
  } as unknown as TwoC8Client;
  return { client, calls };
}

const rows = Array.from({ length: 7 }, (_, i) => ({ id: i }));
const request = { path: "/api/v1/x", pathParams: {}, pageSize: 3 };

describe("pageBatches", () => {
  it("reads to the server's total", async () => {
    const { client, calls } = server((s, n) => ({ data: rows.slice(s, s + n), total: 7 }));
    expect(await readAllPages(client, request)).toEqual(rows);
    expect(calls).toEqual([0, 3, 6]);
  });

  it("reads to an empty page when there is no total", async () => {
    const { client, calls } = server((s, n) => ({ data: rows.slice(s, s + n) }));
    expect(await readAllPages(client, request)).toEqual(rows);
    expect(calls).toEqual([0, 3, 6, 7]);
  });

  it("stops a server that ignores startAt instead of looping", async () => {
    const { client, calls } = server(() => ({ data: rows.slice(0, 3) }));
    const error = await readAllPages(client, request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IncompleteListingError);
    expect((error as IncompleteListingError).stoppedBy).toBe("no-progress");
    expect(calls).toEqual([0, 3]);
  });

  it("refuses a listing that ends before the total", async () => {
    const { client } = server((s, n) => ({ data: s < 3 ? rows.slice(s, s + n) : [], total: 7 }));
    await expect(readAllPages(client, request)).rejects.toMatchObject({
      stoppedBy: "total-not-reached",
      message: "Incomplete listing: /api/v1/x returned 3 of 7 rows",
    });
  });

  it("refuses more rows than maxRows", async () => {
    const { client } = server((s, n) => ({ data: rows.slice(s, s + n), total: 7 }));
    await expect(readAllPages(client, { ...request, maxRows: 5 })).rejects.toMatchObject({
      stoppedBy: "max-rows",
    });
  });

  it("starts at startAt and lets the caller stop early", async () => {
    const { client, calls } = server((s, n) => ({ data: rows.slice(s, s + n), total: 7 }));
    const seen: unknown[] = [];
    for await (const batch of pageBatches(client, { ...request, startAt: 2 })) {
      seen.push(...batch.rows);
      if (seen.length >= 3) break;
    }
    expect(seen).toEqual(rows.slice(2, 5));
    expect(calls).toEqual([2]);
  });
});
