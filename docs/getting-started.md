# Getting started with modelM8

modelM8 is an **MCP server**. It gives AI agents tools to read and create process models in **2c8 Modeling Tool**.

- **modelM8** = the tool (MCP)
- **2c8** = where models are stored and methodology applies

## Requirements

- Node.js 26+
- Access to a 2c8 MT backend (`…/mt-backend`)
- API key (`x-api-key`)

## Install

```bash
git clone <this-repo-url>
cd modelM8   # or your local directory name
npm install
cp .env.example .env
```

Edit `.env` — at minimum:

```env
TWO_C8_BASE_URL=https://your-server.example/mt-backend
TWO_C8_API_KEY=...
TWO_C8_ALLOW_WRITES=true
TWO_C8_WRITE_MODE=direct
```

| Variable | Meaning |
|---|---|
| `TWO_C8_ALLOW_WRITES` | `true` to create/change models |
| `TWO_C8_WRITE_MODE` | `draft` (safer; still needs write-scope lock) or `direct` (sandbox/dev) |
| `TWO_C8_WRITE_REQUIRE_LOCK` | Default `true` — call `lock_write_repository` before writes |
| `TWO_C8_ALLOW_DELETES` | Leave `false` unless you truly need `delete_model` |
| `PORT` / `HOST` | HTTP listen address (default `127.0.0.1:3000`) |
| `MCP_HTTP_AUTH_TOKEN` | Optional. When set, `POST /mcp` requires `Authorization: Bearer <token>`. **Set this** if you bind `HOST` beyond loopback |
| `TWO_C8_DOCUMENT_READ_ROOTS` | Optional. Extra absolute dirs for `get_document_content` `file://` reads (in addition to repo document roots) |
| `KNOWLEDGE_DIR` | Optional. Path to a custom methodology knowledge directory. If set, it must exist and be a directory; otherwise modelM8 fails at startup. |

Without `KNOWLEDGE_DIR`, modelM8 loads the `knowledge` directory bundled with the application,
not a `knowledge` directory in the current working directory. Set `KNOWLEDGE_DIR` explicitly
to use a different pack.

## Build and start

```bash
npm run build

# HTTP (recommended for most MCP clients)
npm run start:http

# or stdio (the client starts the process)
npm start
```

Health check: `GET http://127.0.0.1:3000/health` → `{ "ok": true }` (no write-scope or policy fields).

## Local macOS ARM64 package

For development, a local package can be built on macOS ARM64 using a native Node.js 26
installation, npm, the project's installed development dependencies, and a Node installation
with its `LICENSE` file next to the `bin` directory:

```bash
node scripts/package-macos-arm64.mjs /absolute/path/modelm8-runtime-macos-arm64.tar.gz
MODELM8_PACKAGE_ARCHIVE=/absolute/path/modelm8-runtime-macos-arm64.tar.gz \
  npm test -- src/package.test.ts
```

The builder copies the current Node executable and license, installs locked production
dependencies into an isolated directory without running install scripts, and compiles the
application. It may need access to the npm registry; it does not use the user's npm configuration.
It refuses to overwrite an existing archive or checksum. The archive contains `modelm8/bin/modelm8`,
the runtime, application resources, licenses, and a local-build manifest. A SHA-256 checksum is
written alongside the archive.

After extraction, set `TWO_C8_BASE_URL` and `TWO_C8_API_KEY` in the environment and run
`modelm8/bin/modelm8` for STDIO, or pass `--http` for HTTP. The package does not require a
separately installed Node.js runtime. This is a local development package: the copied Node runtime
is not independently authenticated by the builder, and the archive is not signed or published.
Production releases require a separately verified runtime, tested platform compatibility, and the
release process described in the distribution plan.

## Next steps

1. [Connect your MCP client](connect.md)
2. [Concepts](concepts.md) — repo, languages, reuse-first
3. Pick a workflow: [consume](workflows/consume.md) · [text](workflows/text-to-model.md) · [document](workflows/document-to-model.md) · [speech](workflows/speech-to-model.md) · [full IMS](workflows/ims-from-plan.md)

### Docker (optional)

`POST /mcp` has **no auth unless** `MCP_HTTP_AUTH_TOKEN` is set. Default `HOST` is loopback. Set `HOST=0.0.0.0` only when you need port publishing, and always set a token (and/or a reverse proxy) on untrusted networks. The server logs a security warning if you bind beyond loopback without a token.

```bash
docker build -t modelm8 .   # base: node:26-alpine
docker run --rm -p 3000:3000 \
  -e HOST=0.0.0.0 \
  -e MCP_HTTP_AUTH_TOKEN=change-me \
  -e TWO_C8_BASE_URL=https://host/mt-backend \
  -e TWO_C8_API_KEY=... \
  -e TWO_C8_ALLOW_WRITES=true \
  -e TWO_C8_WRITE_MODE=direct \
  modelm8
```
