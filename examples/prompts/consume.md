# Prompt: consume process

```
Use modelM8 (2c8 MCP).

Repo: <repositoryId or name>
Model: <title or modelId>
Language: <languageId if relevant>

1. find_models → check ID and modelType (PROCESS_MODEL or SWIMLANE_MODEL). For other types use describe_model. For lists use list_repository_items and report partial results.
2. describe_process (or describe_process_map for an overview)
3. Summarise flow, roles (RACI), documents, and decisions/branching
4. If I ask about a role: describe_role / describe_role_introduction
Do not create or change anything.
```
