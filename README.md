# modelM8

[![CI](https://github.com/janolss/modelM8/actions/workflows/ci.yml/badge.svg)](https://github.com/janolss/modelM8/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/janolss/modelM8)](LICENSE)
[![Release](https://img.shields.io/github/v/release/janolss/modelM8)](https://github.com/janolss/modelM8/releases)

MCP server for AI agents that **read** and **create/edit** process models in [2c8 Modeling Tool](https://www.2c8.com).

- **modelM8** = the MCP tool  
- **2c8** = Modeling Tool (repositories, models, methodology)

Documentation: **[docs/README.md](docs/README.md)**

| Step | Link |
|---|---|
| Install | [docs/getting-started.md](docs/getting-started.md) |
| Connect a client | [docs/connect.md](docs/connect.md) |
| VS Code + Copilot | [docs/clients/vscode-copilot.md](docs/clients/vscode-copilot.md) |
| Workflows | [docs/workflows/](docs/workflows/) |
| IMS plan template | [templates/Create-2c8-IMS-Plan-Template.md](templates/Create-2c8-IMS-Plan-Template.md) |
| Example prompts | [examples/prompts/](examples/prompts/) |

## Quick start (developers)

```bash
npm install
cp .env.example .env   # TWO_C8_BASE_URL, TWO_C8_API_KEY, …
npm run build
npm run start:http     # http://127.0.0.1:3000/mcp
```

The standalone development commands load `.env` from the working directory. The bundled
production launcher does not. **Upgrading to 2.0.0:** move the settings previously supplied
by `.env` into the launch environment, including `TWO_C8_BASE_URL`, `TWO_C8_API_KEY`, and
any optional settings. See the [migration guide](docs/getting-started.md#migrating-to-200).

After building, `node dist/index.js --version` prints the installed package version, and
`node dist/index.js doctor` checks local prerequisites without starting MCP. The installed
`modelm8` command and bundled launcher accept the same arguments; see
[diagnostics](docs/getting-started.md#diagnostics). To explicitly request a read-only backend
check, use `modelm8 doctor --check-connection`; the default remains offline.

MCP clients can read `modelm8://diagnostics/capabilities` for the server's versioned,
read-only diagnostic and backend redirect-policy declarations. This does not run a backend
check. See [the capability contract](docs/getting-started.md#mcp-diagnostic-capabilities)
for its scope and trust limitations.

Authenticated 2c8 API requests, including writes, do not follow HTTP 3xx responses,
even on the same origin. A redirect is reported as an error without its URL or body.
Configure `TWO_C8_BASE_URL` to use the final backend endpoint rather than a redirecting URL.
For POST, PUT, PATCH and DELETE, a 3xx response leaves the write outcome unknown: the
origin server may already have applied the change. Verify the backend state before retrying.

| Variable | Default | Description |
|----------|---------|-------------|
| `TWO_C8_BASE_URL` | *(required)* | MT backend, `https://`. Plain `http://` only for localhost |
| `TWO_C8_ALLOW_INSECURE_BASE_URL` | `false` | `true` allows `http://` to another host; the API key then travels unencrypted |
| `TWO_C8_API_KEY` | *(required)* | `x-api-key` |
| `TWO_C8_ALLOW_WRITES` | `false` | Write tools including canvas, layer and breakdown removals (see [registration table](docs/getting-started.md#write-and-delete-tools)) |
| `TWO_C8_ALLOW_DELETES` | `false` | Delete tools (`delete_model`, `delete_symbol`, `delete_mt_document`, `delete_relation`, `delete_matrix`, `delete_model_context`, `delete_document_type`, `delete_document_root`, `delete_description_type`) |
| `TWO_C8_ALLOW_REPOSITORY_DELETE` | `false` | Also registers `delete_repository` (needs `TWO_C8_ALLOW_DELETES` too) |
| `TWO_C8_WRITE_REQUIRE_LOCK` | `true` | Require `lock_write_repository` (or auto-lock) before mutating repo calls |
| `TWO_C8_WRITE_AUTO_LOCK_ON_CREATE` | `true` | Auto-lock scope after `create_repository` when unlocked |
| `TWO_C8_WRITE_UNLOCK_MODE` | `confirm_phrase` | `confirm_phrase` \| `restart` \| `open` |
| `TWO_C8_WRITE_UNLOCK_PHRASE` | *(empty)* | Operator phrase for unlock when mode is `confirm_phrase` |
| `TWO_C8_WRITE_DENY_REPOSITORY_IDS` | *(empty)* | Comma-separated UUIDs that can never be written |
| `TWO_C8_WRITE_DENY_REPOSITORY_NAMES` | *(empty)* | Deny these names at creation and locking. Locking needs the name from 2c8; a name the caller supplies is checked but never stands in for it. Prefer ID denials for known targets. |
| `TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME` | `false` | With a name deny list, allow locking when 2c8 gives no name, using the caller's name if any. Otherwise fail with `name_unknown`. |
| `MODELM8_ENV` | `development` | `development` loads working-directory `.env`; the bundled launcher forces `production` and ignores it |
| `MCP_TRANSPORT` | `stdio` | `stdio` \| `http` (`.env.example` sets `http`) |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | HTTP |
| `MCP_HTTP_AUTH_TOKEN` | *(empty)* | When set, `POST /mcp` requires `Authorization: Bearer …` |
| `MCP_HTTP_ALLOWED_HOSTS` | *(empty)* | Comma-separated `Host` names accepted on `/mcp`. Set it whenever `HOST` is beyond loopback (DNS rebinding); empty on loopback accepts localhost names only |
| `MCP_HTTP_MAX_BODY_BYTES` | `2000000` | Largest JSON body on `POST /mcp` (1000–50000000) |
| `TWO_C8_REQUEST_TIMEOUT_MS` | `60000` | Limit for one 2c8 request including its response (1000–3600000); a timed-out write has an unknown outcome |
| `TWO_C8_REQUEST_RETRIES` | `2` | Retries (0–5) after 429, 502, 503, 504 or a dropped connection, for requests that only read. Writes are never retried |
| `TWO_C8_MAX_CONCURRENT_REQUESTS` | `8` | Most requests (1–64) sent to 2c8 at the same time by this process, shared by every tool call and HTTP client |
| `TWO_C8_DOCUMENT_READ_ROOTS` | *(empty)* | Extra dirs for `get_document_content` `file://` allowlist |
| `KNOWLEDGE_DIR` | *(bundled)* | Directory of a custom methodology knowledge pack; must exist, or startup fails |
| `MODELM8_DEBUG_LOG` | *(empty)* | Opt-in 2c8 request log file; can contain sensitive URLs and repository content |

```bash
MCP_TRANSPORT=stdio npm start  # stdio, overriding the example .env
npm run start:http     # Streamable HTTP
```

Health: `GET /health` → `{ "ok": true }`

### Docker

Base image: `node:26-alpine`. CI builds and pushes to GHCR on `v*` tags (e.g. `v5.1.0`).

`POST /mcp` has no auth unless `MCP_HTTP_AUTH_TOKEN` is set. The image defaults to `HOST=127.0.0.1`; for port publishing set `HOST=0.0.0.0` **and** a Bearer token (and/or a reverse proxy) — do not expose an open `/mcp` on untrusted networks. Also set `MCP_HTTP_ALLOWED_HOSTS` to the names clients connect with: beyond loopback, without it, any `Host` header is accepted (DNS rebinding). `/health` stays reachable on any host name for container health checks.

```bash
docker build -t modelm8 .
docker run --rm -p 3000:3000 \
  -e HOST=0.0.0.0 \
  -e MCP_HTTP_AUTH_TOKEN=change-me \
  -e MCP_HTTP_ALLOWED_HOSTS=localhost,127.0.0.1 \
  -e TWO_C8_BASE_URL=https://host/mt-backend \
  -e TWO_C8_API_KEY=... \
  -e TWO_C8_ALLOW_WRITES=false \
  modelm8
```

GHCR (after a tag push):

```bash
docker pull ghcr.io/<owner>/modelm8:<version>   # e.g. 5.1.0
```

## Features

- TypeScript MCP (`@modelcontextprotocol/sdk`), HTTP + stdio  
- Domain tools (consume, propose/apply, quality gates) + analysis  
- Resources `methodology://…`, prompts, server instructions  
- Set both `TWO_C8_ALLOW_WRITES` and `TWO_C8_ALLOW_DELETES` to false for read-only use. Writes alone also remove things: four corrective removals, `merge_duplicate_*`, which deletes the duplicates and recreates their canvas nodes on the kept symbol, and `apply_model_proposal`, which deletes the model it created when a later step fails.
- Runtime **write scope** (`lock_write_repository` / `get_write_scope` / `unlock_write_repository`) — by default, writes and deletes require a lock to one target repo per process; `create_repository` only when unlocked. Setting `TWO_C8_WRITE_REQUIRE_LOCK=false` permits unlocked mutations, except `delete_repository`, which always requires a lock.

The packaged MCP STDIO tests exercise one description update against a synthetic loopback
backend, including disabled writes, scope rejection, an explicitly locked target and a 3xx
with unknown outcome. They do not verify the real 2c8 API or writes through JAIne.

## Development

```bash
npm run dev:http
npm run typecheck
npm run lint            # Biome
npm run test            # build + Vitest
npm run ci              # typecheck + lint + test (ci job)
```

`npm run ci` runs the same checks as the `ci` job. [Platform packaging and JAIne checks](docs/getting-started.md#local-macos-arm64-linux-x86_64-and-windows-x64-packages) run in separate jobs.

API coverage: [docs/dev/API-GAP-ANALYSIS.md](docs/dev/API-GAP-ANALYSIS.md)  
Known issues with the 2c8 API: [docs/known-issues-2c8-api.md](docs/known-issues-2c8-api.md)  
MCP error notes: [docs/troubleshooting.md](docs/troubleshooting.md)
Changelog: [CHANGELOG.md](CHANGELOG.md)

Requires Node.js 26+. Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).

PRs / pushes to `main` run `.github/workflows/ci.yml`.

The `review-stdio` integration test starts a real MCP STDIO process against a
strict, read-only synthetic loopback backend. It exercises process review findings,
a corrected canvas, and a backend failure. It does not test a real 2c8 server,
JAIne, bundled distribution, document enrichment, overview scope, or writes; it
does not validate the synthetic responses against a live 2c8 API.

The `bridges-stdio` test runs the built MCP server against a read-only synthetic
loopback backend, checking bridge identity, conflicting UUIDs and missing UUIDs.
It verifies modelM8's handling of synthetic responses, not actual 2c8 API semantics.

## License

Licensed under the [Apache License 2.0](LICENSE).  
Code of Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

The name **modelM8** and related branding may not be used without permission (see Apache 2.0 §6 Trademarks).
