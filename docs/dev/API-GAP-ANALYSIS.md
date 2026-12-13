# API gap analysis: 2c8 OpenAPI vs the MCP server

Comparison between the OpenAPI schema from
`https://your-server.example/mt-backend/api/v1/openapi.json`
(MT backend REST API) and the MCP tools exposed by **modelM8**.

Updated: **2026-12-13**: tool and knowledge inventory of modelM8 **4.0.0** plus the unreleased changes. The OpenAPI comparison was recorded on **2026-12-03** against modelM8 v3.0.0 and 2c8 API spec OpenAPI 3.0.1, `info.version` **1.0.0**.

3.0.0 closed the gaps listed in [API-ALIGNMENT-PLAN.md](API-ALIGNMENT-PLAN.md) and removed the 2c8 Lite draft flow. The operations modelM8 may call are checked by `src/openapi-coverage.test.ts` against [openapi-operations.txt](openapi-operations.txt).

## Summary

| Metric | Value |
|--------|-------|
| OpenAPI 1.0.0 | **214** operations / **128** paths (`GET` 109, `POST` 45, `DELETE` 30, `PATCH` 29, `PUT` 1) |
| OpenAPI operations used by modelM8 | **101** (`GET` 50, `POST` 24, `PATCH` 13, `DELETE` 13, `PUT` 1) |
| MCP tools registered in code | **134** (76 always on, 3 scope, 45 write, 9 delete, plus `delete_repository` behind its own opt-in) |
| MCP prompts | **5** |
| MCP resources | **29** (28 `methodology://…` + `modelm8://diagnostics/capabilities`) |
| Knowledge object types / model types / rule files | **19** / **14** / **14** |
| MCP calls with no OpenAPI counterpart | **1**: `DELETE …/mt-documents/{documentId}` (see below) |

The server is **methodology-driven**: domain tools for process consumption and
text/document-to-model, plus analysis and quality gates. Admin / plugin / publishing remain
intentionally out of scope.

Tool registration gates (`src/tools/index.ts`):

| Gate | Tools |
|------|--------|
| Always on | methodology, consume, analysis, quality, propose, configuration read (76) |
| `TWO_C8_ALLOW_WRITES=true` **or** `TWO_C8_ALLOW_DELETES=true` | write scope (3) |
| `TWO_C8_ALLOW_WRITES=true` | write tools (36) + `apply_model_proposal` (1) + configuration write (8) |
| `TWO_C8_ALLOW_DELETES=true` | delete tools (3) + configuration delete (6) |
| `TWO_C8_ALLOW_DELETES=true` **and** `TWO_C8_ALLOW_REPOSITORY_DELETE=true` | `delete_repository` |

## Tool inventory (current source)

### Methodology (5)

`get_api_versions`, `get_methodology`, `list_allowed_types`, `resolve_branching_object_type`, `validate_against_methodology`

### Consume / describe (38)

| Group | Tools |
|-------|--------|
| Whole lists | `list_repository_items` |
| Repos / nav | `list_repositories`, `get_repository`, `list_languages`, `list_directories`, `get_directory` |
| Models / flow | `find_models`, `get_process_overview`, `get_process_flow`, `get_detail_process_scope`, `describe_process`, `describe_process_map`, `review_process_model` |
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

These tools call no 2c8 endpoint. They keep the runtime allowlist that the client checks before every mutating call (`src/domain/write-scope.ts`). `get_write_scope` also reports the loaded write configuration (`config.writeMode`, always `direct`, plus the write/delete/lock settings) and the process identity (`instance.instanceId`, `startedAt`, `modelm8Version`).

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

### Configuration write — when `ALLOW_WRITES` (8)

`update_repository` (name only), `update_document_type`, `update_document_root`, `update_description_type`, `create_relation`, `update_relation`, `create_model_context`, `update_model_context`

Matrices are not created or changed: see [Disabled](#disabled-backend-limitation).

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

None. The areas listed here before 3.0.0 (model contexts, timestamps, configuration templates, writing custom relations, changing and deleting the repository, single document types, document roots and description types, single canvas vertices) have tools now, except creating and changing matrices (see below). See [API-ALIGNMENT-PLAN.md](API-ALIGNMENT-PLAN.md) for what the backend does that the spec does not say.

### Disabled (backend limitation)

- **Matrix create/update** — `POST …/matrices` and `PATCH …/matrices/{matrixId}` work in the API, but the 2c8 UI (MT 2026.1-u4) does not read what they write. It shows such a matrix as "Ny matris" without relations, even after only the title was patched, and saving it in the UI drops the titles and relations. A `PATCH` with `titles` also replaces the whole title map. `ConfigurationService.createMatrix` / `updateMatrix` exist but are not registered as tools; enable them when 2c8 fixes this. Reading, executing and deleting matrices work.
- **Lists** — the spec has no operation to create or change saved lists, only read and execute. Matrices therefore depend on lists made in the UI.

### Partially covered / incomplete

- **Properties write** — the spec has only `GET` for model, symbol and vertex property providers (write exists only for user properties, which are out of scope). MCP exposes GET tools only (`get_*_properties`).
- **Repository update** — `update_repository` changes only `name`, the one field verified on the backend; `directory`, `colorScheme` and the other `MtbRepositoryDto` fields are left out.
- **Symbol version get-by-id** — `list_symbol_versions` exists; the spec also has `GET …/symbols/{symbolId}/versions/{versionNumber}`, which no tool calls.
- **Layer types CRUD** — layer instances: `list/create/delete_layer`; the spec has full CRUD on `…/layer-types`, none of it covered.
- **Swimlane geometry** — `place_in_swimlane` + `update_swimlane_settings`; not a full geometry API.
- **Language write CRUD** — `list_languages` only; the spec has `POST …/languages` and `GET`/`PATCH`/`DELETE …/languages/{languageId}`. Title translation via `update_titles` / `confirm_translations`.
- **Directory write CRUD** — `list_directories` / `get_directory` read; the spec has `POST /directories` and `PATCH`/`DELETE /directories/{directoryId}`. Repo *create* via `create_repository`.
- Stub model types in knowledge (`organisation`, `bpmn`, …) — listed for awareness; dedicated domain tools are process / process-map oriented.

### Intentionally out of scope

- API keys, users (incl. user properties), groups, accessors, permission-groups CRUD
- Plugins / plugin-data / plugin-relations
- Publications / publish profiles / publish templates
- Icons, images, reports, notifications, subscribers, settings, color schemes
- 2c8 Lite drafts: `POST /repositories/draft/models`, `POST …/models/{modelId}/versions/accept`. Drafts are models a Lite user creates outside ordinary repositories; modelM8 refuses to write to the draft repository.

## Knowledge pack (loaded)

| Item | Count |
|------|-------|
| Object types | 19 (`process`, `activity`, `businessObject`, `role`, `or`/`vägval`, `and`, …) |
| Model types | 14 (`process`, `process-map`, `swimlane`, + stubs) |
| Rule files | 14 (`knowledge/rules/*.yaml`) |
| MCP resources | 29 (28 `methodology://…` over files under `knowledge/`, plus `modelm8://diagnostics/capabilities`) |

## Verification notes

| Check | Notes |
|-------|--------|
| Tool inventory | `registerTool` names in `src/tools/*-tools.ts`, including `scope-tools.ts` and `configuration-tools.ts` |
| Operations used | Every `path:` literal in non-test `src/**/*.ts` matched by method and path against the spec; 101 match, 1 has no spec counterpart. `src/openapi-coverage.test.ts` repeats the check in CI |
| Knowledge counts | Files under `knowledge/` and the built server's resource list on 2026-12-13 |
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
