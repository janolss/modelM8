# Consume processes

## When

Understand an existing process in 2c8: flow, roles, documents, breakdowns.

## Prerequisites

- modelM8 connected
- `repositoryId` known (`list_repositories`)

## Agent prompt

See [examples/prompts/consume.md](../../examples/prompts/consume.md)  
MCP prompt: `consume_process`

## Steps

1. (Optional) `get_methodology(topic: "process")`
2. For title lookup use `find_models` and check ID and `modelType`. Filter by `PROCESS_MODEL` or `SWIMLANE_MODEL` for a single type. For other types use `describe_model`. Both process description tools put a warning first on a non-process model and still return the description.
3. **`describe_process`** — primary answer (`summaryText`, activities, decisions)
4. As needed: `get_breakdowns` (on **detail**), `get_navigation_tree`, `get_process_flow`, `resolve_symbols`
5. Roles: `describe_role` / `describe_role_introduction` — separate RACI from HR intro

## Lists and counts

Use `list_repository_items({repositoryId, kind: "processer"})` for a process inventory. Searches return pages or matches. Before drawing conclusions check `complete`, `unreadDocuments` and `shortened`. All rows may be present while some details are unreadable or shortened.

With a document type filter and unread documents, expect `complete: false`, `status: "partial"`, `verifiedTotal` and `note` instead of `total`. Report uncertainty even with zero verified matches. For example, “Inga verifierade träffar. Ett dokument kunde inte läsas och kan tillhöra typen.”

## Definition of done

- Purpose, steps with owner + system, I/O, and open questions are stated
- No invented RACI or document links

## Common mistakes

| Symptom | Action |
|---|---|
| Empty `get_breakdowns` on overview | Expected — use `get_navigation_tree` or ask the detail model |
| “Who does X?” without RACI | Say the performer is missing; do not invent one |
