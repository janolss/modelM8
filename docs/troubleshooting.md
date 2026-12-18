# Troubleshooting

## Connection

| Symptom | Action |
|---|---|
| No tools / auth errors | Restart modelM8; reconnect the MCP client |
| HTTP `401 Unauthorized` on `/mcp` | `MCP_HTTP_AUTH_TOKEN` is set — send `Authorization: Bearer <token>` from the client |
| `list_repositories` fails | Check `TWO_C8_BASE_URL`, API key, network |
| A tool answers `Input validation error … Unrecognized key` | Every tool refuses arguments it does not know. Remove the named key, or check the spelling against the tool's input schema |
| modelM8 stops at startup with `Invalid <SETTING>` | The value is not one modelM8 accepts. Booleans take `true`/`false` (or `1`/`0`, `yes`/`no`, `on`/`off`), `PORT` a whole number 1–65535, `TWO_C8_WRITE_UNLOCK_MODE` `confirm_phrase`, `restart` or `open`, `MCP_TRANSPORT` `stdio` or `http`. `modelm8 doctor` names the setting without its value |
| `Invalid TWO_C8_BASE_URL: http is only allowed for localhost` | Use the `https://` address of 2c8. Only if the network itself is trusted, set `TWO_C8_ALLOW_INSECURE_BASE_URL=true` |
| A read fails with `returned an empty response` or `a response that is not JSON` | Something between modelM8 and 2c8 (a proxy, a login page, a wrong `TWO_C8_BASE_URL` path) answered instead of the 2c8 API. Check the URL in a browser with the API key |
| Write tools missing | `TWO_C8_ALLOW_WRITES=true` and restart |
| Security warning about non-loopback HOST | Set `MCP_HTTP_AUTH_TOKEN` and `MCP_HTTP_ALLOWED_HOSTS`, or bind `HOST=127.0.0.1` |
| HTTP `403 Invalid Host` on `/mcp` | The client's `Host` name is not in `MCP_HTTP_ALLOWED_HOSTS` (or, without the list, not a localhost name on a loopback `HOST`). Add the name the client uses |
| HTTP `413` on `/mcp` | The request body is larger than `MCP_HTTP_MAX_BODY_BYTES` (default 2 MB). Raise it or send less text |
| A tool call hangs or ends with `timed out after … ms` | 2c8 did not answer within `TWO_C8_REQUEST_TIMEOUT_MS` (default 60 s). Reads can be repeated. A timed-out **write** has an unknown outcome: check the model or symbol before retrying |
| A read fails with 429, 502, 503 or 504 | modelM8 already retried it (`TWO_C8_REQUEST_RETRIES`, default 2, honouring `Retry-After`). Wait and call again; a write that fails this way was sent once and is not retried |
| Write blocked: write scope is unlocked | Call `lock_write_repository` (or `create_repository` when unlocked) then retry |
| Document names or links fail with `Write blocked` in an older build | Update modelM8; resolving documents is read-only and no longer requires a write-scope lock |
| Write blocked: the 2c8 Lite draft repository is not a write target | modelM8 3.0.0 never writes drafts; lock the target repository and write there |
| Server stops with `TWO_C8_WRITE_MODE=draft was removed` | Remove `TWO_C8_WRITE_MODE` from the environment |
| Cannot create_repository while write scope is locked | Operator unlock only. Default `confirm_phrase` with no configured phrase requires a process restart. |
| Lock rejected with `name_unknown` | Name deny list active and 2c8 did not give the repository name (lookup failed). A `repositoryName` from the caller does not replace it. Retry when 2c8 answers. See [lock settings](getting-started.md#write-and-delete-tools). |
| Lock rejected: repository does not exist | 2c8 answered 404 for the `repositoryId`. Check the ID with `list_repositories`; nothing was locked. |
| Write blocked: repositoryId … outside write scope | Wrong repo — use `get_write_scope`; do not invent other UUIDs |

## Empty HTTP 200

Many PATCH responses return an empty body. modelM8 treats that as `{ ok: true }`. That is **not** an error.

## Documents

| Error | Action |
|---|---|
| `Document type must be provided` | Field `type`: `"URL"` or `"file"` (not the same as `documentTypes`) |
| 400 on link | Use `{ id, source: "mt.documents" }` — not bare UUID strings |
| No document types in a new repo | `create_document_type` after `list_document_types` |
| `Key cannot be null or empty` (document-roots) | `create_document_root` requires `key` + `value` (+ titles) |
| Absolute URL repeated on many docs | Create a document root; still store **full** absolute URLs; match to root in 2c8 UI after create |
| Relative / `file://folder/…` link | Recreate with full `file:///…` (use `documentRootKey` + `relativePath` so MCP joins root.value) |
| Rejected: relative content | `languages.*.content` must be absolute `https://` / `file:///…` — API `prefix` does not make relative paths valid |
| Doc visible in 2c8 but click does nothing | Bare relative path. Run `verify_document_links`; recreate absolute URLs; then UI-match to document root |
| Duplicate / orphan MT document | `unlink_document` then `delete_mt_document` (`TWO_C8_ALLOW_DELETES=true`). Confirm with `search_documents` / `verify_document_links` |
| Empty `DOC_BASE_URL` in IMS plan | Do **not** skip roots — use `SOURCE_DIR` (or inventoried library) as root `value` |
| `verify_document_links` `relative-without-absolute-url` | Stored path is not absolute; recreate with full URL (`documentRootKey` + `relativePath` joins root.value) |
| Empty URL in secondary language (SV) while EN works | `content` is per language. Use `link_document` with `updateDocumentId` and `updateDocumentBody` setting `languages.<svId>.title` and `content` to the correct title and absolute URL. Re-run `verify_document_links` **without** `languageId` |
| `verify_document_links` allPass but GUI empty on SV | You verified only EN. Omit `languageId` (checks all languages) |
| `get_document_content` refuses `file://` / “outside allowed document roots” | Path must sit under a repo document root (`file:///…`) or `TWO_C8_DOCUMENT_READ_ROOTS`. Create/match roots first |
| `get_document_content` refuses private/loopback HTTP host | Expected SSRF guard — use a public URL or host the file under an allowed `file:///` root |
| `relativePath must not contain '.' or '..'` | Do not use `../` in `link_document` relative paths |

## Translations / globes in the 2c8 UI

- `translated: true` = confirmed (globe off)  
- `translated: false` = not translated (globe on)  
- Symbol titles: `update_titles` / `confirm_translations`  
- **Edge labels** (Yes/No): included in `confirm_translations` (not in symbol-only PATCH)

## Breakdowns

- Links are stored on the **detail** (`broken-down-from`)  
- `get_breakdowns(overview)` often empty/404 → `get_navigation_tree`

## Modelling

| Error | Action |
|---|---|
| gateway / join | `resolve_branching_object_type` → `or`; never Join |
| `businessObjectCount = 0` / apply hard-fail | Alternate BO ↔ activity; inspect recovery information before re-applying. Apply **throws** when no BOs were placed (not soft `ok: false`). |
| Apply fail on **existing** `modelId` | No auto-rollback — error includes partial placed titles. Inspect canvas; delete orphans; fix chain; re-apply. New models get best-effort cleanup. On `Failed to roll back`, inspect `structuredContent.createdModelId`, its canvas and remaining symbols before retrying. Use `find_models` if the outcome is unknown. An existing modelId appends. |
| `move_canvas_vertices` fallback incomplete | Combined PATCH failed; delete→recreate did not restore all edges. Error lists `missing` edge metadata — recreate with `create_canvas_edge`, then `review_process_model`. |
| `retarget_vertex_symbol` incomplete | Vertex already swapped; some edges missing. Use `missing` in the error + `create_canvas_edge`. |
| `verify_handoffs` no exact title | Pass `symbolId` or an **exact** BO title — first search hit is never used. |
| `verify_handoffs` autoDiscover truncated | Max 20 `modelIds` — use `contract[]` for larger sets. |
| Huge MCP tool response / truncated JSON | Narrow query / lower `maxResults` (cap 500); `jsonResult` truncates ~400k chars. |
| `find_symbol_usage` truncated | `maxModels` (300 by default and at most) caps the models read. With `foundBy: "listQuery"` only the models the symbol is in are read, so the cap rarely matters; with `foundBy: "modelScan"` (the server refused the list query) every model is read. Inspect `stoppedBy` for `budget`, `maxUsages` or `unreadModels` (listing ended early). Read `methodologyNotes`, `truncated` and `modelScanComplete`. With incomplete coverage report “no usage found in the scanned part” only. |
| 400 after moving symbols (`Control point end must lie within the to-vertex bounds`) | Use `move_canvas_vertices` only — it patches **vertices + attached edges together**. Do not `update_canvas_edges` before/after a separate move; that chicken-and-egg fails validation. |

## Developer docs

- [API-GAP-ANALYSIS.md](dev/API-GAP-ANALYSIS.md)  
