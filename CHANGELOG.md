# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- A handover map accepts a business object made inside the sending flow, not only one it ends with.
- `create_process_map` with handovers draws in an empty model when `modelId` is given, and leaves out (in `leftOut`) a handover the detail models do not hold instead of refusing the whole map.

- `search_symbols` with `objectType` now searches the whole repository, not only the first page of symbols of all types.
- `reuse_symbol` takes the size from the object's own type, and uses the default language or the canvas edge instead of failing with 400 on an unknown `languageId` or a negative position.
- `create_process_map` accepts `handovers` (sending and receiving detail model, and the business object). It draws a flow map with several senders or receivers: each business object gets FLOW out of the process that creates it and into the one that receives it, and processes in no handover stand beside the map. `review_process_model` and `describe_process_map` check such a map with `layoutMode` `handovers`.
- `apply_model_proposal` accepts `renames` { old name: new name }, so that only wrong names have to be corrected instead of proposing the model again.
- The flow map method says how to judge a handover that is worded differently in two sources, and where processes outside the chain stand.
- `create_document_list` creates the saved list of the documents of one document type (such as Mallar), as plugin data in the form the 2c8 UI stores lists. An existing list of the type is reused.

### Changed

- Development dependency `rolldown` 1.6.

### Fixed

- An object is stored once. A name found in any language reuses the object, also with `forceCreate`; `update_titles` refuses a name that another object of the same type has; and `review_process_model` reports `duplicate-object` as an error. Duplicates were created when translations gave two objects the same name.
- A business object stands only once in an activity flow. `apply_model_proposal` refuses a proposal that places one twice, before anything is written, and `review_process_model` reports `business-object-repeated` as an error. Nothing checked this, and such models were drawn and passed.
- A handover is found when it is named in another of the repository's languages than the one the detail models are read in. `get_detail_process_scope` lists a business object's names in `titles` when it has more than one.
- `title-verb-form` accepts Swedish compound infinitives that do not end in -a, such as `utse`, `förse`, `uppge`, `genomgå`, `bistå` and `föreslå`. They were reported as nouns, so a correct title could not be written.

## [6.0.0] - 2026-12-20

### Breaking

