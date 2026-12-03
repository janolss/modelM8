# Plan: align modelM8 with the 2c8 API

Status: **plan, nothing implemented**. Written 2026-12-03 against modelM8 v2.0.5 and OpenAPI 3.0.1 (`info.version` 1.0.0, 214 operations).

This plan covers two things:

1. **Remove the draft flow.** Drafts are 2c8 Lite models: a Lite user creates them outside ordinary repositories, and a Modeling Tool user may import them. modelM8 and JAIne must not create, accept or depend on drafts. All writes go directly to the locked target repository.
2. **Add tools for the in-scope operations that no tool covers.** These are listed under *Uncovered, in scope* in [API-GAP-ANALYSIS.md](API-GAP-ANALYSIS.md).

Removing the draft flow removes a tool and changes a default, so it is a breaking change. Release it as **modelM8 3.0.0**. The new tools add surface without changing existing behaviour and can ship in the same release or in 3.x.

## Principles

- **One tool per intent, existing naming.** `list_*`, `get_*`, `create_*`, `update_*`, `delete_*`, as in `get_matrix` / `delete_symbol`.
- **Same gates as today.**
  - Read tools are always on.
  - Changing tools need `TWO_C8_ALLOW_WRITES`.
  - Removing tools need `TWO_C8_ALLOW_DELETES`.
  - Every changing handler runs through `runMutatingTool` (write scope).
- **Verify before building.** The spec has no `required` markings, and several operations have gaps in it (see Phase 0). Each tool is built against what the sandbox backend actually does.
- **Never production.** All live checks run on the sandbox backend and a sandbox repository. API keys stay out of the repository and this document.

## Phase 0 — verify contracts on the sandbox backend

Record each result in this document (short table per area) before writing the tool.

| Area | What to establish |
|------|-------------------|
| Model contexts | What a model context is used for. Body is `[MtbModelVersionDto]` (`uuid`, `version`) for both `POST` and `PUT`. Check whether `PUT` replaces the whole list, and how `MtbCustomRelationDto.modelContext` (an integer) relates to the context UUID. |
| Timestamps | What creates a timestamp (`TimestampView`: `uuid`, `type`, `title`, `time`) and which `type` values exist. Read only. |
| Configuration templates | Shape of `config` (`MtbConfigurationTemplateDataDto`). Check whether a template can be passed to `create_repository` and whether that is useful. Read only. |
| Custom relations | `PATCH …/relations/{relationId}` has **no request body in the spec**. Find the accepted body, presumably `MtbCustomRelationDto` fields. Check what `POST …/relations/check` returns for valid and invalid scripts (`compilable`). |
| Matrices | Minimal valid `MtbMatrixDto` for create (`titles`, `relations`, `xlist`/`ylist`). Check whether `PATCH` is partial or full. |
| Repository | `PATCH` with `MtbRepositoryDto`: which fields take effect (`name`, `directory`, `colorScheme`, `languages`, `template`, `owner`, `configuration`). Check what `DELETE` does: immediate removal or status `REMOVED` / `DELETED` (`RepositoryView.status`), and whether it can be undone. |
| Document types / roots / description types | `PATCH` partial or full. Check what `DELETE` returns: the spec lists **no 2xx** for description-types and document-roots, and `200` for document-types. Check what happens when the type or root is still in use by documents or symbols. |
| Canvas vertices | `filter` / `filterFields` / `fields` syntax on `GET …/canvas/vertices`. Check whether it is cheaper than `GET …/canvas` for one vertex or a filtered set. |

Exit: every row answered, or the operation is marked "not built" with the reason.

## Phase 1 — remove the draft flow (breaking, 3.0.0)

### modelM8 code

