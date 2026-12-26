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
```

For model creation or editing, set `TWO_C8_ALLOW_WRITES=true` and lock the confirmed
target with `lock_write_repository` before writing. New installations do not need
`TWO_C8_WRITE_MODE`: writes are direct. An old `direct` value is accepted for compatibility,
but `draft` or another value prevents startup. The same goes for every setting: a value modelM8
does not recognise, such as `TWO_C8_ALLOW_WRITES=ture` or `PORT=80a`, stops it with an error that
names the setting.

| Variable | Meaning |
|---|---|
| `TWO_C8_ALLOW_INSECURE_BASE_URL` | Leave unset. `TWO_C8_BASE_URL` must be `https://`; plain `http://` is accepted for localhost, or for another host only with `true` here, which sends the API key unencrypted |
| `TWO_C8_ALLOW_WRITES` | `true` to create/change models |
| `TWO_C8_WRITE_REQUIRE_LOCK` | Default `true` — call `lock_write_repository` before writes |
| `TWO_C8_ALLOW_DELETES` | Leave `false` unless you truly need the delete tools |
| `TWO_C8_ALLOW_REPOSITORY_DELETE` | Leave `false`; requires `TWO_C8_ALLOW_DELETES=true` too, a lock and exact name confirmation for `delete_repository` |
| `MODELM8_ENV` | `development` loads `.env`; the bundled launcher forces `production` and ignores it |
| `PORT` / `HOST` | HTTP listen address (default `127.0.0.1:3000`) |
| `MCP_HTTP_AUTH_TOKEN` | Optional. When set, `POST /mcp` requires `Authorization: Bearer <token>`. **Set this** if you bind `HOST` beyond loopback |
| `MCP_HTTP_ALLOWED_HOSTS` | Optional. Comma-separated `Host` names accepted on `/mcp`. **Set this** too if you bind `HOST` beyond loopback; otherwise any `Host` header is accepted (DNS rebinding) |
| `MCP_HTTP_MAX_BODY_BYTES` | Optional. Largest JSON body on `POST /mcp`, default 2000000 bytes (range 1000–50000000). `text`/`documentText` for the proposal tools must fit in it as JSON, so raise it for long documents; a larger body gets HTTP 413 |
| `TWO_C8_REQUEST_TIMEOUT_MS` | Optional. Limit for one 2c8 request, default 60000 ms. A write that times out has an unknown outcome: check before retrying |
| `TWO_C8_REQUEST_RETRIES` | Optional. Retries (0–5, default 2) with backoff after 429, 502, 503, 504 or a dropped connection, for requests that only read. Writes are never sent twice |
| `TWO_C8_MAX_CONCURRENT_REQUESTS` | Optional. Most requests (1–64, default 8) this process sends to 2c8 at the same time, shared by every tool call and HTTP client |
| `TWO_C8_DOCUMENT_READ_ROOTS` | Optional. Extra absolute dirs for `get_document_content` `file://` reads, in addition to the repository's document roots in 2c8 (whoever can edit those decides what can be read; see [Security](../SECURITY.md#deployment-notes)) |
| `KNOWLEDGE_DIR` | Optional. Path to a custom methodology knowledge directory. If set, it must exist and be a directory; otherwise modelM8 fails at startup. |
| `MODELM8_DEBUG_LOG` | Optional. File for 2c8 request/response debug logs. It can contain sensitive URLs and repository data; see [Security](../SECURITY.md#deployment-notes). |

Without `KNOWLEDGE_DIR`, modelM8 loads the `knowledge` directory bundled with the application,
not a `knowledge` directory in the current working directory. Set `KNOWLEDGE_DIR` explicitly
to use a different pack.

## Write and delete tools

These tables and workflow changes describe **Unreleased** builds. For read-only access disable both writes and deletes. The table shows registration, independent of the current lock.

<!-- counts:start -->
| TWO_C8_ALLOW_WRITES | TWO_C8_ALLOW_DELETES | TWO_C8_ALLOW_REPOSITORY_DELETE | Tools | Registered removals |
|---|---|---|---:|---|
| off | off | off | 82 | None |
| off | off | on | 82 | None |
| off | on | off | 94 | `delete_description_type`, `delete_document_root`, `delete_document_type`, `delete_matrix`, `delete_model`, `delete_model_context`, `delete_mt_document`, `delete_relation`, `delete_symbol` |
| off | on | on | 95 | `delete_description_type`, `delete_document_root`, `delete_document_type`, `delete_matrix`, `delete_model`, `delete_model_context`, `delete_mt_document`, `delete_relation`, `delete_repository`, `delete_symbol` |
| on | off | off | 136 | `delete_breakdown`, `delete_canvas_edge`, `delete_canvas_vertex`, `delete_layer` |
| on | off | on | 136 | `delete_breakdown`, `delete_canvas_edge`, `delete_canvas_vertex`, `delete_layer` |
| on | on | off | 145 | `delete_breakdown`, `delete_canvas_edge`, `delete_canvas_vertex`, `delete_description_type`, `delete_document_root`, `delete_document_type`, `delete_layer`, `delete_matrix`, `delete_model`, `delete_model_context`, `delete_mt_document`, `delete_relation`, `delete_symbol` |
| on | on | on | 146 | `delete_breakdown`, `delete_canvas_edge`, `delete_canvas_vertex`, `delete_description_type`, `delete_document_root`, `delete_document_type`, `delete_layer`, `delete_matrix`, `delete_model`, `delete_model_context`, `delete_mt_document`, `delete_relation`, `delete_repository`, `delete_symbol` |
<!-- counts:end -->

The four removals available with writes alone are corrective edits. Removing a vertex leaves the symbol in the repository. Deleting a repository requires both delete flags, a lock on the target and its exact name. The diagnostic resource lists these rules in `contents[0]._meta["modelm8/removalGates"]`. It does not disclose which flags are enabled.

With `TWO_C8_WRITE_DENY_REPOSITORY_NAMES` configured, locking needs the name fetched from 2c8. A `repositoryName` from the caller must match it and is checked against the deny list, but it never stands in for a name 2c8 could not give: then the lock fails with `name_unknown`. The compatibility override `TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME=true` allows locking without the name from 2c8, using the caller's name if any. A repository that 2c8 answers 404 for is never locked. Use `TWO_C8_WRITE_DENY_REPOSITORY_IDS` for known protected targets.

## Proposal lifetime

Both stdio and HTTP accept the `proposalId` returned by `propose_model_from_text` or `propose_model_from_document` in `apply_model_proposal`. The process retains the latest 20 proposals for up to 30 minutes from creation. Restarting clears them. Send exactly one of `proposalId` and the complete reviewed `proposal` object, plus `repositoryId` and `languageId`. For an unknown ID, propose again or supply the complete object.

HTTP mode serves **one operator per process**. All clients connected to a process share its
write lock, its proposal store and its cap on 2c8 requests: one client can lock, unlock or apply
another's proposal. There are no per-client sessions, so modelM8 does not scale horizontally:
behind a load balancer, `propose_model_from_text` and `apply_model_proposal` may reach different
processes and the second finds no proposal, and each process has its own lock. Run a separate
process (port or container) for each operator, keep proposal IDs private and use a bearer token.
The startup log says `stateScope=process`.

## Migrating to 2.0.0

The bundled production launcher no longer reads `.env` from the working directory. If you
previously used that file, configure `TWO_C8_BASE_URL`, `TWO_C8_API_KEY`, and any optional
settings in the environment passed to the launcher by your MCP client, process manager, or
container, then restart it. Use the platform's secret management for the API key. Run
`bin/modelm8 doctor` in that same environment to check the configuration without connecting to
the backend. Setting `MODELM8_ENV=development` does not change the bundled launcher's behavior:
it forces production mode. Standalone development commands still load `.env` by default;
explicit environment variables take precedence.

## Build and start

```bash
npm run build

# HTTP (recommended for most MCP clients)
npm run start:http

# or stdio (the client starts the process; override .env.example's http setting)
MCP_TRANSPORT=stdio npm start
```

For an MCP client launching the standalone server, set `MCP_TRANSPORT=stdio` in the
client's environment. Explicit environment variables take precedence over `.env`;
`--http` always selects HTTP. On PowerShell use `$env:MCP_TRANSPORT = 'stdio'` before
`npm start`.

Health check: `GET http://127.0.0.1:3000/health` → `{ "ok": true }` (no write-scope or policy fields).

## Diagnostics

After building, use `node dist/index.js --version` to print the version in the installed
application's `package.json`. Use `node dist/index.js doctor` to check the Node.js engine
requirement, dotenv configuration, required environment variables, application configuration
and methodology pack. The installed `modelm8` command and the bundled `bin/modelm8` launcher
support the same arguments.

Without options, `doctor` runs offline and does not start MCP, bind a port, contact the backend,
or validate the API key. Standalone development runs
(`npm start`, `npm run start:http`, or `npm run dev`) load
`.env` from the working directory; existing environment variables take precedence. The bundled
production launcher does not read a working-directory `.env` file. Supply its configuration
through environment variables, for example via the process manager or container. In both modes,
explicit environment variables are read the same way. An absent development `.env` is a warning,
not a failure; unreadable development configuration, missing required variables, invalid
application configuration, an unsupported Node.js version, or an unloadable knowledge pack cause
exit status 1. Otherwise it exits 0. Status lines go to stdout without configuration values. Do not
treat success as proof of backend connectivity or full resource integrity.

For an explicit, non-mutating connection check, run
`node dist/index.js doctor --check-connection` (or `bin/modelm8 doctor --check-connection`).
After the local checks pass, this sends one GET to
`<TWO_C8_BASE_URL>/api/v1/repositories?maxResults=1` with `x-api-key`, using the same read-only
repository listing as the `list_repositories` tool. The tool describes the result as repositories
available to the API key; the repository's [API gap analysis](dev/API-GAP-ANALYSIS.md) maps
this tool to the backend OpenAPI. No response body or repository data is read or printed.
The request times out after three seconds, redirects are not followed, and URLs containing
credentials, a query, or a fragment are rejected. Only HTTP(S) URLs are accepted. Use HTTPS
on untrusted networks; HTTP transmits the key in cleartext.

An HTTP 2xx is reported as a successful response with the key sent, **not proof** that the
backend enforced authentication: a proxy or different endpoint could also respond 2xx. HTTP
401/403 indicate rejected access, other HTTP statuses are reported as failures, and network
errors and timeout are reported without their underlying details. The check does not verify
repository permissions, write access, or other API operations. It skips the request when local
prerequisites fail, exits 1 on failure, and never starts MCP. Do not run it in unattended CI
against a real backend or against a real backend during development. CI runs the connection
test against a synthetic server bound to `127.0.0.1` with a synthetic API key and an isolated
child-process environment; it never uses the real backend or inherited credentials. Run the same
test locally with `npm test -- src/doctor-backend.test.ts`.

### MCP diagnostic capabilities

Both STDIO and HTTP advertise the read-only JSON resource
`modelm8://diagnostics/capabilities` through `resources/list`. Reading it does not call
2c8, test authentication, expose configuration values, or change state. For schema version 1
the response includes the following fields. Unreleased builds add a flag-to-tool map to the resource content metadata as described [above](#write-and-delete-tools). The version 1 JSON stays compatible with strict clients. A plus sign between flags means both are required.

```json
{
  "schemaVersion": 1,
  "server": { "name": "modelM8", "version": "<installed package version>" },
  "diagnostics": {
    "offlineDoctor": { "interface": "cli", "default": true },
    "backendCheck": { "interface": "cli", "optIn": true, "method": "GET" },
    "mcpBackendCheck": false
  },
  "backendRedirects": {
    "scope": ["2c8-api-client", "cli-backend-check"],
    "fetchMode": "manual",
    "response": "reject-3xx"
  }
}
```

The version comes from the same package metadata as MCP `serverInfo`; an unreleased build
can have the same version as an older release. Detect the resource and schema explicitly;
do not infer support from the version alone. The redirect policy describes this implementation's
authenticated 2c8 API client and CLI backend check, not document fetching, HTTP MCP transport,
proxies, or a backend's own actions. The CLI declaration does not mean that a remote MCP
client can execute the CLI or perform a backend diagnostic through MCP.

These are **server-reported claims**, not proof of server identity, deployment integrity,
configuration, backend authentication, or safe behavior of an arbitrary endpoint. HTTP
requests are stateless and can reach different instances; a separate STDIO process or restart
can also differ. Clients must establish trust and binding independently and fail closed on
missing, malformed, unknown or mismatched declarations. This resource does not enable
JAIne's blocked 2c8 doctor check. HTTP access follows the existing MCP authorization
configuration; an unprotected endpoint exposes this information to its callers.

## Local macOS ARM64, Linux x86_64 and Windows x64 packages

For development, a local package can be built on macOS ARM64, Linux x86_64 or Windows x64 using the exact native Node.js
version in `.nvmrc`, npm, and the project's installed development dependencies:

```bash
node scripts/package-macos-arm64.mjs /absolute/path/modelm8-runtime-macos-arm64.tar.gz
MODELM8_PACKAGE_ARCHIVE=/absolute/path/modelm8-runtime-macos-arm64.tar.gz \
  npm test -- src/package.test.ts
```

On Linux x86_64 (the CI job targets Ubuntu 24.04), use:

```bash
node scripts/package-linux-x64.mjs /absolute/path/modelm8-runtime-linux-x64.tar.gz
MODELM8_PACKAGE_ARCHIVE=/absolute/path/modelm8-runtime-linux-x64.tar.gz \
  npm test -- src/package.test.ts
```

On Windows x64 (Git Bash; the CI job targets `windows-2025`), use:

```bash
node scripts/package-windows-x64.mjs /absolute/path/modelm8-runtime-windows-x64.zip
MODELM8_PACKAGE_ARCHIVE=/absolute/path/modelm8-runtime-windows-x64.zip \
  npm test -- src/package.test.ts
```

  In PowerShell, set the environment variable separately:

  ```powershell
  node scripts/package-windows-x64.mjs C:\path\modelm8-runtime-windows-x64.zip
  $env:MODELM8_PACKAGE_ARCHIVE = 'C:\path\modelm8-runtime-windows-x64.zip'
  npm test -- src/package.test.ts
  ```

The Windows package is a deterministic `.zip` with the official Node.js `node.exe` (its Authenticode
signature is checked against the OpenJS Foundation while packaging), `bin\modelm8.cmd`, and a `launch`
entry in `manifest.json` that tells JAIne how to start it. It needs `System32\tar.exe` (bsdtar, part of
Windows 10 and later) to unpack the Node.js runtime.

The Linux package uses the official glibc-based Node.js runtime and native production
dependencies. It is not a musl/Alpine package; support for other distributions, older glibc
versions, and Linux ARM64 has not been established. Build and test on the target architecture;
cross-compilation is not supported.

The builder downloads the exact platform-specific Node.js archive from `nodejs.org` and verifies its
SHA-256 against `scripts/node-runtime-lock.json` before extraction. It uses that runtime and its npm
to install locked production dependencies into an isolated directory without running install
scripts, then compiles the application. It needs access to Node.js and the npm registry; it does not
use the user's npm configuration. For an offline runtime download, `MODELM8_NODE_ARCHIVE` may point
to an existing Node.js archive, which is checked against the same locked checksum.

The original macOS checksum for Node.js 26.8.1 was checked against Node.js's signed release
manifest using the release key fingerprint recorded in the lock file and the
[Node.js release keys](https://github.com/nodejs/release-keys). When updating the lock, verify the
new signed manifest and release key before recording the new checksum; the builder verifies the
pinned checksum, not the PGP signature on each run. The Linux checksum matches that upstream
manifest but its signature has not been independently reverified for this change.

The builder refuses to overwrite an existing archive or checksum. The archive contains
`modelm8/bin/modelm8`, the runtime, application resources, licenses, and a manifest. Local builds
identify themselves as `local`. A SHA-256 checksum is written alongside the archive. CI builds the
package twice and checks for identical bytes on the same runner and toolchain; this does not
guarantee identical bytes across different operating-system or compression-tool versions.

The manifest's `compatibility.jaine` is an exact version constraint, not a version range.
`compatibility.jaineRevision` identifies the JAIne source commit tested with the package.
Additional tested versions can be declared in `compatibility.additionalJaine` as an array
of objects with the same `jaine` and `jaineRevision` fields. Each version and revision must be
unique. Only JAIne versions that are meant to use this modelM8 release are declared: each JAIne
release locks its own modelM8 version, and every declared version adds a test run to CI and the
release workflow.
`scripts/jaine-compatibility.json` lists the declared versions and their revisions; the
declaration does not establish compatibility with other revisions carrying the same development
version or with other JAIne versions.
CI checks every pinned public JAIne commit against the macOS and Linux packages using its packaged
modelM8 STDIO integration test with a synthetic backend. On Windows it tests only the last
declared revision. It also tests the built agent beside the package, only on macOS ARM64:
passing a Linux or Windows STDIO test does not establish bundled-distribution compatibility.
Each commit must be
reachable from a public branch or tag. To update the declaration, change
`scripts/jaine-compatibility.json` and verify each corresponding JAIne
integration; do not broaden the constraint based on untested versions. Existing modelM8 releases
do not acquire this metadata. JAIne checks the declared version before starting the bundled
modelM8. A local package
includes the declaration but has not necessarily passed the cross-project test.

On macOS ARM64 the test runs the revision's own verification on the built agent and the
package: `agent-rs/scripts/verify_modelm8_pair.py` when the revision has it, and otherwise
`agent-rs/scripts/verify_distribution.py`. The pair check covers the version gate, one chat
turn against a synthetic backend and `jaine-agent doctor --modelm8`. It does not cover a whole
JAIne distribution: its lock file, Copilot CLI, web mode or start file. JAIne verifies those
after it has locked the published package.

To run the cross-project test locally for each entry, use Rust 1.100.0 and a clean checkout of
the corresponding pinned JAIne revision:

```bash
node scripts/test-jaine-compatibility.mjs /absolute/path/modelm8-runtime-macos-arm64.tar.gz \
  /absolute/path/to/jaine
```

Pushing a version tag matching the package version (for example, `v3.0.0`) starts the release
workflow. It builds and tests macOS ARM64, Linux x86_64 and Windows x64 packages on their native runners,
including the JAIne checks above, before attaching the three archives and their checksums to a GitHub
Release. Existing releases are not retroactively updated. If the release already exists, its notes
are preserved and only missing assets are uploaded. Existing assets must be fully uploaded and
match the locally verified SHA-256 digests; duplicate or mismatched assets stop publication
rather than being overwritten. The release manifest records the tag as its build
identifier. Release archives are not cryptographically signed; verify their published SHA-256
checksum before use.

After extraction, set `TWO_C8_BASE_URL` and `TWO_C8_API_KEY` in the environment and run
`modelm8/bin/modelm8` (Windows: `modelm8\bin\modelm8.cmd`) for STDIO, or pass `--http` for HTTP. Ensure `MCP_TRANSPORT` is unset or `stdio` for STDIO. The package does not require a
separately installed Node.js runtime. Locally built archives are not signed or published. Production
releases still require tested platform compatibility and the release process described in the
distribution plan.

## Next steps

1. [Connect your MCP client](connect.md)
2. [Concepts](concepts.md) — repo, languages, reuse-first
3. Pick a workflow: [consume](workflows/consume.md) · [text](workflows/text-to-model.md) · [document](workflows/document-to-model.md) · [speech](workflows/speech-to-model.md) · [full IMS](workflows/ims-from-plan.md)

### Docker (optional)

`POST /mcp` has **no auth unless** `MCP_HTTP_AUTH_TOKEN` is set. Default `HOST` is loopback. Set `HOST=0.0.0.0` only when you need port publishing, and always set a token (and/or a reverse proxy) on untrusted networks, plus `MCP_HTTP_ALLOWED_HOSTS` with the names clients use (otherwise any `Host` header is accepted and DNS rebinding can reach `/mcp`). The server logs a security warning for a missing token or Host list beyond loopback.

```bash
docker build -t modelm8 .   # base: node:26-alpine
docker run --rm -p 3000:3000 \
  -e HOST=0.0.0.0 \
  -e MCP_HTTP_AUTH_TOKEN=change-me \
  -e MCP_HTTP_ALLOWED_HOSTS=localhost,127.0.0.1 \
  -e TWO_C8_BASE_URL=https://host/mt-backend \
  -e TWO_C8_API_KEY=... \
  -e TWO_C8_ALLOW_WRITES=true \
  modelm8
```
