# Connect an MCP client to modelM8

modelM8 speaks **MCP**. Any agent or IDE that can call an MCP server works.

## Two transport modes

| Mode | When | Endpoint / start |
|---|---|---|
| **HTTP** | Client points at a URL | `http://127.0.0.1:3000/mcp` (or your host/port) |
| **stdio** | Client starts `node dist/index.js` | Development reads `.env` / environment variables; bundled production uses environment variables only |

Start HTTP mode:

```bash
npm run start:http
```

Standalone development runs load `.env` from the working directory in both HTTP and stdio modes. The example `.env` sets `MCP_TRANSPORT=http`; override it with `MCP_TRANSPORT=stdio` in the client's environment when launching a stdio server. As of 2.0.0, the bundled production launcher ignores `.env` and uses explicitly supplied environment variables; configure these in the MCP client's launch environment when migrating (see [migration guide](getting-started.md#migrating-to-200)). If `MCP_HTTP_AUTH_TOKEN` is configured, the MCP client must send `Authorization: Bearer <token>` on `POST /mcp`. Loopback without a token is fine for local use; beyond loopback, set the token and `MCP_HTTP_ALLOWED_HOSTS` with the host names the client uses (see [getting-started](getting-started.md)). A client that connects with another `Host` name gets `403 Invalid Host`.

## Checklist after connecting

Ask the agent (or run the tools) in this order:

1. `list_repositories` — at least one repo is visible  
2. `get_api_versions` — backend responds  
3. `list_languages` on the chosen repo — keep the language UUIDs  
4. If you will write: confirm write tools such as `create_repository` and `apply_model_proposal` are registered; `propose_model_from_text` is also available in read-only mode
5. With the default policy, lock the confirmed target using `lock_write_repository` before mutations, or create a repository while unlocked and use the default auto-lock

If steps 1–2 fail: check `TWO_C8_BASE_URL`, API key, Bearer token (if configured), and that the server is running (`GET /health` → `{ "ok": true }`).

## Creating a repository

Use `create_repository` with `name` and at least one entry in `languages`. Even with `defaultContent: false`, setup checks the languages and prepares Beskrivning/Description. With default content enabled inspect `defaultContent.applied`, `failed`, `skipped` and any `reason`.

If setup reports “was created but is not complete”, stop creating. In the MCP error read `structuredContent.repositoryId`, `languages` (null if unreadable), `stage`, `reason` and `defaultContent`. Read back languages and types for that ID, then call `get_write_scope` before continuing. Auto-lock may not have run. If creation returned no readable ID, locate the repository with `list_repositories` first.

## Naming in the client

Register the server as **modelM8** (or an equivalent display name). Models still live in **2c8** — do not mix up the names in instructions to the agent.

## Client-specific notes

- [VS Code + GitHub Copilot](clients/vscode-copilot.md)

Other clients: use the same HTTP URL or stdio command per the client’s MCP documentation.