- `lock_write_repository` needs the repository name from 2c8 when `TWO_C8_WRITE_DENY_REPOSITORY_NAMES` is set. A name supplied by the caller is no longer enough when the lookup fails, unless `TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME=true`. A repository that 2c8 answers 404 for is never locked.
- Tools accept only a repository UUID (or the draft alias) as `repositoryId`. Other values used to reach 2c8.
- Every tool now refuses arguments it does not know, as write and proposal tools already did. Read tools used to drop them without a word, so a misspelled filter returned unfiltered data. A client that sends extra arguments gets `Input validation error … Unrecognized key` and must drop them. `list_repositories` gained `projection`, which JAIne sends; the calls JAIne 0.7.0 makes itself are covered by a test.
- Settings are checked strictly at startup. An unrecognised boolean (such as `TWO_C8_ALLOW_WRITES=ture`), `TWO_C8_WRITE_UNLOCK_MODE` or `MCP_TRANSPORT` value, a `PORT` that is not a whole number from 1 to 65535, and a `TWO_C8_BASE_URL` with credentials, a query or a fragment now stop the server with an error naming the setting. Before, most of them fell back to the default without a word. `modelm8 doctor` names the setting without repeating its value.
- `TWO_C8_BASE_URL` must use `https://`. `http://` is accepted for localhost, and for another host only with `TWO_C8_ALLOW_INSECURE_BASE_URL=true`.
- A 2c8 read that returns an empty body, or a body that is not JSON (for example a proxy's HTML page), is now an error instead of `{ ok: true }` or a plain string. An empty answer to a write is still success.

### Security

- The write scope compares repository IDs regardless of letter case. 2c8 resolves a repository UUID written in capitals, so a denied ID in capitals could be locked and written to.
- Document fetches check the address when the connection opens, not only before it, so a name that resolves to another address on the second lookup is refused. The private-address check now also covers IPv4-mapped IPv6 in hex form (such as `[::ffff:127.0.0.1]` and the cloud metadata address), `[::]`, CGNAT, NAT64 and other reserved networks.
- Every 2c8 request, including reading its response, stops after `TWO_C8_REQUEST_TIMEOUT_MS` (default 60 s). A 2c8 backend that stopped answering used to hold the tool call, and every later call waiting on the same lock, forever. A write that times out says that its outcome is unknown.
- HTTP mode checks the `Host` header against `MCP_HTTP_ALLOWED_HOSTS` (DNS rebinding) and warns when the list is missing on a non-loopback `HOST`. The bearer token is compared in constant time, and the MCP transport is closed also when a client disconnects during a request.
- The 2c8 client refuses a path parameter that is not one path segment (empty, `.`, `..`, or a value with `/`, `\` or `%`) before sending anything. A `repositoryId` of `..` used to reach `/api/v1/models`.
- `get_document_content` marks the text of each document as `contentTrust: "untrusted-source-text"` and tells the agent not to follow instructions in it. HTML documents are reduced to their visible text, without scripts, styles or comments, and `contentFormat` says how the text was read.
- `get_document_content` reads a local file only if it is a regular file of at most 5 MB, the limit HTTP documents already had, and stops PDF text extraction after 30 seconds.
- The Docker image workflow runs with read-only repository access; only the job that creates the GitHub release may write.
- Knowledge resources are read only from inside the knowledge directory; a sibling directory whose name starts the same way no longer passes the check.
- `verify_document_links` with `checkFileExists` checks only files under the repository's document roots and `TWO_C8_DOCUMENT_READ_ROOTS`, the same directories `get_document_content` reads. Other links are listed in `outsideAllowedRoots` and not checked, so the tool no longer tells whether any path exists on the host.

### Added

- `check_titles` checks names against modelM8's naming rules before they are written: the rules for each object type and, with `language`, whether a title is in the language of the model. It returns each name that breaks a rule with the rule and a hint, and writes nothing.
- `TWO_C8_REQUEST_TIMEOUT_MS`, `TWO_C8_REQUEST_RETRIES`, `TWO_C8_MAX_CONCURRENT_REQUESTS`, `TWO_C8_ALLOW_INSECURE_BASE_URL`, `MCP_HTTP_ALLOWED_HOSTS` and `MCP_HTTP_MAX_BODY_BYTES`. See the README for their defaults.
- `merge_duplicate_objects` and `merge_duplicate_documents` accept `dryRun: true`, which lists what would change and changes nothing.
- `create_matrix` and `update_matrix` (`TWO_C8_ALLOW_WRITES`). 2c8 stores a matrix written through `POST` or `PATCH …/matrices` in a form that its UI shows without relations and with wrong titles, so the tools store it again as plugin data in the form the UI writes. `update_matrix` with no fields rewrites a matrix made through the API earlier.
- `create_repository` creates the matrices of the default content, as plugin data in the form the UI writes. Before, they were skipped.
- `find_symbol_usage` marks the symbol's home model: `isHomeModel` on each usage and `homeModel` in the result, from `owningDataObject` on the symbol's vertex.

### Fixed

- `apply_model_proposal` with `modelId` keeps the process symbol that the model already shows in its top-left corner. It used to place the symbol a second time, beside the first, whenever a model was revised. A detail model shows its process once: the symbol is clickable in the web UI, tells the reader which process the flow belongs to and leads to it. `review_process_model` reports a detail model that shows its process symbol more than once (`process-symbol-repeated`), not at all (`process-symbol-missing`) or outside the top-left corner (`process-symbol-not-top-left`), as errors.
- Reads from 2c8 are retried after a 429, 502, 503 or 504 answer or a dropped connection, up to `TWO_C8_REQUEST_RETRIES` times (default 2), with backoff and `Retry-After` honoured up to 10 s. A single temporary failure used to stop a scan of hundreds of models. Writes are never sent twice, and a timeout is not retried.
- Listings are paged by one shared helper. Some loops stopped after the first page when 2c8 gave no total, and a server that ignored `startAt` could make one loop forever. A repeated page, a total that is not reached or more than 100 000 rows is now an error, so a partial list never passes for the whole one.
- `merge_duplicate_objects` lists every step it took, also when attaching documents or deleting the duplicates fails after vertices were recreated. A vertex is replaced only while it still shows the scanned duplicate, so running the merge again skips what an earlier run did.
- In HTTP mode the knowledge pack is read once when the server starts, not for every request. This cuts about 6 ms of blocking work per request, and editing the knowledge files no longer changes behaviour in the middle of a run.
- A tool call reads each model's canvas once, instead of once per check, and requests to 2c8 in flight are capped at `TWO_C8_MAX_CONCURRENT_REQUESTS` (default 8) for the whole process. The debug log no longer blocks the event loop.
- `list_orphan_symbols` and `get_navigation_tree` counted a canvas that could not be read (timeout, 5xx) as empty, so its symbols showed up as orphans and its links as missing. Only a 404 counts as no canvas now; other failures give `complete: false` and `unreadModels`. `describe_process_map` lists detail models whose breakdowns could not be read in `unreadBreakdownModels`.
- Writing a satellite no longer guesses the symbol type when 2c8 cannot be reached, and a failed read of the repository configuration is no longer kept as "no configuration" for the rest of the process. Only a 4xx answer falls back to the defaults.
- Naming patterns from the knowledge pack are compiled once. A pattern that is not a valid regular expression is reported once on stderr instead of letting every title pass in silence.
- A missing file under a document root reached through a symlink (such as `/var` on macOS) counted as outside the root. It is now reported as missing.
- `create_repository` no longer creates the default content's Status and Kategori fields. The API cannot set their alternatives, so the 2c8 UI showed them with only "Val 0". They are listed in `skipped`, to be added in the UI.
- The lists that `create_repository` adds have a title for each language of the repository and none for languages it does not have. They used to keep titles for two languages of the template that no repository has.

### Changed

- The title language check knows English business words (such as manager, sales, owner, contract and review), which tell wherever they stand in a title, also beside Swedish words. `in`, `per` and `via` no longer count as English, so Swedish titles that use them pass. The hint names the words it found.
- `main-process-map` keeps the management band narrow: administration of the management system itself (documents, incidents, risks, improvement, environment) is support, also when the source places it in management. The management band holds planning of the business and following it up.
- `find_symbol_usage` finds the models a symbol is in with one list query (`overrideResultContext: ["MODEL"]`) and reads only those, instead of reading the canvas of every model. In a repository of 28 models a role in four of them now takes 7 requests instead of about 30. If the server refuses the query, or gives no models for any symbol, every model is read as before; `foundBy` says which way was used.

- The client's last check before a write no longer looks for repository fields in the body. It uses a table of the write operations modelM8 calls, each with the place of its target repository (`src/api/write-operations.ts`), and refuses a write operation that is not in the table. `openapi-coverage.test.ts` fails when a write in `src/` has no row.
- HTTP mode is documented as one operator per process: every client shares the write lock, proposals and request cap, and processes cannot be load-balanced. The startup log says `stateScope=process`.
- `get_document_content` accepts `maxChars` from 1 to 200000. `propose_model_from_text` and `propose_model_from_document` accept at most 2000000 characters of text.
- The HTTP body limit is 2 MB by default (`MCP_HTTP_MAX_BODY_BYTES`), up from 100 kB, and a body that is too large or malformed gets a JSON-RPC error.
- `ProcessWriter`, `ProcessReader` and the proposal parser are split into one file per area under `src/domain/writer/`, `src/domain/reader/` and `src/domain/proposals/`, and models, canvases and symbols are read through `src/api/resources.ts`. The code moved unchanged and the exports stay the same.

## [5.0.0] - 2026-12-16

### Breaking

- With `TWO_C8_WRITE_DENY_REPOSITORY_NAMES` configured, locking now fails with `name_unknown` if neither 2c8 nor the caller provides a name. Set `TWO_C8_WRITE_ALLOW_UNKNOWN_REPOSITORY_NAME=true` only to restore the previous fallback. Explicit name and ID denials still apply.

### Workflow and verification changes

- Writes and lists — HTTP and stdio retain 20 proposals for up to 30 minutes per server process. Diagnostics declare removal gates. Type-filtered document lists with unread documents return `complete: false`, `status: "partial"`, `verifiedTotal` and `note` instead of `total`.
- Reviews — distinguish flow maps and groupings, expose `scopeChecked` and `reachabilityChecked`, bind coverage by model ID, suggest nearby titles, compare against the default language and warn about other model types.
- Recovery — failed model cleanup and incomplete repository setup return structured identifiers when known. Usage searches report `stoppedBy` on truncation.
- Document proposals — accept `documentText` as an alias for `text`, reject bare paths and URLs, and guide process selection and source checks in the MCP prompt.
- Duplicates — `find_duplicate_objects` finds roles, applications, document objects and MT document links that share a name in any language. `merge_duplicate_objects` and `merge_duplicate_documents` replace the duplicates by one kept id on every model and symbol.
- Coverage — `verify_process_coverage` accepts `failingOnly` to return only failing rows while `passCount`, `total` and `allPass` still count every row.
- Inventory — `npm run docs:counts` measures MCP registrations and OpenAPI matches, including HTTP methods supplied through constants.

### Fixed

- Scope checks exclude independent threeBand core peers. Coverage preserves totals on large registers and bounds work on title suggestions.
- Translation checks honor declared names containing Swedish letters. If the default language is unavailable, title and flag operations still work and report the missing comparison.
- A practice that describes work in running text, without listed steps, is a process: `process-or-activity` and `document-to-model` say so.

### Added

- Methodology topic `process-or-activity`: a part of a source with its own steps, roles or result is a process with a detail flow of its own, not one activity; parallel areas are not chained with invented business objects. Given when designing models, and part of `document-to-model`.
- `review_process_model` warns (`activity-looks-like-process`) about activities of a detail flow titled "Hantera …" / "Manage …" or named as another process model in the repository.

### Changed

- The advice to raise the level for steps without a result says that it never turns a part with its own steps into an activity.

## [4.2.0] - 2026-12-14

### Added

- `describe_model`: reads a model of any type: its symbols with type, surrounding box, layer and documents, and the connections between them. `describe_process` left an application or organisation model without a summary and repeated its content several times.

### Changed

- `find_models`, `find_symbol_usage`, `describe_role` and `describe_role_introduction` search models of every type, not only process and swimlane models. An application placed in an application model was reported as used nowhere. `find_models` takes `modelType` to list one kind; `describe_role` lists other models apart from the processes (`otherModels`), and `find_symbol_usage` reports `modelsInRepository` where it had `processModels`.
- A usage search scans up to 300 models, by default and at most (before: 80 by default, at most 200). Process and swimlane models are scanned first, and `verify_handoffs` scans only those.

## [4.1.0] - 2026-12-13

### Added

- `MODELM8_DEBUG_LOG`: opt-in file log of 2c8 requests, responses and connection errors (the API key header is never logged; the file can contain repository data)
- `create_symbol`: standalone write tool that creates a repository symbol without placing it on a model canvas (reuse-first; `forceCreate` to override); place it later with `reuse_symbol`
- `list_repository_items`: the whole list of one kind of thing in one call — objects of any type, process models, models or linked documents. Every page is read and checked against the server's total; the call fails rather than returning a partial list. Objects come with every description field they have (choices and references as text), their connections in all models and a summary of the fields; documents with all their types and columns.

### Changed

- The package declares JAIne 0.6.0 only. 0.3.0 to 0.5.0 are no longer declared or tested, as those releases lock an older modelM8. The tested 0.6.0 revision knows `list_repository_items` as a read tool, so it runs without write approval.

### Fixed

- `apply_model_proposal` is no longer registered when only deletes are enabled (`TWO_C8_ALLOW_DELETES=true` without `TWO_C8_ALLOW_WRITES`), where it could create models.
- `list_document_types` returns every type, not only the first ten.
- `find_symbol_usage` no longer reports a truncated scan just because the repository holds other kinds of model, which also made linking documents to a model's symbol refuse in such repositories. Process models after the first page of models are now found, and `describe_role` says when the search was incomplete.
- `find_models` without a query reads past the first page and counts only the models it lists.
- `link_documents_to_exclusive_model_symbol` looks at models of every type and refuses when the model list cannot be read to its end.
- `list_repository_items` counts swimlane models as processes, reads to the end when 2c8 gives no total, and does not call a document type missing while a document could not be read.
- `create_symbol` and the reuse of symbols compare titles in the requested language, so an existing symbol is found in a repository with several languages.
- The `MODELM8_DEBUG_LOG` file is readable only by the user, and the API key is masked if a response repeats it.

## [4.0.0] - 2026-12-13

### Breaking

- `create_repository` requires `languages`.
- Write tools refuse arguments they do not know instead of dropping them.
- `link_document` and `update_titles` fail when a call would do nothing or use only part of its arguments.

### Added

- `get_methodology overview-kinds`: three kinds of model (flow map, grouped overview, detail flow). The level is only depth; the kind says what the model answers and how it is built and reviewed.
- `review_process_model` takes `overviewKind` (`flow` or `grouping`). A grouped overview gets no scope check against detail models and fails with `grouping-has-flow` when it holds business objects or FLOW.

### Changed

- The method says outright that a process model always has business objects between its activities (`process`, `business-objects`, `ims-pilot`): activity-only chains are never valid, missing objects are not an accepted finding, and a process with none in its source is not a pilot candidate.

- Requests to 2c8 leave out `fields`, `sortBy` and `projection` values that the endpoint does not accept (for example `symbolType` on a vertex or `id` on a repository), which 2c8 answers with 400 and the agent can only report as a status. A result that is an object says what was left out (`ignoredQueryParameters`, `note`). The accepted names come from the OpenAPI spec (`scripts/openapi-query-limits.mjs` writes `src/api/query-limits.generated.ts`); `list_canvas_vertices` lists them in its description.

- POST, PUT and PATCH bodies are checked against the OpenAPI spec before the call: a top-level field that the endpoint does not accept (for example `locale` on a language) stops the request with `Invalid request body for <method> <path>: unknown field(s) …. Allowed top-level fields: …. Nothing was sent to 2c8.` instead of an opaque 400. Only top-level names are checked.

- `update_titles` takes `titles` keyed by language UUID only (not a locale code such as `en_US`, which 2c8 answered with a bare 400).

### Added

- `create_repository` takes `configuration` (UUID or template title) and `defaultContent` (default true). It adds description types, document types, layer types and queries with titles for the repository's languages, taken from the configuration's export data or the bundled standard-4.5 pack. Matrices and publish profiles are skipped.

- `review_process_model` reports untranslated titles as one finding; the objects and their ids are listed once, in `translations.untranslated`.
- `propose_model_from_text` and `propose_model_from_document` return a `proposalId`; `apply_model_proposal` takes it, so a proposal need not be typed out again.
- Write tools refuse arguments they do not know instead of dropping them. `apply_model_proposal` keeps `secondaryOutputs` and `activities` sent without a `chain`, refuses details for an activity the proposal does not have, and reports what it linked.
- `set_activity_performer`, `set_activity_used_by` and `set_activity_controls` accept a title instead of a symbol id.
- `link_document` and `update_titles` fail when a call would do nothing or use only part of its arguments.
- `run_ims_document_smoke` creates a missing document root and document type itself.

- `run_ims_document_smoke` starts the error of a failed precondition with "Nothing was written to 2c8." and names the tool that creates a missing type.

- `create_repository` requires `languages` and, in the same call, creates the description type Beskrivning/Description connected to every model and symbol type, then reads both back. The call fails if the repository is not complete.

- New activities `overview` and `writeControl`: rules for process maps, and for the write scope and deleting, are marked with them so that a client can leave them out of work that does not need them. The instructions every client gets are unchanged.

- `get_repository` is a basic `model` tool, and `ims-pilot` asks for the write lock only from clients that do not manage it.

- Document tools are basic tools for `documents` work, so a client that loads tools by activity has them from the start. `source-fidelity` is listed for `design` only; modelling gets it inside `document-to-model`.

- `review_process_model` reports titles that are missing or identical across the repository languages (`translations`, and a warning per title). Real proper names are declared with `unchangedTitles`. `list_untranslated_symbols` is a basic review tool.

- Activity marking for clients with little context: tools carry `_meta["modelm8/baseFor"]`, and `get_methodology` topic `activity-index` returns the server instructions in blocks marked by kind of 2c8 work, with the methodology topics and repository reads each kind needs. The server instructions themselves are unchanged.

- Windows x64 package (`modelm8-<version>-windows-x64.zip`): official Node.js `node.exe` (hash-locked, Authenticode-checked), `bin\modelm8.cmd`, a `launch` manifest entry for JAIne, a deterministic zip writer, a `windows-2025` CI job and a release job.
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

- A symbol read after a document link or a title change shows the new state; the reader no longer keeps symbols between calls.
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

- Docker image no longer defaults to `HOST=0.0.0.0`; document unauthenticated HTTP `/mcp` exposure
- Replace tenant-specific host in API gap docs with a generic example URL

## [3.0.0] - 2026-12-03

### Removed

- **Breaking:** the 2c8 Lite draft flow. `accept_draft_model` is gone, and `create_process_model` always creates the model in the locked target repository. Drafts are models a 2c8 Lite user creates outside ordinary repositories; modelM8 does not use them.
- **Breaking:** `TWO_C8_WRITE_MODE`. Unset or `direct` is accepted and ignored; `draft` or any other value stops the server with a message saying to remove the variable.

### Added

- Read tools (always on): `list_canvas_vertices`, `get_canvas_vertex`, `list_timestamps`, `get_timestamp`, `list_configuration_templates`, `get_configuration_template`, `list_model_contexts`, `get_model_context`, `get_document_type`, `get_document_root`, `get_description_type`, `check_relation_script`.
- Write tools (`TWO_C8_ALLOW_WRITES`): `update_repository` (name), `update_document_type`, `update_document_root`, `update_description_type`, `create_relation`, `update_relation`, `create_model_context`, `update_model_context`. There are no tools to create or change matrices: the 2c8 UI (MT 2026.1-u4) cannot read matrices written through the API and drops their titles and relations when saved.
- Delete tools (`TWO_C8_ALLOW_DELETES`): `delete_relation`, `delete_matrix`, `delete_model_context`, `delete_document_type`, `delete_document_root`, `delete_description_type`.
- `delete_repository`, registered only with the new `TWO_C8_ALLOW_REPOSITORY_DELETE=true` (and `TWO_C8_ALLOW_DELETES`). It needs a lock on that repository and its exact name, refuses templates and the draft repository, and releases the lock afterwards.
- Guards for backend behaviour: relation scripts that do not compile are refused before saving; unknown models or versions in a model context are refused (the backend drops them silently); contexts of other repositories, which the backend also lists, are filtered out and cannot be read or deleted through another repository.
- `get_write_scope` also answers `config` (`writeMode` — always `direct` —, `writeModeSource` `env`/`default`, `allowWrites`, `allowDeletes`, `allowRepositoryDelete`, `requireLockBeforeWrite`, `unlockMode`) and `instance` (`instanceId`, created once per process, `startedAt`, `modelm8Version`). Values come from the loaded configuration and contain no URL, key or phrase, so a client such as JAIne can record and recheck the write mode and notice a restart.
- `src/openapi-coverage.test.ts` checks every 2c8 call against `docs/dev/openapi-operations.txt` (regenerate with `scripts/openapi-operations.mjs`); the one call outside the spec is listed with its reason.
- `docs/dev/API-ALIGNMENT-PLAN.md`; `docs/dev/API-GAP-ANALYSIS.md` updated.

### Changed

- The write scope refuses every mutating call to the 2c8 Lite draft repository, locked or not.
- Relation script checks and executing queries, lists, matrices and relations (`POST …/check`, `POST …/execute`) pass the write scope like document resolution, since they only read. Before, the `execute_*` tools were blocked whenever writes were on and no repository, or another one, was locked.

### Fixed

- `get_relation_script` asks for `text/plain`; it failed with HTTP 406 before.
- `execute_matrix` sends the required `language` (new `languageId`, default the repository's default language); it failed with HTTP 400 without a body.

## [2.0.5] - 2026-12-01

### Added

- The package compatibility manifest includes the JAIne 0.5.0 candidate revision.
  The server and its tools are unchanged from 2.0.4.

### Changed

- The bundled `cross-spawn` dependency is updated from 7.0.6 to 7.1.2. Its changes harden
  argument escaping on Windows.

## [2.0.4] - 2026-12-01

### Added

- The package compatibility manifest includes the JAIne 0.4.0 candidate revision.
  The server and its tools are unchanged from 2.0.3.

### Changed

- The JAIne compatibility test runs a revision's check for the agent beside modelM8 when
  it has one, and its distribution verification otherwise.

## [2.0.3] - 2026-11-30

### Added

- Read-only MCP diagnostic capability resource reports the package version, CLI diagnostic
  support and 2c8 API redirect policy without contacting the backend. Its declarations do
  not authenticate the server or enable JAIne's 2c8 doctor check.

### Fixed

- Resolving documents, a read-only `POST`, no longer requires a write-scope lock. Only the exact
  document resolve path with plain path segments is exempt; all mutating calls remain gated.

## [2.0.2] - 2026-11-29

### Added

- The package compatibility manifest includes the JAIne 0.3.3 candidate revision.

### Fixed

- Process reviews use explicit responsibility edges when checking activity performers and role branches.
- Process-map bridge validation requires shared symbol UUIDs in the overview and both detail models;
  matching titles alone are not sufficient.

### Changed

- Added synthetic packaged STDIO tests for write-scope enforcement and bridge identity. These tests
  do not verify real 2c8 backend semantics or writes through JAIne.

## [2.0.1] - 2026-11-29

### Added

- The release workflow builds and verifies macOS ARM64 and Linux x86_64 packages and checksums.
- The package compatibility manifest includes the tested JAIne 0.3.2 candidate revision.

### Security

- Authenticated 2c8 requests reject HTTP 3xx instead of forwarding the API key through redirects.
  Configure the final backend URL. Redirect URLs and response bodies are omitted from errors.
  For writes, the origin may already have applied the change; verify before retrying.
- 2c8 errors omit backend response bodies and raw transport details.
- Document-fetch errors omit URL, DNS, transport and parser details. Successful content sources
  and document metadata may still contain links.
- A failed cancellation after a document exceeds its byte limit is reported without raw details.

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

[Unreleased]: https://github.com/janolss/modelM8/compare/v5.0.0...HEAD
[5.0.0]: https://github.com/janolss/modelM8/compare/v4.2.0...v5.0.0
[4.2.0]: https://github.com/janolss/modelM8/compare/v4.1.0...v4.2.0
[4.1.0]: https://github.com/janolss/modelM8/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/janolss/modelM8/compare/v3.0.0...v4.0.0
[1.3.1]: https://github.com/janolss/modelM8/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/janolss/modelM8/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
[1.1.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
[1.0.0]: https://github.com/janolss/modelM8/releases/tag/v1.2.0