| File | Change |
|------|--------|
| `src/config.ts` | Remove `WriteMode` and `writeMode`. An unset `TWO_C8_WRITE_MODE` or `direct` is accepted and ignored. `draft` fails at startup with a clear message ("draft mode was removed in 3.0.0; models are written to the locked target repository"). |
| `src/config.test.ts` | Replace the `draft` default test with tests for the three cases above. |
| `src/domain/writer/process-writer.ts` | `createProcessModel` (~l. 414): drop the draft branch and the `POST /api/v1/repositories/draft/models` call. Always create in the target repository and return `writeMode: "direct"` so existing callers keep working. Rollback (~l. 4163): delete from `args.repositoryId` only. Remove the `writeMode` constructor argument. |
| `src/tools/write-tools.ts` | Remove `accept_draft_model` (~l. 389). Change the `create_process_model` description (~l. 98) to "creates the model in the locked target repository". |
| `src/tools/schemas.ts` | `repositoryId` description: drop "or draft alias". |
| `src/domain/write-scope.ts` | Remove `isDraftAlias` and its branch in `assertWritable`. Replace the `isDraftApiPath` branch in `assertClientWriteScope` with a hard refusal: any call to `/repositories/draft/…` throws, so a draft call cannot come back by accident. |
| `src/domain/write-scope.test.ts` | Replace the two draft tests with one test that a draft path is always refused, locked or not. |
| `src/mcp/instructions.ts` | Replace rule 2 ("Draft-first … accept_draft_model") with "Writes go directly to the locked target repository; there is no draft step." |

The words "draft" in `quality.test.ts` and `proposals.test.ts` are model titles ("Order draft", "Invoice draft") and stay.

### modelM8 documentation and examples

| File | Change |
|------|--------|
| `README.md` | Remove the `TWO_C8_WRITE_MODE` row (l. 60); drop "draft creates" from the write-scope bullet (l. 109). |
| `.env.example` | Remove the `TWO_C8_WRITE_MODE` lines. Local `.env` files: the operator removes the line. |
| `docs/concepts.md` | Replace the section "Draft vs direct" with a short note on direct writes and the write-scope lock. |
| `docs/getting-started.md` | Remove the `TWO_C8_WRITE_MODE` row (l. 35). |
| `docs/troubleshooting.md` | Change the row "…/ draft requires a locked write scope" to the remaining message. |
| `examples/prompts/text-to-model.md`, `document-to-model.md` | Drop "(draft …)" from the apply step. |
| `templates/Create-2c8-IMS-Plan-Template.md` | §4.2 tool table (l. 115): remove `accept_draft_model`. (§4.1 is already changed.) |
| `docs/dev/API-GAP-ANALYSIS.md` | Remove `accept_draft_model` and the draft note; tool count −1. |
| `CHANGELOG.md` | Under **Removed** / **Changed**: the draft write mode, `accept_draft_model`, and the startup error for `TWO_C8_WRITE_MODE=draft`. |

### JAIne (same release train)

JAIne already starts modelM8 with `TWO_C8_WRITE_MODE=direct` (`agent-rs/src/mcp.rs`), so it keeps working before and after the change. The rest is cleanup.

| File | Change |
|------|--------|
| `agent-rs/src/ims_workflow.rs` | `created_model_id` (~l. 686): accept only `writeMode: "direct"`. The `accept_draft_model` entry in the deny list (~l. 5385) may stay as defence until the pinned modelM8 is 3.0.0, then go. |
| `agent-rs/src/mcp.rs` | Stop setting and forwarding `TWO_C8_WRITE_MODE` once the pinned modelM8 is 3.0.0. |
| `agent-rs/scripts/verify_web_writes.py` | Remove `accept_draft_model` from `CONFIRMED_TOOLS`. |
| `agent-rs/src/tools.rs` | Test `approval_for_a_session_covers_every_changing_call`: replace `accept_draft_model` with another changing tool. |
| `agent-rs/docs/ims-workflow-ux.md` | Remove the paragraph on draft acceptance (~l. 194–200). |
| `agent-rs/.env.example` | Remove the commented `TWO_C8_WRITE_MODE` line. |
| Package manifests | Pin modelM8 3.0.0 and rerun the JAIne integration test that checks the pairing. |

