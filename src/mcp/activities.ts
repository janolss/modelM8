/**
 * The kinds of 2c8 work that methodology, server instructions and tools are marked with.
 * A client that runs a long job says which kinds it is doing and gets what they need; how
 * its job is divided into phases is the client's business.
 */
export const ACTIVITIES = {
  explore: "Read and understand a repository.",
  design: "Design models from sources, before anything is written.",
  model: "Create and change models.",
  documents: "Link documents to models and symbols.",
  review: "Check and verify what was built.",
  scoped: "Build one approved model while leaving every other model untouched.",
  overview: "Build process maps over several models.",
  writeControl: "Set the write scope and delete, for a client that does not manage these itself.",
} as const;

export type Activity = keyof typeof ACTIVITIES;

/** The `_meta` key on a tool: the activities it is a basic tool for. Others load on demand. */
export const BASE_FOR_META = "modelm8/baseFor";

const BASE_TOOLS: Record<Activity, string[]> = {
  explore: [
    "describe_model",
    "list_repository_items",
    "list_repositories",
    "get_repository",
    "find_models",
    "list_languages",
    "list_document_roots",
    "list_document_types",
    "list_description_types",
  ],
  design: ["get_methodology"],
  model: [
    "get_methodology",
    "get_repository",
    "find_models",
    "list_languages",
    "search_symbols",
    "propose_model_from_text",
    "get_write_scope",
    "lock_write_repository",
    "create_process_model",
    "apply_model_proposal",
    "update_titles",
    "set_step_io",
  ],
  documents: [
    "run_ims_document_smoke",
    "link_documents_to_exclusive_model_symbol",
    "link_document",
    "get_object_documents",
    "verify_document_links",
    "create_document_root",
    "create_document_type",
    "create_document_list",
    "list_document_roots",
    "list_document_types",
    "list_description_types",
  ],
  review: [
    "find_models",
    "describe_process",
    "get_process_flow",
    "list_canvas_vertices",
    "review_process_model",
    "list_untranslated_symbols",
  ],
  scoped: [],
  overview: [],
  writeControl: [],
};

/** Methodology topics a client should give the agent before doing an activity. */
export const ACTIVITY_METHODS: Array<{ topic: string; activities: Activity[] }> = [
  // For modelling it is already a part of document-to-model; listed once, sent once.
  { topic: "source-fidelity", activities: ["design"] },
  { topic: "process-or-activity", activities: ["design"] },
  { topic: "document-to-model", activities: ["model"] },
  { topic: "ims-pilot", activities: ["scoped"] },
];

/** Reads about the target repository worth doing before an activity. */
export const REPOSITORY_READS: Partial<Record<Activity, string[]>> = {
  explore: [
    "list_languages",
    "list_document_roots",
    "list_document_types",
    "list_description_types",
  ],
  model: ["list_languages", "list_document_roots", "list_document_types", "list_description_types"],
};

export function baseFor(tool: string): Activity[] {
  return (Object.keys(BASE_TOOLS) as Activity[]).filter((activity) =>
    BASE_TOOLS[activity].includes(tool),
  );
}

export const BASE_TOOL_NAMES = [...new Set(Object.values(BASE_TOOLS).flat())];
