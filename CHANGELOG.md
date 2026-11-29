# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Future version-tag releases publish verified macOS ARM64 and Linux x86_64 modelM8 packages and checksums; a Linux JAIne bundle is not yet released.
- macOS ARM64 package manifests declare the exact tested JAIne version and source revision; CI and release builds verify that pairing with JAIne's integration test.
- `verify_process_coverage`: match `title` / `titleContains` / `code` against **all** language titles by default (optional `languageId`); fixes SV register vs EN default after translation (Inera loop3)
- `create_process_map` threeBand: `layout.coreProcessIds` — peer L1/areas as core-band chevrons without FLOW (no shared BO); band-append + create-only supported
- `propose_model_from_text`: multi-output → `secondaryOutputs`; Nej-side `Output:` → `branches[].outputTitle` (no Consecutive-BO fail); Inera INC fixture
- Exported `layoutBottomSatellites` (`satellite-layout.ts`) + nest-right unit tests for side-branch packing
- TechSeed loop 3 workspace (`TechSeed-IMS-loop3/`) with plan KPIs after körning 2 analysis
- `propose_model_from_text`: `repairHints` + `suggestedPrefixedText` on alternation failure; strict prefix mode skips free prose
- `apply_model_proposal` / proposal: `reuseHints` `{ title → symbolId }` + `chain[].symbolId` (CATALOG reuse, fewer ZZ_ orphans)
- `create_description_type`: normalize to rich-text + required `connectedTo` (live API contract); strip illegal `entries`
- `list_untranslated_symbols`: `same-as-compare` when secondary title ≡ primary (Q6 fidelity)
- `link_document` / `createOrReuseMtDocument`: reuse existing MT document when absolute content URL already exists (`reused` + `documentId`); URL-keyed create mutex
- TechSeed experience plan (P0–P2): review layoutMode (`peerRows`/`threeBand`), tighter spacing + satellite/vägval findings; `create_process_map` **peerRows**; propose chain-alternation guards; apps nest right of role; mid-spine `checkIo` docs
- IMS plan: `MCP_DEBUG` + `templates/TOOL-FRICTION.md` — agent appends tool reject/bypass/thrash when debug is on (TechSeed plan sets `MCP_DEBUG=Ja` for test runs)
- `review_process_model`: performer hygiene — `compound-performer-title`, `orphan-performer-vertex`, `role-controls-document`
- **Write scope lock:** `get_write_scope`, `lock_write_repository`, `unlock_write_repository` — runtime allowlist for mutating calls (no new container per repo). Defaults: require lock before write, auto-lock after `create_repository`, unlock via operator confirm phrase. Optional deny lists (`TWO_C8_WRITE_DENY_REPOSITORY_IDS` / `_NAMES`). Client safetynet rejects out-of-scope `repositoryId` on mutating API calls.
- IMS plan hardening after TechSeed haveri: binding gate evidence + `templates/STATE.md`; detail→overview order / repair-not-duplicate; G2 smoke cannot be deferred; source-fidelity checklist §10.4; hard stop rules (×3 errors / user correction) in plan + `SERVER_INSTRUCTIONS`
- `verify_document_links` quality gate (absolute https/file:/// links; flags bare relative paths / missing roots)
- `delete_symbol` and `delete_mt_document` (gated by `TWO_C8_ALLOW_DELETES`, same irreversible pattern as `delete_model`)
- `link_document` `titles` map — write the same absolute URL to every language in one create

### Fixed

- Prefixed propose: `Output:` / `Business object:` flush in document order (no longer buffered past the next Activity — FIN/SAL mis-order)
- Review: soften `flow-spine-zigzag` for stacked/side-branch BOs and vägval edges (intentional midY offset)
- IMS plan §9.1: after 2× propose reject on the same model → one hand-JSON allowed; forbid area-wide propose bypass; real SV via `update_titles` (not `confirm_translations` alone)
- HTTP transport: share one `WriteScope` across requests (was reset every `POST /mcp`, so auto-lock/`lock_write_repository` looked unlocked on the next `get_write_scope`)
- `move_canvas_vertices`: re-route attached edges in the **same** PATCH as the move (was vertex-then-edge → HTTP 400 “Control point end must lie within the to-vertex bounds”); fallback delete→move→recreate if combined patch still fails
- Soft-hyphen insertion for long Swedish compounds: use TeX patterns (`hyphen/sv`) plus suffix/exception rules instead of mid-word cuts (e.g. `leverans¬överlämning`)
- Per-symbol mutex for `link_document` / `unlink_document` symbol panel merges (parallel calls to the same symbolId are queued; different symbols stay concurrent)

### Changed

- Methodology: compound performer titles ("A och B") — prefer two symbols + two RACI edges; keep coordinated "X- och Y…" as one title. Covered in object-types/naming/process-flow/edges, `SERVER_INSTRUCTIONS` §5b, `get_methodology(raci)`, and `checkNaming` for role/position/organisation
- Documentation, prompts, and IMS plan template are English throughout (consultant-oriented)
- Refresh `docs/dev/API-GAP-ANALYSIS.md` for v1.3.2 tool inventory and knowledge pack counts
- IMS plan / quality docs: empty `DOC_BASE_URL` → use `SOURCE_DIR` as document root; Q3/Q4 require `verify_document_links`
- MT document **content/URL is language-specific** (documented in agent instructions §26c, concepts, quality gates, troubleshooting)
- `verify_document_links`: omit `languageId` → check **all** repo languages (findings include `languageId`); pass `languageId` to scope to one
- `link_document` tool text / notes warn when only one language gets content

### Security

- Authenticated 2c8 client requests now reject HTTP 3xx responses instead of following
  redirects, including same-origin redirects and writes. Configure the final backend URL;
  redirect URLs and response bodies are omitted from errors. For POST/PUT/PATCH/DELETE,
  a 3xx means the write outcome is unknown: the origin may already have applied it.
  Verify the backend state before retrying.
- HTTP document-fetch and parsing errors no longer include URL, DNS, transport, or parser details.
  Malformed file-link and unsupported-scheme notes also omit the link. Resolved document metadata
  and successful content sources still include links; this does not redact other responses or logs.
- If cancellation fails after a streamed document exceeds its byte limit, the error reports both
  the limit and the cancellation failure without exposing its underlying details.
- Docker image no longer defaults to `HOST=0.0.0.0`; document unauthenticated HTTP `/mcp` exposure
- Replace tenant-specific host in API gap docs with a generic example URL

## [2.0.0] - 2026-11-29

### Breaking changes

- The bundled production launcher no longer loads `.env` from the working directory. Before
  upgrading, move required settings (`TWO_C8_BASE_URL`, `TWO_C8_API_KEY`) and any optional
  settings into the environment supplied by the MCP client, process manager, or container.
  Keep secrets in an appropriate secret store. The launcher forces `MODELM8_ENV=production`;
  standalone development runs still load `.env` by default.

### Added

- `modelm8 --version` prints the installed package version.
- `modelm8 doctor` checks local prerequisites offline without starting the MCP server or
  exposing configuration values.

## [1.3.1] - 2026-11-22

### Fixed

- threeBand layout negative Y positioning

### Added

- Activity `descriptionGuidance` wired into workflows and tooling
- GitHub Release body with Docker pull notes on version tags

## [1.3.0] - 2026-11-22

### Added

- Description reads and unlink/breakdown helpers
- Orphan symbol listing and richer handoff checks
- Activity satellite helpers; retarget label fixes
- Document roots (`create_document_root`) and linking guidance
- Properties, versions, layers, and threeBand process maps
- CI with Vitest and Biome
- Apache-2.0 license

## [1.2.0] - 2026-11-22

### Added

- User guidance docs, workflows, prompts, and IMS plan template
- GHCR Docker publish workflow (Node 26)

## [1.1.0] - 2026-11-22

### Added

- Methodology-backed writes via `propose_model_from_text` / `apply_model_proposal`
- `resolve_branching_object_type`, process maps, gated `delete_model`
- Process-map I/O locked to detail scopes via `detailModelIds`
- `review_process_model`, title/canvas edits, BO-aware proposal parsing
- Quality gates and documents-on-process rules
- Package/MCP identity rename to modelM8

## [1.0.0] - 2026-11-20

### Added

- Initial curated 2c8 MT API MCP tools (stdio + Streamable HTTP)
- Methodology pack and domain tools for process consume/create

[Unreleased]: https://github.com/janolss/modelM8/compare/v1.3.1...HEAD
[1.3.1]: https://github.com/janolss/modelM8/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/janolss/modelM8/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
[1.1.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
[1.0.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