Exit: `grep -rni draft` in modelM8 `src/`, `docs/` and `templates/` hits only the test titles and the 3.0.0 changelog entry. All modelM8 and JAIne tests pass.

## Phase 2 — read tools (always on)

| Tool | Endpoint(s) | Module | Notes |
|------|-------------|--------|-------|
| `list_canvas_vertices` | `GET …/models/{modelId}/canvas/vertices` | consume | `filter`, `filterFields`, `fields`, `sortLanguage`, pagination. |
| `get_canvas_vertex` | `GET …/models/{modelId}/canvas/vertices/{vertexId}` | consume | `fields`, `projection`. |
| `list_timestamps` | `GET …/timestamps` | consume | Pagination + filter. |
| `get_timestamp` | `GET …/timestamps/{timestampId}` | consume | |
| `list_configuration_templates` | `GET /configuration-templates` | consume | Not repository-scoped. |
| `get_configuration_template` | `GET /configuration-templates/{configurationTemplateId}` | consume | |
| `list_model_contexts` | `GET …/model-contexts` | consume | `sortBy`, `ascending`, pagination. |
| `get_model_context` | `GET …/model-contexts/{modelContextId}` | consume | |
| `get_document_type` | `GET …/document-types/{documentTypeId}` | consume | |
| `get_document_root` | `GET …/document-roots/{documentRootId}` | consume | |
| `get_description_type` | `GET …/description-types/{descriptionTypeId}` | consume | |
| `check_relation_script` | `POST …/relations/check` (body) or `POST …/relations/{relationId}/check` | analysis | Read semantics over `POST`. Add both paths to the exemption in `assertClientWriteScope`, next to `…/documents/resolve`, so the check works when writes are on and the scope is unlocked. |

The `POST …/execute` endpoints have the same issue: they are blocked when writes are on and the scope is unlocked or locked to another repository. That is today's behaviour and outside this plan. Decide separately whether they belong in the same exemption.

## Phase 3 — update tools for repository, types and roots (`ALLOW_WRITES`)

New file `src/tools/configuration-tools.ts`, registered in `src/tools/index.ts` under `allowWrites`. Domain code next to the existing create functions (`src/domain/documents.ts` for types and roots).

| Tool | Endpoint | Notes |
|------|----------|-------|
| `update_repository` | `PATCH /repositories/{repositoryId}` | Only fields verified in Phase 0, at first `name`, `directory`, `colorScheme`. Refuse `owner`, `template`, `templateRepository`, `configuration` and `uuid`. Language changes stay out until the language CRUD gap is planned. |
| `update_document_type` | `PATCH …/document-types/{documentTypeId}` | `titles`. |
| `update_document_root` | `PATCH …/document-roots/{documentRootId}` | `titles`, `type`, `key`, `value`. Run the same absolute-URL checks as `create_document_root` / `verify_document_links`. |
| `update_description_type` | `PATCH …/description-types/{descriptionTypeId}` | Reuse the normalisation from `create_description_type` (rich text, required `connectedTo`, no `entries`). |

## Phase 4 — relations, matrices and model contexts (`ALLOW_WRITES`)

Same file as Phase 3; domain code in a new `src/domain/analysis-admin.ts`.

| Tool | Endpoint | Notes |
|------|----------|-------|
| `create_relation` | `POST …/relations` | Run `check_relation_script` first and refuse when `compilable` is false. Return the check result with the create result. |
| `update_relation` | `PATCH …/relations/{relationId}` | Body as found in Phase 0. Same check before patch when `script` changes. |
| `create_matrix` | `POST …/matrices` | Validate that `relations[]` and `xlist` / `ylist` refer to existing relations and lists (`get_relation`, `get_list`). |
| `update_matrix` | `PATCH …/matrices/{matrixId}` | |
| `create_model_context` | `POST …/model-contexts` | Body `[{ uuid, version }]`. Validate each model and version with `get_model_version`. |
| `update_model_context` | `PUT …/model-contexts/{modelContextId}` | Full replacement of the model list. The tool description must say so. |

