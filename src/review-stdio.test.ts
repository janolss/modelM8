import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const repositoryId = "11111111-1111-4111-8111-111111111111";
const modelId = "22222222-2222-4222-8222-222222222222";
const apiKey = "synthetic-review-key";
const modelPath = `/mt-backend/api/v1/repositories/${repositoryId}/models/${modelId}`;
const configPath = `/mt-backend/api/v1/repositories/${repositoryId}/configuration`;

const activity = {
  uuid: "activity-vertex",
  objectType: "activity",
  x: 200,
  y: 120,
  width: 75,
  height: 50,
  labels: { lang: { title: "Registrera order" } },
};
// The process the model details, once in the top-left corner.
const chevron = {
  uuid: "chevron",
  objectType: "process",
  x: 20,
  y: 20,
  width: 75,
  height: 50,
  labels: { lang: { title: "Order" } },
};

it("reviews a synthetic model over MCP stdio and reports backend failures", async () => {
  const requests: Array<{ method?: string; url?: string; key?: string | string[] }> = [];
  let canvasMode: "incomplete" | "accountable" | "complete" | "failure" = "incomplete";
  const backend = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers["x-api-key"] });
    res.setHeader("Content-Type", "application/json");
    if (req.method !== "GET" || req.headers["x-api-key"] !== apiKey) {
      res.writeHead(403).end(JSON.stringify({ error: "Unexpected request" }));
    } else if (req.url === `${modelPath}?projection=ALL`) {
      res.end(
        JSON.stringify({
          uuid: modelId,
          modelType: "process",
          titles: { lang: { title: "Order" } },
        }),
      );
    } else if (req.url === configPath) {
      res.end("{}");
    } else if (
      req.url ===
      `/mt-backend/api/v1/repositories/${repositoryId}/languages?startAt=0&maxResults=200`
    ) {
      // Like 2c8, which always gives the total.
      res.end(JSON.stringify({ data: [{ uuid: "lang", defaultLanguage: true }], total: 1 }));
    } else if (req.url === `${modelPath}/canvas`) {
      if (canvasMode === "failure") {
        res.writeHead(503).end(JSON.stringify({ error: "synthetic canvas unavailable", apiKey }));
      } else {
        const complete = canvasMode === "complete" || canvasMode === "accountable";
        res.end(
          JSON.stringify({
            vertices: complete
              ? [
                  chevron,
                  {
                    uuid: "input",
                    objectType: "businessObject",
                    x: 80,
                    y: 135,
                    width: 75,
                    height: 18,
                    labels: { lang: { title: "Behov" } },
                  },
                  activity,
                  {
                    uuid: "output",
                    objectType: "businessObject",
                    x: 320,
                    y: 135,
                    width: 75,
                    height: 18,
                    labels: { lang: { title: "Order" } },
                  },
                  {
                    uuid: "role",
                    objectType: "role",
                    x: 200,
                    y: 220,
                    width: 75,
                    height: 40,
                    labels: { lang: { title: "Handläggare" } },
                  },
                ]
              : [chevron, activity],
            edges: complete
              ? [
                  { uuid: "in", edgeType: "flow", fromVertex: "input", toVertex: activity.uuid },
                  { uuid: "out", edgeType: "flow", fromVertex: activity.uuid, toVertex: "output" },
                  {
                    uuid: "raci",
                    edgeType: canvasMode === "accountable" ? "raciaccountable" : "raciresponsible",
                    fromVertex: "role",
                    toVertex: activity.uuid,
                  },
                ]
              : [],
          }),
        );
      }
    } else {
      res.writeHead(404).end(JSON.stringify({ error: "Unexpected path" }));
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
      args: ["--import", "tsx", path.join(root, "src", "index.ts")],
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "",
        MODELM8_ENV: "production",
        TSX_DISABLE_CACHE: "1",
        TWO_C8_BASE_URL: `http://127.0.0.1:${address.port}/mt-backend`,
        TWO_C8_API_KEY: apiKey,
        TWO_C8_ALLOW_WRITES: "false",
        TWO_C8_ALLOW_DELETES: "false",
      },
      stderr: "pipe",
    });
    const connectedClient = new Client({ name: "modelm8-review-test", version: "1.0.0" });
    client = connectedClient;
    await connectedClient.connect(transport, { timeout: 5000 });
    expect(connectedClient.getServerVersion()?.name).toBe("modelM8");

    const review = () =>
      connectedClient.callTool(
        { name: "review_process_model", arguments: { repositoryId, modelId } },
        undefined,
        { timeout: 5000 },
      );
    const incomplete = await review();
    expect(incomplete.isError).not.toBe(true);
    const incompleteText = incomplete.content as Array<{ type: string; text: string }>;
    const result = JSON.parse(incompleteText[0].text);
    expect(result).toMatchObject({
      modelId,
      modelTitle: "Order",
      modelKind: "process",
      ok: false,
      summary: { errorCount: 2, warningCount: 0, ok: false },
      findings: expect.arrayContaining([
        expect.objectContaining({
          id: "activity-missing-input-bo",
          severity: "error",
          vertexIds: [activity.uuid],
          titles: ["Registrera order"],
        }),
        expect.objectContaining({
          id: "activity-missing-output-bo",
          severity: "error",
          vertexIds: [activity.uuid],
        }),
        expect.objectContaining({
          id: "activity-missing-performer",
          severity: "info",
          vertexIds: [activity.uuid],
        }),
      ]),
    });

    canvasMode = "accountable";
    const accountable = await review();
    expect(accountable.isError).not.toBe(true);
    const accountableText = accountable.content as Array<{ type: string; text: string }>;
    const accountableResult = JSON.parse(accountableText[0].text);
    expect(accountableResult.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "activity-missing-performer", vertexIds: [activity.uuid] }),
        expect.objectContaining({ id: "orphan-performer-vertex", vertexIds: ["role"] }),
      ]),
    );

    canvasMode = "complete";
    const complete = await review();
    expect(complete.isError).not.toBe(true);
    const completeText = complete.content as Array<{ type: string; text: string }>;
    const repaired = JSON.parse(completeText[0].text);
    expect(repaired).toMatchObject({ modelId, ok: true, summary: { errorCount: 0, ok: true } });
    const repairedIds = repaired.findings.map((finding: { id: string }) => finding.id);
    for (const id of [
      "activity-missing-input-bo",
      "activity-missing-output-bo",
      "activity-missing-performer",
    ]) {
      expect(repairedIds).not.toContain(id);
    }

    canvasMode = "failure";
    const failed = await review();
    expect(failed).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "2c8 API GET /api/v1/repositories/{repositoryId}/models/{modelId}/canvas failed with 503 (response body omitted)",
        },
      ],
    });
    expect(JSON.stringify(failed)).not.toContain(apiKey);
    expect(JSON.stringify(failed)).not.toContain("synthetic canvas unavailable");
    canvasMode = "incomplete";
    expect((await review()).isError).not.toBe(true);

    expect(requests.length).toBeGreaterThanOrEqual(10);
    for (const request of requests) {
      expect(request).toMatchObject({ method: "GET", key: apiKey });
      expect([
        `${modelPath}?projection=ALL`,
        `${modelPath}/canvas`,
        configPath,
        `/mt-backend/api/v1/repositories/${repositoryId}/languages?startAt=0&maxResults=200`,
        // The other process models, to see whether an activity is named as one of them. The mock
        // has no such list: the review stands without it.
        `/mt-backend/api/v1/repositories/${repositoryId}/models?startAt=0&maxResults=100&projection=ALL`,
        // The repository's objects, to see whether one on the model is stored twice. Not in the
        // mock either.
        expect.stringContaining(`/api/v1/repositories/${repositoryId}/symbols?`),
      ]).toContainEqual(request.url);
    }
    // Four reviews plus the failing one, whose 503 is retried twice (TWO_C8_REQUEST_RETRIES).
    expect(requests.filter((request) => request.url === `${modelPath}/canvas`)).toHaveLength(7);
    expect(requests.filter((request) => request.url === configPath)).toHaveLength(4);
  } finally {
    try {
      await client?.close();
    } finally {
      backend.closeAllConnections();
      if (backend.listening) await new Promise<void>((resolve) => backend.close(() => resolve()));
    }
  }
}, 30000);
