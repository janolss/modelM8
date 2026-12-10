import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const repositoryId = "11111111-1111-4111-8111-111111111111";
const previous = "22222222-2222-4222-8222-222222222222";
const next = "33333333-3333-4333-8333-333333333333";
const shared = "44444444-4444-4444-8444-444444444444";
const other = "55555555-5555-4555-8555-555555555555";
const start = "66666666-6666-4666-8666-666666666666";
const end = "77777777-7777-4777-8777-777777777777";
const apiKey = "synthetic-bridge-key";

it("validates bridge UUIDs through built MCP stdio and synthetic 2c8 canvases", async () => {
  const requests: Array<{ method?: string; url?: string; key?: string | string[] }> = [];
  let previousSymbol: string | undefined = shared;
  let nextSymbol: string | undefined = shared;
  let detailTitlesEqual = false;
  const backend = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers["x-api-key"] });
    res.setHeader("Content-Type", "application/json");
    const model = [previous, next].find((id) =>
      [
        `/mt-backend/api/v1/repositories/${repositoryId}/models/${id}?projection=ALL`,
        `/mt-backend/api/v1/repositories/${repositoryId}/models/${id}/canvas`,
      ].includes(req.url ?? ""),
    );
    if (req.method !== "GET" || req.headers["x-api-key"] !== apiKey || !model) {
      res.writeHead(403).end(JSON.stringify({ error: "Unexpected request" }));
    } else if (req.url?.endsWith("?projection=ALL")) {
      res.end(
        JSON.stringify({ uuid: model, modelType: "process", titles: { lang: { title: model } } }),
      );
    } else {
      const isPrevious = model === previous;
      const bo = (uuid: string, title: string, symbol: string | undefined, x: number) => ({
        uuid,
        objectType: "businessObject",
        x,
        symbol,
        labels: { lang: { title } },
      });
      res.end(
        JSON.stringify({
          vertices: [
            bo(
              "input",
              isPrevious ? "Start" : detailTitlesEqual ? "Order" : "Detail input",
              isPrevious ? start : nextSymbol,
              40,
            ),
            {
              uuid: "activity",
              objectType: "activity",
              x: 150,
              labels: { lang: { title: "Work" } },
            },
            bo(
              "output",
              isPrevious ? (detailTitlesEqual ? "Order" : "Detail output") : "End",
              isPrevious ? previousSymbol : end,
              300,
            ),
          ],
          edges: [
            { uuid: "in", edgeType: "flow", fromVertex: "input", toVertex: "activity" },
            { uuid: "out", edgeType: "flow", fromVertex: "activity", toVertex: "output" },
          ],
        }),
      );
    }
  });

  let client: Client | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      backend.once("error", reject);
      backend.listen(0, "127.0.0.1", resolve);
    });
    const address = backend.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
      throw new Error("Backend must bind to IPv4 loopback");
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "dist", "index.js")],
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "",
        MODELM8_ENV: "production",
        TWO_C8_BASE_URL: `http://127.0.0.1:${address.port}/mt-backend`,
        TWO_C8_API_KEY: apiKey,
        TWO_C8_ALLOW_WRITES: "false",
        TWO_C8_ALLOW_DELETES: "false",
      },
      stderr: "pipe",
    });
    const connectedClient = new Client({ name: "modelm8-bridges-test", version: "1.0.0" });
    client = connectedClient;
    await connectedClient.connect(transport, { timeout: 5000 });
    expect(connectedClient.getServerVersion()?.name).toBe("modelM8");

    const validate = async (overviewSymbol: string | undefined, title = "Overview bridge") => {
      const result = await connectedClient.callTool(
        {
          name: "validate_process_map_bridges",
          arguments: {
            repositoryId,
            chain: [
              { kind: "businessObject", title: "Start", symbolId: start },
              { kind: "process", title: "Previous", detailModelId: previous },
              { kind: "businessObject", title, symbolId: overviewSymbol },
              { kind: "process", title: "Next", detailModelId: next },
              { kind: "businessObject", title: "End", symbolId: end },
            ],
          },
        },
        undefined,
        { timeout: 5000 },
      );
      expect(result.isError).not.toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].type).toBe("text");
      return JSON.parse(content[0].text);
    };

    const valid = await validate(shared);
    expect(valid.ok).toBe(true);
    expect(valid.errors).toEqual([]);
    expect(valid.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "process-scope",
          detailModelId: previous,
          detailOutputs: [{ title: "Detail output", symbolId: shared }],
        }),
        expect.objectContaining({
          kind: "process-scope",
          detailModelId: next,
          detailInputs: [{ title: "Detail input", symbolId: shared }],
        }),
        expect.objectContaining({
          kind: "handoff",
          ok: true,
          inPreviousOutputs: { hit: true, by: "symbolId" },
          inNextInputs: { hit: true, by: "symbolId" },
        }),
      ]),
    );

    // Same title cannot make either differing detail UUID into a handoff.
    detailTitlesEqual = true;
    for (const side of ["previous", "next"] as const) {
      previousSymbol = side === "previous" ? other : shared;
      nextSymbol = side === "next" ? other : shared;
      const result = await validate(shared, "Order");
      expect(result.ok).toBe(false);
      expect(result.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "process-scope",
            detailModelId: previous,
            detailOutputs: [{ title: "Order", symbolId: previousSymbol }],
          }),
          expect.objectContaining({
            kind: "process-scope",
            detailModelId: next,
            detailInputs: [{ title: "Order", symbolId: nextSymbol }],
          }),
          expect.objectContaining({
            kind: "handoff",
            ok: false,
            inPreviousOutputs: {
              hit: side !== "previous",
              by: side === "previous" ? null : "symbolId",
            },
            inNextInputs: { hit: side !== "next", by: side === "next" ? null : "symbolId" },
          }),
        ]),
      );
      expect(result.errors.join("\n")).toContain("HANDOFF:");
      expect(result.errors.join("\n")).toContain("same symbol UUID");
    }

    previousSymbol = shared;
    nextSymbol = shared;
    detailTitlesEqual = false;
    const missingOverview = await validate(undefined);
    expect(missingOverview.ok).toBe(false);
    expect(missingOverview.checks).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "handoff", ok: false })]),
    );
    expect(missingOverview.errors.join("\n")).toContain("HANDOFF:");
    expect(missingOverview.errors.join("\n")).toContain("Overview symbolId=missing");
    for (const side of ["previous", "next"] as const) {
      previousSymbol = side === "previous" ? undefined : shared;
      nextSymbol = side === "next" ? undefined : shared;
      const result = await validate(shared);
      expect(result.ok).toBe(false);
      expect(result.checks).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "handoff", ok: false })]),
      );
      expect(result.errors.join("\n")).toContain("HANDOFF:");
      expect(result.errors.join("\n")).toContain(
        side === "previous" ? "Detail output (missing UUID)" : "Detail input (missing UUID)",
      );
    }

    expect(requests).toHaveLength(24);
    for (const request of requests) {
      expect(request).toMatchObject({ method: "GET", key: apiKey });
      expect(
        [previous, next].flatMap((id) => [
          `/mt-backend/api/v1/repositories/${repositoryId}/models/${id}?projection=ALL`,
          `/mt-backend/api/v1/repositories/${repositoryId}/models/${id}/canvas`,
        ]),
      ).toContain(request.url);
    }
  } finally {
    try {
      await client?.close();
    } finally {
      backend.closeAllConnections();
      if (backend.listening) await new Promise<void>((resolve) => backend.close(() => resolve()));
    }
  }
}, 30000);
