import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";

export function registerMethodologyPrompts(server: McpServer): void {
  server.registerPrompt(
    "consume_process",
    {
      description:
        "Workflow to understand an existing 2c8 process model (flow, roles, documents, breakdowns).",
      argsSchema: {
        repositoryId: z.string(),
        modelId: z.string().optional(),
        titleQuery: z.string().optional(),
      },
    },
    ({ repositoryId, modelId, titleQuery }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Follow this order strictly:",
              "1) get_methodology topic=process (optional context)",
              modelId
                ? `2) describe_process for repositoryId=${repositoryId} modelId=${modelId}`
                : `2) find_models for repositoryId=${repositoryId}${titleQuery ? ` query=${titleQuery}` : ""} then check modelType and ID. Use describe_model for other types, describe_process for process or swimlane`,
              "3) Use summaryText / activities from describe_process as the primary answer",
              "4) Only if needed: get_breakdowns, get_process_flow, resolve_symbols",
              "5) Answer in Swedish: purpose, steps with responsible + systems, inputs/outputs, open questions.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "text_to_process_model",
    {
      description: "Workflow for text-to-model / talk-to-model creating a process in 2c8.",
      argsSchema: {
        repositoryId: z.string(),
        languageId: z.string(),
        processDescription: z.string(),
      },
    },
    ({ repositoryId, languageId, processDescription }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Create/update a 2c8 process from the description below.",
              "Order:",
              "1) get_methodology (process, activity, naming, reuse-first) + list_allowed_types",
              "2) propose_model_from_text — chain BO↔activity↔vägval, branches Ja/Nej. Prefixed: Vägval: … / Ja: … / Nej: …",
              "3) Review BOs: value/artefacts, NOT status echoes. Rewrite failing namingChecks.",
              '4) ANY choice/gateway: call resolve_branching_object_type — exclusive → objectType "or" (Regel Eller). NEVER create gateway or join.',
              "5) search_symbols objectType=or (vägval/decision aliases). Titles are questions, not 'vägval'.",
              "6) validate_against_methodology; fix titles if needed",
              "7) apply_model_proposal using proposalId. On failure inspect structuredContent.createdModelId and canvas before retrying.",
              "8) describe_process — expect decisions[]",
              "9) Gaps: create_canvas_edge(label=Ja|Nej) / set_activity_performer",
              "10) review_process_model — REQUIRED before done. Fix all errors (BO in/out, performers, layout spaghetti/alignment/spacing). Re-run until ok or only acceptable infos.",
              "",
              `repositoryId=${repositoryId}`,
              `languageId=${languageId}`,
              "",
              "Description:",
              processDescription,
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "describe_role_onboarding",
    {
      description:
        "Workflow: which processes/activities a role needs (e.g. new Däckmontör) plus onboarding checklist content.",
      argsSchema: {
        repositoryId: z.string(),
        roleTitle: z.string(),
      },
    },
    ({ repositoryId, roleTitle }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Describe onboarding / required processes for role "${roleTitle}".`,
              "Order:",
              `1) describe_role_introduction repositoryId=${repositoryId} titleQuery=${roleTitle}`,
              "2) Present layers separately: operationalCompetence (RACI) vs formalIntroduction (HR CONTROLS) vs supportContext (hints only)",
              "3) get_document_content on formalIntroduction.controllingDocuments (search_documents if id missing)",
              "4) Answer in Swedish: role-specific process skills vs formal HR introduction checklist.",
              "Do NOT invent role→checklist CONTROLS or RACI ownership — keep sources labeled as returned.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "create_process_map_overview",
    {
      description:
        "Choose a flow map (overviewKind flow with detailModelIds) or a grouped overview (overviewKind grouping without BO or FLOW).",
      argsSchema: {
        repositoryId: z.string(),
        languageId: z.string(),
        title: z.string(),
        description: z.string().optional().describe("Optional narrative of how processes connect"),
      },
    },
    ({ repositoryId, languageId, title, description }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Create process map / overview titled "${title}".`,
              "First read get_methodology overview-kinds. For a grouping use threeBand with process IDs only, no BO or FLOW. Check breakdowns and review_process_model with overviewKind grouping, then stop.",
              "Flow map only: each overview process must show the SAME inputs/outputs as its detail model (same symbol UUIDs). Never invent overview BOs.",
              "Order:",
              "1) get_methodology topic=process-map and topic=breakdowns",
              "2) For each detail model: get_detail_process_scope — note inputs/outputs/symbolIds",
              "3) create_process_map({ title, detailModelIds: […ordered detail UUIDs…] }) — server builds BO↔process from those scopes",
              "   (Alternative: propose_process_map_from_models then create_process_map with the same detailModelIds)",
              "4) describe_process_map(detailModelIds) — require scopeChecked and scopeOk, inspect scopeChecks and scopeViolations",
              "5) review_process_model(overviewKind=flow, detailModelIds) — REQUIRED before done (scope + layout)",
              "6) If scope/layout fails: fix DETAIL models / rebuild — do not invent a map-only BO",
              "Do NOT place activities on the overview. Do NOT invent different input/output titles than get_detail_process_scope.",
              "Never stack symbols on the same coordinates.",
              "",
              `repositoryId=${repositoryId}`,
              `languageId=${languageId}`,
              description ? `Context:\n${description}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "document_to_process_model",
    {
      description: "Workflow for document-to-model extraction into a 2c8 process.",
      argsSchema: {
        repositoryId: z.string(),
        languageId: z.string(),
        documentText: z.string(),
        sourceUrl: z.string().optional(),
      },
    },
    ({ repositoryId, languageId, documentText, sourceUrl }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Identify the processes described by the source.",
              "Order:",
              "1) get_methodology(document-to-model). Read each source to the end. Use get_methodology(process-or-activity) to decide how many processes it describes, including work in prose. Record source location and model kind for each. Check the register for differences.",
              "2) If docs share a base URL/folder: list_document_roots → create_document_root if missing; plan relative paths",
              "3) propose_model_from_document once per detail flow with extracted contents in text or documentText. A URL or path alone is insufficient.",
              "4) Present the proposal; rewrite business objects that are status echoes of activities into value/artefact titles",
              "5) search_symbols + validate_against_methodology (BOs: pass previousActivityTitle)",
              "6) apply_model_proposal with proposalId when approved. On failure inspect structuredContent.createdModelId and canvas before retrying.",
              "7) link_document(documentRootKey, relativePath, titles for ALL languages) → same full absolute URL per language; verify_document_links (omit languageId); user matches roots in 2c8 UI after mass create",
              "8) For each applied proposal run review_process_model, inspect warnings and check steps, roles and results against the source. Fix and repeat.",
              "9) For an overview use overview-kinds. Choose flow with ordered detailModelIds for handovers or grouping without BO or FLOW. Review with the chosen overviewKind and verify breakdowns.",
              "",
              `repositoryId=${repositoryId}`,
              `languageId=${languageId}`,
              sourceUrl ? `sourceUrl=${sourceUrl}` : "",
              "",
              "Document text:",
              documentText,
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    }),
  );
}