## Phase 5 — delete tools (`ALLOW_DELETES`)

Add to `src/tools/delete-tools.ts`, same pattern as `delete_symbol`: irreversible, confirm ids with a read tool first, `runMutatingTool`.

| Tool | Endpoint | Notes |
|------|----------|-------|
| `delete_relation` | `DELETE …/relations/{relationId}` | Warn if a matrix uses the relation (check via `get_matrices`). |
| `delete_matrix` | `DELETE …/matrices/{matrixId}` | |
| `delete_model_context` | `DELETE …/model-contexts/{modelContextId}` | |
| `delete_document_type` | `DELETE …/document-types/{documentTypeId}` | Refuse while documents use the type, unless Phase 0 shows the backend refuses on its own. |
| `delete_document_root` | `DELETE …/document-roots/{documentRootId}` | Same rule for documents under the root. |
| `delete_description_type` | `DELETE …/description-types/{descriptionTypeId}` | |
| `delete_repository` | `DELETE /repositories/{repositoryId}` | See below. |

`delete_repository` removes everything in a repository, so it gets guards beyond the other deletes:

- An extra opt-in, `TWO_C8_ALLOW_REPOSITORY_DELETE=true` (default false). Without it the tool is not registered.
- `repositoryId` must be the currently locked repository.
- A `confirmName` argument must equal the repository's `name` from `GET /repositories/{repositoryId}`.
- Refuse template repositories (`template: true`) and repositories on the deny lists.
- After success, unlock the write scope, so the next write needs a new explicit lock.

## Phase 6 — tests, documentation, JAIne, release

**modelM8 tests**
- One unit test per tool with a mocked client:
  - method, path and body;
  - the write-scope assertion for changing tools;
  - refusal cases (non-compilable script, wrong `confirmName`, refused repository fields).
- A spec-coverage test. Every `path:` literal in `src/` must exist in a checked-in copy of the OpenAPI spec, except an explicit allowlist (today `DELETE …/mt-documents/{documentId}`). Updating the copy becomes a deliberate step, and the gap analysis can be regenerated from the test's data.
- A live smoke script against the sandbox backend for the Phase 0 areas (optional, not in CI).

**modelM8 documentation**
- `API-GAP-ANALYSIS.md`: new tool inventory, used-operation count, and the *Uncovered, in scope* table emptied or reduced to what Phase 0 ruled out.
- `README.md` env table: `TWO_C8_ALLOW_REPOSITORY_DELETE`.
- `CHANGELOG.md`.

**JAIne**
- Add every new read tool to `READ_ONLY_TOOL_NAMES` in `agent-rs/src/tools.rs`. Without it, they still work but ask the user to confirm.
- Add every new changing tool to `CONFIRMED_TOOLS` in `agent-rs/scripts/verify_web_writes.py`. That script requires each packaged tool to be in one list or the other.
- The IMS phase allowlists in `ims_workflow.rs` name their tools, so the new tools stay denied in IMS phases. Add none of them unless a phase needs it.
- The tool count grows from 104 to about 133. JAIne sends every schema with each request, so check the effect on prompt size with `compact_schemas`.

**Release**
- modelM8 3.0.0 (Phase 1 is breaking), then the JAIne package pin. The release itself needs explicit approval.

## Order and size

| Phase | Depends on | Size |
|-------|------------|------|
| 0 Verify contracts | — | small; sandbox calls only |
| 1 Remove draft | — | medium; touches writer, scope, config, docs, JAIne |
| 2 Read tools | 0 (filter syntax) | small |
| 3 Update tools | 0 | small |
| 4 Relations / matrices / contexts | 0, 2 (`check_relation_script`) | medium |
| 5 Delete tools | 0, 3 | medium (`delete_repository` guards) |
| 6 Tests / docs / JAIne / release | 1–5 | medium |

Phases 0 and 1 are independent and can start in parallel.
