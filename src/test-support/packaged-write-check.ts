import http from "node:http";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect } from "vitest";

const repo = "11111111-1111-4111-8111-111111111111";
const otherRepo = "22222222-2222-4222-8222-222222222222";
const deniedRepo = "33333333-3333-4333-8333-333333333333";
const model = "44444444-4444-4444-8444-444444444444";
const descriptionType = "55555555-5555-4555-8555-555555555555";
const key = "synthetic-write-key";
const repoPath = `/mt-backend/api/v1/repositories/${repo}`;
const writePath = `${repoPath}/models/${model}/descriptions/${descriptionType}`;

export type PackagedLaunch = { command: string; args: string[]; env: Record<string, string> };

/** How to start a package: its launcher script, or on Windows node.exe with the manifest's `launch`. */
export function packagedLaunch(root: string, emptyPath: string): PackagedLaunch {
  if (process.platform === "win32") {
    return {
      command: path.join(root, "runtime", "node.exe"),
      args: [path.join(root, "app", "dist", "index.js")],
      env: {
        PATH: emptyPath,
        SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
        MODELM8_ENV: "production",
      },
    };
  }
  return { command: path.join(root, "bin", "modelm8"), args: [], env: { PATH: emptyPath } };
}

export async function checkPackagedWrites(launch: PackagedLaunch, cwd: string) {
  const requests: Array<{ method?: string; url?: string; body: string }> = [];
  let state: unknown;
  let redirect = false;
  const backend = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body });
      res.setHeader("Content-Type", "application/json");
      if (req.headers["x-api-key"] !== key) {
        res.writeHead(403).end("{}");
      } else if (req.method === "GET" && req.url === repoPath) {
        res.end(JSON.stringify({ name: "Synthetic repository" }));
      } else if (
        req.method === "GET" &&
        req.url === `/mt-backend/api/v1/repositories/${deniedRepo}`
      ) {
        res.end(JSON.stringify({ name: "Denied synthetic repository" }));
      } else if (req.method === "PATCH" && req.url === writePath) {
        try {
          state = JSON.parse(body);
        } catch {
          res.writeHead(400).end("{}");
          return;
        }
        if (redirect) {
          res.writeHead(307, { Location: "/unexpected-redirect-target" }).end("{}");
        } else {
          res.end(JSON.stringify({ ok: true }));
        }
      } else {
        res.writeHead(404).end("{}");
      }
    });
  });

  const clients: Client[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      backend.once("error", reject);
      backend.listen(0, "127.0.0.1", resolve);
    });
    const address = backend.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
      throw new Error("Backend must bind to IPv4 loopback");
    }
    const connect = async (allowWrites: boolean) => {
      const client = new Client({ name: "packaged-write-test", version: "1.0.0" });
      clients.push(client);
      await client.connect(
        new StdioClientTransport({
          command: launch.command,
          args: launch.args,
          cwd,
          env: {
            ...launch.env,
            TWO_C8_BASE_URL: `http://127.0.0.1:${address.port}/mt-backend`,
            TWO_C8_API_KEY: key,
            TWO_C8_ALLOW_WRITES: String(allowWrites),
            TWO_C8_ALLOW_DELETES: "false",
            TWO_C8_WRITE_MODE: "direct",
            TWO_C8_WRITE_DENY_REPOSITORY_IDS: deniedRepo,
          },
          stderr: "pipe",
        }),
        { timeout: 5000 },
      );
      return client;
    };
    const call = (client: Client, name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
    const args = (repositoryId: string, body: unknown) => ({
      repositoryId,
      modelId: model,
      descriptionTypeId: descriptionType,
      body,
    });
    const writes = () => requests.filter((request) => request.method !== "GET");

    const readOnly = await connect(false);
    expect((await readOnly.listTools()).tools.map((tool) => tool.name)).not.toContain(
      "update_model_description",
    );
    const rejected = await call(
      readOnly,
      "update_model_description",
      args(repo, { content: "blocked" }),
    );
    expect(rejected.isError).toBe(true);
    expect(requests).toEqual([]);
    await readOnly.close();

    const writable = await connect(true);
    expect((await writable.listTools()).tools.map((tool) => tool.name)).toContain(
      "update_model_description",
    );
    const unlocked = await call(
      writable,
      "update_model_description",
      args(repo, { content: "blocked" }),
    );
    expect(unlocked.isError).toBe(true);
    expect(JSON.stringify(unlocked)).toContain("write scope is unlocked");
    expect(writes()).toEqual([]);

    const denied = await call(writable, "lock_write_repository", { repositoryId: deniedRepo });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied)).toContain("denied");
    const deniedWrite = await call(
      writable,
      "update_model_description",
      args(deniedRepo, { content: "blocked" }),
    );
    expect(deniedWrite.isError).toBe(true);
    expect(JSON.stringify(deniedWrite)).toContain("deny list");
    expect(writes()).toEqual([]);
    const locked = await call(writable, "lock_write_repository", { repositoryId: repo });
    expect(locked.isError).not.toBe(true);
    const scope = await call(writable, "get_write_scope", {});
    expect(JSON.parse((scope.content as Array<{ text: string }>)[0].text)).toMatchObject({
      locked: true,
      repositoryId: repo,
      lockSource: "explicit",
      policy: { requireLockBeforeWrite: true },
    });
    const outOfScope = await call(
      writable,
      "update_model_description",
      args(otherRepo, { content: "blocked" }),
    );
    expect(outOfScope.isError).toBe(true);
    expect(JSON.stringify(outOfScope)).toContain("outside write scope");
    expect(writes()).toEqual([]);

    const payload = { content: "synthetic authorised description" };
    const success = await call(writable, "update_model_description", args(repo, payload));
    expect(success.isError).not.toBe(true);
    expect(JSON.parse((success.content as Array<{ text: string }>)[0].text)).toEqual({ ok: true });
    expect(state).toEqual(payload);
    expect(writes()).toEqual([{ method: "PATCH", url: writePath, body: JSON.stringify(payload) }]);

    redirect = true;
    const uncertainPayload = { content: "synthetic uncertain description" };
    const uncertain = await call(
      writable,
      "update_model_description",
      args(repo, uncertainPayload),
    );
    expect(uncertain.isError).toBe(true);
    expect(JSON.stringify(uncertain)).toContain("write outcome is unknown");
    expect(JSON.stringify(uncertain)).not.toContain(key);
    expect(state).toEqual(uncertainPayload);
    expect(writes()).toEqual([
      { method: "PATCH", url: writePath, body: JSON.stringify(payload) },
      { method: "PATCH", url: writePath, body: JSON.stringify(uncertainPayload) },
    ]);
    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "GET", url: `/mt-backend/api/v1/repositories/${deniedRepo}` },
      { method: "GET", url: repoPath },
      { method: "PATCH", url: writePath },
      { method: "PATCH", url: writePath },
    ]);
  } finally {
    try {
      for (const client of clients) await client.close();
    } finally {
      backend.closeAllConnections();
      if (backend.listening) await new Promise<void>((resolve) => backend.close(() => resolve()));
    }
  }
}
