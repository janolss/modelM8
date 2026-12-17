# Document-to-model

## When

You have a practice, procedure, or similar text and want to extract a process model into 2c8.

## Prerequisites

- Writes on
- `repositoryId` + `languageId`
- Confirm and lock the target with `lock_write_repository` before mutations (or use the default auto-lock after creating a repository).
- Document text available (pasted, a file the agent can read, or via `get_document_content` if the document already exists in 2c8). For `file://` extraction, the path must be under a repository document root or `TWO_C8_DOCUMENT_READ_ROOTS`; private/loopback `http(s)` URLs are blocked.

## Agent prompt

[examples/prompts/document-to-model.md](../../examples/prompts/document-to-model.md)  
MCP prompt: `document_to_process_model`

## Steps

1. Start with `get_methodology(topic="document-to-model")`. Read every source to the end. Use `process-or-activity` to identify separate processes even in prose. Record the source location and model kind for each. Reconcile differences with the register. Consult `get_methodology` — `process`, `activity` (`descriptionGuidance`), `documents-on-process`, `document-roots`, `naming`, `reuse-first`
2. If source documents share a base URL/folder: `list_document_roots` → propose/create a root with `create_document_root` (`key` + `value`)
3. Call `propose_model_from_document` once per detail flow. Supply document contents in `text` (alias `documentText`, also the prompt argument), at most 2000000 characters. Over HTTP the whole request must also fit `MCP_HTTP_MAX_BODY_BYTES` (default 2000000 bytes; a larger body gets HTTP 413), so raise that limit for long documents. A bare path or URL is rejected. Extract the text first. `sourceUrl` is metadata.
4. Present the proposal; rewrite status-like BOs into value/artefact titles
5. `search_symbols` + `validate_against_methodology`
6. After approval, pass [the proposal ID](../getting-started.md#proposal-lifetime) to `apply_model_proposal` and check `data.businessObjectCount > 0`. Inspect [recovery details](../troubleshooting.md#modelling) before retrying.
7. `link_document` where possible (`documentRootKey` + `relativePath` + `titles` for **all** languages → same full absolute URL on each; or absolute `languages.*.content` per language; symbol link `{ id, source: mt.documents }`). Remind user to match roots in 2c8 UI after mass create. Then `verify_document_links` without `languageId`.
8. `describe_process` + **`review_process_model`** → fix → repeat
9. Activity descriptions from the source: `update_symbol_description` — purpose/why/considerations that **complement** the canvas; do not repeat RACI/documents/BOs. Not in the source → do not write. See `activity.descriptionGuidance`.
10. `update_titles` / `confirm_translations` for the secondary language
11. Choose [flow or grouping](../quality-gates.md) from the handovers in the sources. Link each child with `link_breakdown`. Finish every applied proposal with `review_process_model` and a source check. Inspect `activity-looks-like-process` even with `ok: true`. If `model-titles-unchecked` appears, repeat the comparison when titles are readable.

## Definition of done

- Review OK
- Traceability to source documents (at least in the model description; activity descriptions when the source supports it)
- No invented steps **or** invented activity descriptions (log assumptions)

## Common mistakes

| Symptom | Action |
|---|---|
| `Document type must be provided` | Set `type: "URL"` or `"file"`; optionally `create_document_type` |
| Process-wide doc on every activity | Move to the process symbol |
| EMF/images hard to parse | Ask for PNG/SVG or text excerpts |
