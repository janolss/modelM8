# Quality gates

Use these after every model and before closing an area / IMS.

| Source evidence | Build | Review with `review_process_model` |
|---|---|---|
| Steps within one process | Activities and business objects (BOs) | Omit `overviewKind` |
| Handover between processes | Flow map with the same BO UUIDs as the details | `overviewKind: "flow"` and ordered `detailModelIds` |
| Related areas without a handover | `threeBand` with process IDs in the relevant bands, no BO or FLOW | `overviewKind: "grouping"` and verify breakdowns separately. No detail I/O comparison. |

`layoutMode` controls layout checks. A `threeBand` review without `overviewKind` warns. A grouping with BO or FLOW can fail with `grouping-has-flow`.

For a mixed `threeBand` map include only processes connected to the FLOW spine in the scope comparison. Check independent core peers through their breakdowns. For a flow map pass the same ordered `detailModelIds` to `describe_process_map` and `review_process_model`. Check `scopeChecks[].detailModelId` for the comparisons performed, require `scopeChecked: true` and `scopeOk: true`, and inspect `scopeViolations`. Missing or empty IDs yield `scopeChecked: false` and `scopeOk: null`. An explicit flow review without IDs fails.

## Always after a write

1. `describe_process` or `describe_process_map`  
2. **`review_process_model`** — fix errors and address warnings (including performer findings and layout)
3. Re-run review until OK or a logged exception  
4. **Activity descriptions** (detail models): if source material gives purpose/why/considerations → `update_symbol_description` per `activity.descriptionGuidance` (complement the canvas; no guessing). Otherwise leave empty.

Activity performer checks require an explicit RACI_RESPONSIBLE edge between a performer and an activity; other RACI relations and inferred role associations do not count. Missing performers and performer vertices without a RACI_RESPONSIBLE edge are warnings, so `ok: true` alone does not mean that no warnings remain. Review checks the canvas, not source fidelity or whether the chosen performer is correct.

## Translations

1. Use `update_titles` with real target-language text. `confirm_translations` changes flags only. Its `data.identicalTitles` counts unchanged copies among scanned symbols, included model titles and edge labels. A null count means no comparison was available.
2. Run `list_untranslated_symbols({repositoryId, languageId: secondaryId})`. The repository default is the comparison language unless overridden by `compareLanguageId`. Inspect identical copies and list intentional proper names in `unchangedTitles`.
3. Check `review_process_model` → `translations` for model titles and edge labels. Check document URLs separately with `verify_document_links` across all languages.

If the default language lookup fails, both tools report `data.comparisonUnavailable: true`. Missing titles and confirmation flags can still be checked. Confirmation still updates flags but returns `identicalTitles: null`. Retry the comparison with an explicit `compareLanguageId` in `list_untranslated_symbols` before signing off.

## Navigation

- `link_breakdown` immediately after creating a detail/overview under a parent  
- `get_navigation_tree(rootModelId)` — `missingUpwardLinks` should be empty  
- `get_breakdowns` applies to **detail models**, not L0

## Handoffs and coverage

- `verify_handoffs` — same BO UUID on producer and consumer (`handoffs[]`, `contract[]`, and/or `autoDiscover.modelIds`). Title resolve requires an **exact** match (no first-search-hit fallback).  
- `list_orphan_symbols` — canvas orphans (e.g. `titlePrefix: "ZZ_"`) before close-out  
- Q4 — run `verify_process_coverage({repositoryId, expected, rootModelId})`. For a long register add `failingOnly: true`: only failing rows are returned, while `passCount`, `total` and `allPass` still count every row. A row's `modelId` takes precedence over names and survives renames. Otherwise check `matches[].modelType` for ambiguous titles. On misses, `nearest` suggests titles when search text is present. Suggestions never count as matches. Require `data.reachabilityChecked` and `data.rows[].reachableFromRoot`. Without the root, reachability is unchecked even after a separate navigation call.

For large registers, `nearest` is optional. The server limits title suggestions to at most ten unmatched rows per request and drops suggestions before shortening the list of results. `data.nearestOmitted` counts rows without suggestions because of these limits. If `data.rowsOmitted` is present, repeat the check in smaller batches for the remaining rows. Totals and pass status cover the entire register.

## Duplicates

- **`find_duplicate_objects`** — final check. Reports roles, applications and document objects (`objectTypes` can name others) and MT document links that have the **same name in any language** (case, spacing and a trailing full stop ignored). A pair that matches in Swedish but not in English is reported too. Each group lists the titles per language, where each member is placed, and a suggested object to keep. `ok: false` while any group exists.
- **`merge_duplicate_objects`** — the kept symbol replaces every duplicate on every model (each vertex is recreated with the kept symbol, same place and edges) and documents on a duplicate are attached to the kept symbol. Only objects of one type are merged. It refuses before any change if a vertex has breakdowns or a model cannot be read. A model that already showed the kept object now shows it twice.
- **`merge_duplicate_documents`** — every symbol that has a duplicate MT document gets the kept document instead.
- Both merges take `dryRun: true`, which changes nothing and lists the vertices, documents or symbols that would change. They are not transactional: the answer always lists `replaced` (or `changed`), `skipped` and `failed`, with the step that failed, also when attaching documents or deleting the duplicates fails after vertices were replaced. Run the same call again after a failure; a vertex that changed since the scan (already replaced, now another symbol) is skipped, and one that has gained breakdowns fails without change.
- `deleteDuplicates: true` deletes the duplicates afterwards when nothing failed; it needs `TWO_C8_ALLOW_DELETES=true`. Without it the duplicates remain, placed nowhere.
- Check `sharedNames` before merging: a shared name is not proof of the same meaning. Run the check again after merging until `ok: true`.

## Document links

- **`verify_document_links`** — after mass `link_document` / Q3–Q5: resolved links must be absolute `https://` or `file:///…`  
- **Omit `languageId`** to check **all** repo languages (default). Passing only the default language misses empty secondary-language URLs.  
- Flags bare relative / invalid `file://` / `missing-link` **per language**, and by default missing roots when documents exist (roots needed for later UI matching)  
- Optional `checkFileExists` for local `file:///` probes, only under the repository's document roots and `TWO_C8_DOCUMENT_READ_ROOTS`, the directories `get_document_content` may read. Links elsewhere are listed in `outsideAllowedRoots` and not checked  
- Fix: `create_document_root` → `link_document(documentRootKey, relativePath, titles: { … })` (same absolute URL on every language) → user matches roots in 2c8 UI

## Area / IMS

| Gate | Requirement |
|---|---|
| Model | Review OK |
| Area | Flow scope checked and OK or grouping verified, breakdowns, area handoffs, translations, `verify_document_links` |
| Whole | Navigation tree, coverage, all handoffs, document links, no duplicates (`find_duplicate_objects` ok), final report |

See also plan template Q1–Q5 in [templates/Create-2c8-IMS-Plan-Template.md](../templates/Create-2c8-IMS-Plan-Template.md).
