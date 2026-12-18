# API gap analysis: 2c8 OpenAPI vs the MCP server

Comparison between the OpenAPI schema from
`https://your-server.example/mt-backend/api/v1/openapi.json`
(MT backend REST API) and the MCP tools exposed by **modelM8**.

Historical baseline: MCP inventory dated **2026-12-16** (5.0.0), OpenAPI comparison dated **2026-12-03** (3.0.0, OpenAPI 3.0.1, info.version 1.0.0).

3.0.0 closed the gaps listed in [API-ALIGNMENT-PLAN.md](API-ALIGNMENT-PLAN.md) and removed the 2c8 Lite draft flow. The operations modelM8 may call are checked by `src/openapi-coverage.test.ts` against [openapi-operations.txt](openapi-operations.txt).

## Summary

The saved specification has 214 operations across 128 paths. Run `npm run docs:counts` to refresh this table, [counts.json](counts.json) and the [registration table](../getting-started.md#write-and-delete-tools).

<!-- counts:start -->
| Metric | Historical baseline | Main (generated) |
|---|---:|---:|
| Registered MCP tools (all gates) | 135 | 140 |
| Read-only tools | 77 | 78 |
| MCP prompts | 5 | 5 |
| Resources (methodology + diagnostic) | 29 (28 + 1) | 30 (29 + 1) |
| Knowledge object types / model types / rules | 19 / 14 / 14 | 19 / 14 / 15 |
| Internal operations (unique method/path pairs) | — | 109 |
| Static matches in OpenAPI | 101 (GET 50, POST 24, PATCH 13, DELETE 13, PUT 1) | 108 (GET 53, POST 26, PATCH 14, DELETE 14, PUT 1) |
| Static call sites | — | 180 |
<!-- counts:end -->

Registered tools are measured through MCP. Internal operations count distinct normalized HTTP method and path pairs found in request objects with literal or locally resolved paths. Static matches are the subset present in the saved specification. Multiple call sites may use the same operation. The scan includes unregistered code and cannot establish runtime reachability or detect every dynamically constructed request. The documented exception below explains the difference.

The server is **methodology-driven**: domain tools for process consumption and
text/document-to-model, plus analysis and quality gates. Admin / plugin / publishing remain
intentionally out of scope.

See [registration by flag](../getting-started.md#write-and-delete-tools). Scope tools appear when writes or deletes are enabled. The write gate includes `apply_model_proposal`, which deletes the model it created when a later step fails, four corrective removals, and `merge_duplicate_objects` / `merge_duplicate_documents`, which delete duplicates and recreate their canvas nodes.

## Tool inventory (current source)

### Methodology (5)

`get_api_versions`, `get_methodology`, `list_allowed_types`, `resolve_branching_object_type`, `validate_against_methodology`

### Consume / describe (38)

| Group | Tools |
|-------|--------|
| Whole lists | `list_repository_items` |
| Repos / nav | `list_repositories`, `get_repository`, `list_languages`, `list_directories`, `get_directory` |
| Models / flow | `find_models`, `get_process_overview`, `get_process_flow`, `get_detail_process_scope`, `describe_model`, `describe_process`, `describe_process_map`, `review_process_model` |
| Symbols / roles | `search_symbols`, `resolve_symbols`, `find_symbol_usage`, `describe_role`, `describe_role_introduction`, `get_roles_and_responsibilities`, `get_object_documents` |
| Documents | `list_document_types`, `list_document_roots`, `list_document_sources`, `search_documents`, `resolve_documents`, `get_document_content`, `get_controlling_documents` |
| Descriptions | `list_description_types`, `get_model_descriptions`, `get_symbol_descriptions` |
| Properties (GET) | `get_symbol_properties`, `get_model_properties`, `get_vertex_properties` |
| Versions / layers (read) | `list_model_versions`, `get_model_version`, `list_symbol_versions`, `list_layers` |
| Breakdowns | `get_breakdowns` |

### Analysis (11)

`list_relations`, `get_relation`, `get_relation_script`, `execute_relation`, `get_lists`, `get_list`, `execute_list`, `get_matrices`, `get_matrix`, `execute_matrix`, `execute_query`

### Quality (6)

`list_untranslated_symbols`, `list_orphan_symbols`, `verify_handoffs`, `get_navigation_tree`, `verify_process_coverage`, `verify_document_links`

### Propose (4 always on, 1 gated by `ALLOW_WRITES`)

`propose_model_from_text`, `propose_model_from_document`, `propose_process_map_from_models`, `validate_process_map_bridges`, `apply_model_proposal`

### Configuration read (12)

| Group | Tools |
|-------|--------|
| Canvas | `list_canvas_vertices`, `get_canvas_vertex` |
| Repository | `list_timestamps`, `get_timestamp`, `list_configuration_templates`, `get_configuration_template` |
| Model contexts | `list_model_contexts`, `get_model_context` |
| Types / roots | `get_document_type`, `get_document_root`, `get_description_type` |
| Relations | `check_relation_script` |

`list_model_contexts` leaves out contexts of other repositories, which the backend also returns under the repository's path.

### Write scope — when `ALLOW_WRITES` or `ALLOW_DELETES` (3)

`get_write_scope`, `lock_write_repository`, `unlock_write_repository`

Scope reporting and unlocking are local. Locking attempts GET on the repository to check its name. With a name deny list, an unknown name fails closed unless explicitly overridden (see the registration guide above). They keep the runtime allowlist that the client checks before every mutating call (`src/domain/write-scope.ts`). `get_write_scope` also reports the loaded write configuration (`config.writeMode`, always `direct`, plus the write/delete/lock settings) and the process identity (`instance.instanceId`, `startedAt`, `modelm8Version`).

### Write — when `ALLOW_WRITES` (36)

| Group | Tools |
|-------|--------|
| Repo / model shell | `create_repository`, `create_process_model`, `create_process_map` |
| Canvas / steps | `add_process_step`, `create_symbol`, `reuse_symbol`, `create_canvas_edge`, `update_canvas_edges`, `delete_canvas_edge`, `delete_canvas_vertex`, `move_canvas_vertices`, `retarget_vertex_symbol`, `place_in_swimlane` |
| Activity satellites | `set_activity_performer`, `set_activity_used_by`, `set_activity_controls`, `set_step_io` |
| Documents / types | `link_document`, `link_documents_to_exclusive_model_symbol`, `unlink_document`, `create_document_root`, `create_document_type`, `create_description_type` |
| Breakdowns | `create_breakdown`, `link_breakdown`, `delete_breakdown` |
| Versions / layers | `create_model_version`, `update_model_version`, `create_layer`, `delete_layer`, `update_swimlane_settings` |
| Titles / descriptions | `update_titles`, `confirm_translations`, `update_model_description`, `update_symbol_description` |
| IMS | `run_ims_document_smoke` |

Writes go directly to the target repository, with a lock required by default. If `TWO_C8_WRITE_REQUIRE_LOCK=false`, unlocked mutations are permitted; an active lock still restricts the target. The write scope refuses every mutating call to the 2c8 Lite draft repository.

### Configuration write — when `ALLOW_WRITES` (10)

`update_repository` (name only), `update_document_type`, `update_document_root`, `update_description_type`, `create_relation`, `update_relation`, `create_matrix`, `update_matrix`, `create_model_context`, `update_model_context`

Matrices are stored again as plugin-data after the API call: see [Worked around](#worked-around-backend-limitation).

### Delete — when `ALLOW_DELETES` (9 + 1)

`delete_model`, `delete_symbol`, `delete_mt_document`, `delete_relation`, `delete_matrix`, `delete_model_context`, `delete_document_type`, `delete_document_root`, `delete_description_type`

`delete_repository` also needs `TWO_C8_ALLOW_REPOSITORY_DELETE=true`, a lock on that repository and its exact name.

### Prompts (5)

`consume_process`, `text_to_process_model`, `document_to_process_model`, `describe_role_onboarding`, `create_process_map_overview`

## Domain mapping (high level)

| MCP surface | Underlying MT API areas |
|-------------|-------------------------|
| `find_models` / `get_process_*` / `describe_*` | models + canvas (+ layers, labels) |
| `search_symbols` / `reuse_symbol` / canvas edits | symbols + canvas/vertices/edges |
| `set_activity_*` / `set_step_io` | vertices + edges (RACI / FLOW / CONTROLS / IS_USED_BY) |
| `link_document` / roots / types | mt-documents + PATCH symbol |
| `propose_*` / `apply_model_proposal` | narrative propose + batch symbols/vertices/edges |
| `create_process_map` / bridges / detail scope | models + canvas + breakdowns; I/O from detail scopes |
| `list_allowed_types` / `get_methodology` | configuration + knowledge pack |
| Analysis execute_* | lists / matrices / relations / query |
| Configuration tools | model-contexts, relations, matrices, document-types/roots, description-types, repository, timestamps, configuration-templates, canvas/vertices |
| Quality verify_* / navigation | models + symbols + canvas + languages |

## Consume highlights (still accurate)

- `get_process_flow` returns **titles** (canvas `labels`) + grouped `inputs` / `outputs` / `responsible` / `applications` / `controlledBy`
- `describe_process` — narrative `summaryText` + structured JSON; decisions/vägval under decisions
- `describe_role` / `describe_role_introduction` / `find_symbol_usage`
- Document resolve + `get_document_content` (PDF/text extract)
- `review_process_model` after writes (methodology + layout)
- `get_detail_process_scope` for overview I/O contracts

## Calls outside the OpenAPI spec

| Call | Tool | Notes |
|------|------|-------|
| `DELETE /api/v1/repositories/{repositoryId}/mt-documents/{documentId}` | `delete_mt_document` | The spec lists only `POST` and `PATCH` for mt-documents. The backend answers `204` (comment in `src/domain/documents.ts`). The call relies on undocumented behaviour and can break without notice. |

## Remaining gaps

### Uncovered, in scope

None. The areas listed here before 3.0.0 (model contexts, timestamps, configuration templates, writing custom relations, changing and deleting the repository, single document types, document roots and description types, single canvas vertices) have tools now. See [API-ALIGNMENT-PLAN.md](API-ALIGNMENT-PLAN.md) for what the backend does that the spec does not say.

### Worked around (backend limitation)

- **Matrix create/update** — `POST …/matrices` and `PATCH …/matrices/{matrixId}` work in the API, but they store XML that the 2c8 UI (MT 2026.1-u4) does not read: it shows the matrix without relations and with wrong titles. `create_matrix` and `update_matrix` store the matrix again as plugin-data in the form the UI writes (`src/domain/matrix-storage.ts`). A `PATCH` with `titles` replaces the whole title map. See [known issues](../known-issues-2c8-api.md).
- **Lists** — `POST …/lists` answers 405, so saved lists cannot be created through the API. `create_repository` writes the lists of the default content as plugin-data; there is no tool that creates other lists.

### Partially covered / incomplete

- **Properties write** — the spec has only `GET` for model, symbol and vertex property providers (write exists only for user properties, which are out of scope). MCP exposes GET tools only (`get_*_properties`).
- **Repository update** — `update_repository` changes only `name`, the one field verified on the backend; `directory`, `colorScheme` and the other `MtbRepositoryDto` fields are left out.
- **Symbol version get-by-id** — `list_symbol_versions` exists; the spec also has `GET …/symbols/{symbolId}/versions/{versionNumber}`, which no tool calls.
- **Layer types CRUD** — layer instances: `list/create/delete_layer`; the spec has full CRUD on `…/layer-types`, GET and POST are used internally by `create_repository` for default content. No standalone layer-type tools are registered.
- **Swimlane geometry** — `place_in_swimlane` + `update_swimlane_settings`; not a full geometry API.
- **Language write CRUD** — `list_languages` only; the spec has `POST …/languages` and `GET`/`PATCH`/`DELETE …/languages/{languageId}`. Title translation via `update_titles` / `confirm_translations`.
- **Directory write CRUD** — `list_directories` / `get_directory` read; the spec has `POST /directories` and `PATCH`/`DELETE /directories/{directoryId}`. Repo *create* via `create_repository`.
- Stub model types in knowledge (`organisation`, `bpmn`, …) — listed for awareness; dedicated domain tools are process / process-map oriented.

### Intentionally out of scope

- API keys, users (incl. user properties), groups, accessors, permission-groups CRUD
- General plugin administration and plugin relations. Repository setup reads and creates plugin data internally for saved queries. There is no general plugin-data tool.
- Publications / publish profiles / publish templates
- Icons, images, reports, notifications, subscribers, settings, color schemes
- 2c8 Lite drafts: `POST /repositories/draft/models`, `POST …/models/{modelId}/versions/accept`. Drafts are models a Lite user creates outside ordinary repositories; modelM8 refuses to write to the draft repository.

## Verification notes

| Check | Notes |
|-------|--------|
| MCP and knowledge | The inventory test measures all eight flag combinations through the SDK and loads the bundled knowledge pack. |
| Operations | `src/openapi-coverage.test.ts` checks the saved spec and the explicit exception. The syntax tree scan resolves local string constants including shorthand `method,`. |
| OpenAPI | `GET …/api/v1/openapi.json` on 2026-12-03 → `info.version` 1.0.0, 214 ops / 128 paths |
| Live E2E | Historical OK on sandbox repo `Utveckling MCP` (text→process with FLOW/RACI/CONTROLS/IS_USED_BY) |

For live smoke: `TWO_C8_ALLOW_WRITES=true` in a sandbox,
`create_repository` → `propose_model_from_text` → `apply_model_proposal` → `describe_process` → `review_process_model`.

## Phase 1 definition of done

- [x] Methodology pack with sources under `knowledge/`
- [x] HTTP MCP with instructions, resources, prompts
- [x] Consume + propose + write tools (direct writes to the locked repository)
- [x] Rules engine (pack + configuration API)
- [x] Text→model E2E in sandbox repo
- [x] Quality gates, process maps / threeBand, translations, canvas fix-up tools (v1.2–v1.3)
- [x] Write scope lock (`get_write_scope`, `lock_write_repository`, `unlock_write_repository`)
- [x] Configuration tools for every in-scope endpoint (3.0.0)
