# Security Policy

## Supported versions

Security fixes go into the latest release of the current major version (5.x). Older major
versions do not receive fixes; upgrade to the latest release first. Include the affected version
when reporting an issue.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security problems.

Report privately via one of:

1. [GitHub Security Advisories](https://github.com/janolss/modelM8/security/advisories/new) (preferred)
2. Email the maintainer listed in `package.json` / GitHub profile

Include:

- Affected version / commit
- Impact (e.g. unauthenticated MCP HTTP exposure, API key leakage)
- Steps to reproduce (minimal, non-destructive)

You should receive an acknowledgement within a few days. We aim to ship a fix or mitigation for confirmed issues before any public disclosure.

## Deployment notes

- `TWO_C8_API_KEY` must never be committed; use `.env` (gitignored) or a secret store.
- HTTP transport (`/mcp`) has **no built-in auth unless** `MCP_HTTP_AUTH_TOKEN` is set (then `Authorization: Bearer …` is required on `POST /mcp`, compared in constant time). Default `HOST` is `127.0.0.1`, where only localhost `Host` headers are accepted. Only set `HOST=0.0.0.0` when you intentionally publish the port, and never on untrusted networks without `MCP_HTTP_AUTH_TOKEN` and/or a reverse proxy / auth layer. Beyond loopback, also set `MCP_HTTP_ALLOWED_HOSTS` to the names clients use: without it any `Host` header is accepted, and a web page can reach `/mcp` through DNS rebinding. The server logs a security warning for either gap.
- HTTP mode serves one operator per process: every client of a process shares its write lock and proposal store, and can unlock or apply what another client set up. There are no per-client sessions and no horizontal scaling. Run one process per operator and protect it with `MCP_HTTP_AUTH_TOKEN`.
- `GET /health` returns only `{ "ok": true }` (no write-scope or policy fields).
- Every 2c8 request times out after `TWO_C8_REQUEST_TIMEOUT_MS` (default 60 s). A write that times out reports that its outcome is unknown; check the backend state before retrying.
- 2c8 HTTP errors report the method, endpoint template and status, but omit response bodies and status text; response cleanup failures are reported without details. Connection and response-read errors omit underlying details. This limits diagnostics and does not sanitize successful backend data or errors from other components.
- `MODELM8_DEBUG_LOG`, if set, appends request URLs, request bodies, responses (including failed response bodies) and connection errors to a local file. Entries may contain sensitive repository data or URL credentials; protect the file and enable logging only when necessary. The API key header is not logged.
- `get_document_content` refuses HTTP targets in loopback, private, link-local, shared (CGNAT), multicast and other reserved networks, including IPv4-mapped and other IPv6 forms of them. The address is checked again when the connection opens, so a name that resolves elsewhere after the first check (DNS rebinding) is refused. Downloads are capped in size and time.
- **`file://` reads follow the repository (deliberate design).** `get_document_content` reads local files under the repository's document roots (`file:///…`), which are stored in 2c8, and under the optional `TWO_C8_DOCUMENT_READ_ROOTS`. Whoever can change document roots in 2c8, including an agent with writes on through `create_document_root`, therefore decides which directories on the modelM8 host can be read; a root of `file:///` opens the whole file system that the modelM8 process can read. Limit who may edit document roots, run modelM8 as a user without access to secrets such as `.env` or SSH keys, and keep writes off where this matters. Relative document paths reject `.` / `..` segments. `verify_document_links` with `checkFileExists` checks whether files exist only under the same directories; it lists other links as `outsideAllowedRoots` without touching them.
- Text that `get_document_content` reads from a document comes from whoever wrote the document. Each document's text is marked `contentTrust: "untrusted-source-text"`, and the result tells the agent not to follow instructions in it. HTML is reduced to its visible text, without scripts, styles or comments. The marking helps but cannot stop an agent from obeying planted instructions: keep writes off when reading documents from sources you do not trust.
- Keep `TWO_C8_ALLOW_WRITES` and `TWO_C8_ALLOW_DELETES` off unless required.
- When writes/deletes are on, mutating tools assert write scope. The default requires `lock_write_repository`; setting `TWO_C8_WRITE_REQUIRE_LOCK=false` permits unlocked mutations and weakens this protection. An active lock still restricts mutations to its repository. Draft API paths are refused, `create_repository` is refused while locked, and `delete_repository` always requires an explicit lock. The 2c8 client checks every mutating request a second time against a fixed table of the write operations modelM8 uses (`src/api/write-operations.ts`), which says where each one's target repository is; a write operation that is not in the table is refused.
