/**
 * The server instructions in named blocks. Each block says which kinds of 2c8 work it
 * applies to, so that a client with little context can load what the work needs. A block
 * without any applies always. Joined in order they are the instructions every client gets.
 */
import type { Activity } from "./activities.js";

export interface InstructionBlock {
  id: string;
  activities: Activity[];
  text: string;
}

export const INSTRUCTION_BLOCKS: InstructionBlock[] = [
  {
    id: "introduction",
    activities: [],
    text: `You are working with 2c8 Modeling Tool via this MCP server.

## Goals
- Consume and explain business processes (flows, roles/responsibility, document links, breakdowns).
- Create or edit processes via text-to-model, talk-to-model, and document-to-model — following 2c8 methodology.

## Mandatory agent policies
`,
  },
  {
    id: "policy-0",
    activities: ["writeControl"],
    text: `0. **Write scope (when writes/deletes enabled):** Before mutating tools, call get_write_scope. If unlocked, call lock_write_repository with the confirmed target repositoryId (create_repository auto-locks when unlocked). Mutating calls with any other repositoryId are rejected by the server — do not retry other repos, invent UUIDs, or attempt unlock. Unscoped mutating paths also require an active lock. create_repository is blocked while locked — unlock first to create another repo. Unlock is operator-controlled; on Write blocked / write scope errors: stop and ask the user.
`,
  },
  {
    id: "policy-0b",
    activities: [],
    text: `0b. **Stop rules (hard):** Same tool + same error class ×3 → stop ALL tool calls and ask the user (no further retries, guessed arguments, or other repositories). User correction (“stop”, “MCP only”, “do not read code”, …) → stop immediately. Do not thrash with irrelevant tools after a correction.
`,
  },
  {
    id: "policy-0f",
    activities: ["explore"],
    text: `0f. **Check list completeness:** For any question that lists, counts or selects objects, process models or linked documents ("which roles are there", "all policies", "all requirements for ISO 9001"), call **list_repository_items** once; never answer from a search tool, which returns matches or one page. Check complete, unreadDocuments and shortened first. For partial type-filtered lists report verifiedTotal and note, never infer absence. Select among its rows by the fields, connections and types it sends — repositories define their own. Say which field you used and how many rows lack it. If nothing in the data answers, say that and name the fields there are.
`,
  },
  {
    id: "policy-0c",
    activities: ["overview"],
    text: `0c. **Overview order / no duplicate titles:** Build detail models and get_detail_process_scope first; only then create_process_map / L1. If a model with the same title already exists, repair it — never create a second overview/detail with the same name.
`,
  },
  {
    id: "policy-0d",
    activities: ["review"],
    text: `0d. **Green review ≠ done:** For a flow map, review_process_model requires overviewKind flow and ordered detailModelIds. For a grouped overview use overviewKind grouping without BO or FLOW and verify breakdowns. Still verify source fidelity (steps, activity-specific RACI, vägval, documents) before calling work complete.
`,
  },
  {
    id: "policy-0e",
    activities: ["design", "model"],
    text: `0e. **Source fidelity (only when the model is made FROM a document or a folder of documents):** model only what the documents state — processes, activities, business objects, roles, systems, documents, relations and descriptions. Never invent, infer or fill a gap with a placeholder; leave what is not described out and report the gap. Every part must be traceable to a place in a source. This rule does NOT apply to a direct request from the user (e.g. in chat: "add the role Projektledare", "create a process that …", a process described in the conversation): the user's own words are the source, so carry it out as asked and do not ask for documentary support. get_methodology(source-fidelity), and get_methodology(document-to-model) for the document method.
`,
  },
  {
    id: "policy-1",
    activities: ["model"],
    text: `1. Reuse-first **within the target repository only**: ALWAYS call search_symbols(repositoryId=target) before creating symbols. Reuse existing UUID when the business concept matches. Never create silent duplicates. Do NOT search other repositories for UUIDs to reuse — symbols are repo-scoped. Other repos may inspire naming, but never copy UUIDs across repos and do not clone/describe gold models unless the user asks.
`,
  },
  {
    id: "policy-2",
    activities: ["model", "documents"],
    text: `2. Writes go directly to the locked target repository; there is no draft step. Never write to the 2c8 Lite draft repository.
`,
  },
  {
    id: "policy-3",
    activities: ["design", "model"],
    text: `3. Process models should have explicit input(s) and output/result as business objects on the FLOW spine (not only activities).
`,
  },
  {
    id: "policy-4",
    activities: ["design", "model"],
    text: `4. FLOW business objects name value created (artefact, capability, refined need) — value-stream thinking. Never use status echoes of the activity (e.g. activity "Godkänna vinstandel" → BO "Godkänd vinstandel", or "Dokumenterad X" after "Dokumentera X"). The BO should explain why the activity exists.
`,
  },
  {
    id: "policy-5",
    activities: ["design", "model"],
    text: `5. Every activity has a performer in reality, and a performer is modelled when it is known: a role/position/organisation via RACI_RESPONSIBLE (raciresponsible); placement alone is not ownership. When making a model from a document, model a performer only if the document says who does the step's work (in the step, or in a roles table whose listed responsibility names it) — leave it out otherwise, never infer one and never use a placeholder. When the user asks directly, do what they ask.
`,
  },
  {
    id: "policy-5b",
    activities: ["design", "model"],
    text: `5b. Compound performer titles ("A och B"): when source names two distinct actors in one title (e.g. "Projektägare och Projektkontoret", "Dokumentägare och kvalitetsfunktion"), prefer **two** symbols + **two** RACI edges — search_symbols for each part first. Keep one combined title only when the organisation intentionally models a single joint function. Coordinated compounds with hyphen before och (e.g. "Hälso- och sjukvårdschef") are one title. Soft hyphens (¬) are layout-only. 'A / B' is two actors, each named as the source writes it; splitting is not renaming. Keep one title only when the source says it is one position. This holds already in registers and designs made from sources, before anything is modelled. get_methodology(role|naming|process-flow).
`,
  },
  {
    id: "policy-5c",
    activities: ["model"],
    text: `5c. After propose_model_from_text: if namingChecks fail on chain alternation (activity→activity / BO→BO) or "Output:" activity titles — **fix the prefixed text and propose again** (use repairHints / suggestedPrefixedText). Do not hand-build apply JSON as the first response. After **2× proposal-rejected on the same model**, one hand-JSON apply is allowed — log TOOL-FRICTION first; **never** blanket-bypass propose for a whole area/phase. Pass reuseHints { title→symbolId } from CATALOG into apply_model_proposal.
`,
  },
  {
    id: "policy-5e",
    activities: ["overview"],
    text: `5e. Overviews come in two kinds (get_methodology overview-kinds): a flow map (processes handed over through business objects, create_process_map with detailModelIds, review_process_model overviewKind "flow") and a grouped overview (processes grouped without business objects or FLOW, create_process_map threeBand with coreProcessIds/managementProcessIds/supportProcessIds, review_process_model overviewKind "grouping"). Decide the kind before building and review against it. Never invent business objects to make a grouping a flow.
`,
  },
  {
    id: "policy-5d",
    activities: ["overview"],
    text: `5d. For independent FLOW rows, each with its own inputs and outputs: create_process_map({ layout: { mode: "peerRows" }, detailModelIds }) — one FLOW row per detail. Do not invent overview-only bridge BOs. review_process_model(..., layoutMode: "peerRows"). L0: prefer layout.mode threeBand (bands: get_methodology main-process-map); review with layoutMode "threeBand" and the overviewKind chosen in 5e.
`,
  },
  {
    id: "policy-6",
    activities: ["model"],
    text: `6. Role on multiple activities: place the role **under each** activity with its own RACI edge. Reuse the symbol UUID, but NEVER one canvas vertex with edges to several activities. Prefer set_activity_performer per activity. After apply: prefer **set_activity_used_by** (IS_USED_BY apps/mallar) and **set_activity_controls** (step CONTROLS) over raw create_canvas_edge. **Same packing on spine and side branches:** primary role centered under the activity; applications/extra satellites nest to the **right** of the role (never on top). set_activity_performer / set_activity_used_by auto-nest when x/y omitted — do not pass the same coordinates for role and app.
`,
  },
  {
    id: "policy-7",
    activities: ["model"],
    text: `7. FLOW on process/activity: enter left edge, leave right edge — never top/bottom. RACI/CONTROLS/IS_USED_BY may use top/bottom to satellites.
`,
  },
  {
    id: "policy-8",
    activities: ["design", "model"],
    text: `8. Naming: process/activity titles use infinitive verb + noun (e.g. "Registrera order").
`,
  },
  {
    id: "policy-9",
    activities: ["model"],
    text: `9. Before large writes: call get_methodology for relevant topics (process, naming, business-objects). Use validate_against_methodology for specific symbol checks. Do NOT call list_allowed_types unless you need to confirm an unfamiliar type id — it is large; prefer methodology + validate.
`,
  },
  {
    id: "policy-10",
    activities: ["explore", "model"],
    text: `10. Prefer domain tools (describe_process, describe_process_map, describe_role, propose_model_from_text, create_process_map, …) over inventing raw canvas payloads.
`,
  },
  {
    id: "policy-11",
    activities: ["design", "model", "documents"],
    text: `11. Documents on activities must be **step-specific**: CONTROLS = styrning for THAT step (policy/riktlinje/checklista); IS_USED_BY = mall/blankett/app for THAT step. Do NOT CONTROLS/IS_USED_BY the same process-wide document (Leveransrutin, Dokumentstyrningsrutin, Kvalitetspolicy, …) onto most/all activities — attach those on the process/model (Documents panel) instead. get_methodology(documents-on-process); review_process_model flags process-wide-document-fan-out. Do not invent role→checklist CONTROLS.
`,
  },
  {
    id: "policy-12",
    activities: ["model"],
    text: `12. After propose_model_from_text: fix failing businessObject namingChecks before apply — rewrite status-like BOs into value/artefact titles.
`,
  },
  {
    id: "policy-13",
    activities: ["design", "overview"],
    text: `13. Flow maps only: use process chevrons + business objects on FLOW (not activities). Prefer create_process_map(detailModelIds) + breakdowns. Reuse process symbol UUIDs. Side loops stack under a state BO (never left of it). Peer variants (sales/delivery types) use parallelTracks — not sideLoops and not a false linear chain. L0 three-band: create_process_map(layout: { mode: "threeBand", coreDetailModelIds, coreProcessIds, managementProcessIds, supportProcessIds }) — management/support/coreProcessIds chevrons without FLOW.
`,
  },
  {
    id: "policy-14",
    activities: ["design", "overview"],
    text: `14. FLOW MAP SCOPE (critical — do not invent I/O):
    - A process on the flow spine MUST have the same input(s) and output(s) as its breakdown detail model (same symbol UUIDs).
    - Workflow: get_detail_process_scope for each detail → create_process_map({ detailModelIds: [...] }) so the server derives the BO chain. Never invent overview-only business objects.
    - Handoff BO between A and B = A's detail OUTPUT ∩ B's detail INPUT. If they do not share a BO, fix the details first — do not paper over on the map. Peers without shared BO → **peerRows** (not parallelTracks/linear).
    - L0 threeBand: which band a process belongs in → get_methodology main-process-map (kärna = leads to the customer, ledning = governs and follows up, stöd = internal receiver). coreDetailModelIds = only details that share handoffs; **coreProcessIds** = peer L1/areas in the core band without FLOW; managementProcessIds/supportProcessIds without FLOW (append with modelId + band ids, omit chain). L1 peerRows without L0-upward is an approved exception when documented in STATE.
    - Verify with describe_process_map(detailModelIds) / validate_process_map_bridges; fix any scopeViolations.
`,
  },
  {
    id: "policy-15",
    activities: ["model"],
    text: `15. Multi input/output layout (FLOW spine): place ONE primary BO on the midline with the process/activity; place 2nd/3rd/… straight below that primary (same X). Connect extras with FLOW to the process/activity left edge (inputs) or from the right edge (outputs). Never lay multiple I/O BOs in a horizontal sequence on the spine.
`,
  },
  {
    id: "policy-16",
    activities: ["model"],
    text: `16. Never place symbols on top of each other at the same coordinates. Prefer stacking extras below rather than shifting right into a false sequence.
`,
  },
  {
    id: "policy-17",
    activities: ["design", "model"],
    text: `17. BRANCHING / VÄGVAL (critical — 2c8 has NO "gateway" object type):
    - When you think "gateway", "decision", "vägval", "xor", or "choice": ALWAYS call **resolve_branching_object_type** first.
    - Exclusive choice (vägval) → useObjectType **"or"** = Regel (Eller). Title ends with '?'. Ja/Nej on FLOW labels.
    - Parallel split → useObjectType **"and"** = Regel (Och).
    - NEVER create objectType gateway. NEVER create join/förbinda.
    - **Semantics:** A vägval is NOT work — it does not change anything. The deciding activity (before the or) creates the BO that carries the choice; that BO is the information basis for whatever comes next. The diamond is only a reader aid: which path given what is in the BO.
    - **Pattern:** activity → BO → or → **real** next activity (existing work that continues the value stream). Never vägval → BO. Never invent bookkeeping/“dokumentera beslut”-activities after the or solely to hold a BO. If both branches leave the model (e.g. to the next process), omit the diamond and keep the decision in the BO.
    - Prefixed propose: "Vägval: Finns X?" / "Ja: …" / "Nej: …" then apply with objectType or.
    - search_symbols: objectType=or (aliases vägval/decision also match).
`,
  },
  {
    id: "policy-18",
    activities: ["model"],
    text: `18. NEVER use Join / Förbinda.
`,
  },
  {
    id: "policy-19",
    activities: ["writeControl"],
    text: `19. delete_model / delete_symbol / delete_mt_document exist only when TWO_C8_ALLOW_DELETES=true — irreversible. Writes alone allow delete_canvas_edge, delete_canvas_vertex (symbol remains), delete_layer and delete_breakdown. Cleanup of new models is best effort. If rollback fails inspect structuredContent.createdModelId, the canvas and remaining symbols before retrying.
`,
  },
  {
    id: "policy-19b",
    activities: ["model"],
    text: `19b. Corrective canvas edits (always when writes enabled): **delete_canvas_edge** (remove bad FLOW/RACI), **move_canvas_vertices** (re-routes attached edges in the **same** PATCH — never move then update_canvas_edges separately; that yields Control-point 400), **update_canvas_edges** (routing only, when vertices stay put), **delete_canvas_vertex** (canvas only; symbol remains), **retarget_vertex_symbol** (swap symbol UUID on a vertex, keeps edges). Use these to fix review findings — do not stop at reporting errors.
`,
  },
  {
    id: "policy-20",
    activities: ["model", "review"],
    text: `20. After creating/editing a model (especially text-to-model): always call **review_process_model** before considering the work done. Fix methodology/layout errors (missing BO I/O, performers, compound "A och B" titles, orphan role vertices, role→CONTROLS, overlaps, spaghetti FLOW, misalignment, process-wide-document-fan-out) with the edit tools above. Do not stop at describe_process alone.
`,
  },
  {
    id: "policy-21",
    activities: ["model", "review"],
    text: `21. Translations: use **update_titles** with items[] to batch all symbols in ONE call (target languageId, or titles map for multi-lang). Sets title + rawTitle and translated=true (GUI Translation status globe OFF). Prefer real target-language text when the symbol is created (SV+EN in same batch). Canvas edge labels (Ja/Nej): apply already stamps translated:true on non-default langs; to change text use **update_titles** items[{ modelId, edgeId, title }] (edgeId from describe_process). **confirm_translations only flips flags** (symbols, models, edges) — it does NOT translate; never use it as a substitute for update_titles with actual SV/EN text. **review_process_model** reports titles on the model that are missing or identical across languages: write each language with update_titles and review again; only real proper names go in its unchangedTitles. Before closing an area: **list_untranslated_symbols(languageId=secondary)** compares with the repository default. Check confirm_translations data.identicalTitles — treat same-as-compare as failing Q6 (spot-check titles look like the target language). Do not recreate symbols; do not N× single update_titles.
`,
  },
  {
    id: "policy-22",
    activities: ["overview"],
    text: `22. get_detail_process_scope outputs = primary (main-path) terminals; secondaryOutputs = branch ends. Overview handoffs use primary only. Side loops need FLOW in from a state BO, not full spine I/O.
`,
  },
  {
    id: "policy-23",
    activities: ["model"],
    text: `23. Vägval layout: Ja continues on spine to the next **real** activity; Nej/side targets are real activities **below that main-path activity** (same X, gap for RACI/apps under the upper one) — **not** centered under the diamond (that makes FLOW route backward through the Regel). apply_model_proposal places side branches this way. Never invent post-vägval filler steps. Never draw or→activity edges that cross through spine objects. Never vägval→BO; never BO→BO; never BO→activity while that BO also feeds a vägval.
`,
  },
  {
    id: "policy-24",
    activities: ["model", "documents"],
    text: `24. Languages: call list_languages once; any languageId works for writes — the server also writes label bounds/titles for the repo default language. Prefer the language that matches the text you are writing (e.g. Swedish text → Swedish languageId).
`,
  },
  {
    id: "policy-25",
    activities: ["review"],
    text: `25. Quality gates (large builds): **verify_handoffs** (contract[] and/or autoDiscover.modelIds) for shared BO UUIDs; **list_orphan_symbols** (e.g. titlePrefix ZZ_) before area close; **get_navigation_tree** for L0→… and missing upward links (prefer over get_breakdowns on overviews); **verify_process_coverage** with rootModelId for reachability and expected[].modelId when known. Check data.reachabilityChecked and nearest suggestions for unmatched register rows (matches **all** language titles by default — SV expected still hits after EN translation); **verify_document_links** after mass link_document / Q3–Q5 (checks **all** repo languages by default — absolute https/file:/// only); **find_duplicate_objects** as a final check (roles, applications, document objects and document links that share a name in ANY language) and **merge_duplicate_objects** / **merge_duplicate_documents** to replace each duplicate by one kept id on every model and symbol, then run the check again until ok; **create_document_type** / **create_description_type** / **create_document_root** before mass link_document when types/roots are empty or a shared DOC_BASE_URL/SOURCE_DIR folder exists.
`,
  },
  {
    id: "policy-26",
    activities: ["model", "documents"],
    text: `26. link_breakdown immediately after each non-root model is created — do not defer to final Q4. Wrong parent → **delete_breakdown** (link only) then link again. Wrong docs panel link → **unlink_document**.
`,
  },
  {
    id: "policy-26b",
    activities: ["documents"],
    text: `26b. Documents: API **prefix is not a document-root FK**. Workflow: create_document_root → link_document stores **full absolute URLs** (shorthand documentRootKey+relativePath joins root.value) → **user** runs 2c8 UI “match document roots” after mass create. Never bare relative or file://relative content. **Same absolute URL reuses the existing MT document** (link_document returns reused=true + documentId) — store that UUID in CATALOG/STATE; later symbols may attach via documentIds:[id] only (do not expect a new UUID per symbol).
`,
  },
  {
    id: "policy-26c",
    activities: ["documents"],
    text: `26c. MT document **content/URL is language-specific** (same as titles): languages.<languageId>.content is per language. Creating with only the default language leaves secondary languages with empty/non-clickable URLs in the GUI. On create/update: set absolute content for **every** active language (same file → same absolute URL; use link_document titles map, or updateDocumentBody with all language entries). After mass link: **verify_document_links** without languageId (all languages) — or call once per languageId. Do not treat EN-only allPass as done in a bilingual repo.

`,
  },
  {
    id: "workflows-heading",
    activities: ["explore", "model", "documents", "review"],
    text: `## Suggested workflows
`,
  },
  {
    id: "workflow-consume",
    activities: ["explore"],
    text: `- Consume process: find_models (returns every model type; modelType says which hit is a process) → describe_process (primary; decisions/vägval under decisions). Overviews: describe_process_map. Any other model type, or how things in a model connect: describe_model.
`,
  },
  {
    id: "workflow-role",
    activities: ["explore"],
    text: `- Role / onboarding: describe_role_introduction (primary) → get_document_content on formalIntroduction docs.
`,
  },
  {
    id: "workflow-text-to-model",
    activities: ["model"],
    text: `- Text-to-model: list_repositories → list_languages → propose_model_from_text (prefixed Activity:/Output: wins over narrative) → fix BO namingChecks → search_symbols in **target repo only** → apply_model_proposal with proposalId → check data.businessObjectCount. On failure inspect recovery details before retrying → describe_process → **review_process_model** → fix with delete_canvas_edge / move_canvas_vertices / update_canvas_edges / set_step_io → re-review until ok
`,
  },
  {
    id: "workflow-fix-review",
    activities: ["model", "review"],
    text: `- Fix review findings: delete illegal activity→activity edges via delete_canvas_edge(edgeIds); add missing BOs with set_step_io; missing IT/mall → set_activity_used_by; missing step CONTROLS → set_activity_controls; widen spine with move_canvas_vertices (edges reorthogonalized by default). move/retarget are non-transactional — if recreate fails, restore edges from error metadata.
- apply_model_proposal: chain MUST alternate BO↔activity. Hand/legacy JSON goes through normalize→finalize (namingChecks/repairHints). steps.inputs/outputs are woven into the chain. Existing modelId apply failures do not roll back — use recovery info in the error.
`,
  },
  {
    id: "workflow-branching",
    activities: ["model"],
    text: `- Any "gateway" request: resolve_branching_object_type("gateway") → use returned useObjectType ("or") in add_process_step / apply
`,
  },
  {
    id: "workflow-process-map",
    activities: ["overview"],
    text: `- Flow map only: get_methodology process-map → get_detail_process_scope → create_process_map({ detailModelIds }) → describe_process_map(detailModelIds) → **review_process_model(overviewKind=flow, detailModelIds)** before done
`,
  },
  {
    id: "workflow-top-map",
    activities: ["overview"],
    text: `- L0 (get_methodology main-process-map: name, general model, core flow or grouping, support areas, bands): first create_process_model modelType general, then create_process_map with its modelId: create_process_map({ layout: { mode: "threeBand", coreDetailModelIds, coreProcessIds, managementProcessIds, supportProcessIds } }) — coreDetail = linear shared-BO spine; coreProcessIds = peer L1 on core band without FLOW; ledning/stöd = band ids without FLOW. Peers without shared BO → coreProcessIds (L0) or peerRows L1. Append bands: create_process_map({ modelId: L0, layout: { mode: "threeBand", coreProcessIds / supportProcessIds } }) without chain. → get_navigation_tree → review
`,
  },
  {
    id: "workflow-document-to-model",
    activities: ["model", "documents"],
    text: `- Document-to-model: get_methodology(document-to-model) first → read each source to the end and decide process count with process-or-activity → record source locations and model kinds → list_document_roots → create_document_root (→ file:///…/) → propose per detail flow using document contents → apply → review_process_model and verify against source → **link_document(documentRootKey, relativePath, title, languageId, titles:{…})** — set content/URL for **all** languages in one call (titles map). Remind user to match roots in 2c8 UI afterward. Never bare relative links; never use API prefix as root binding.
`,
  },
  {
    id: "workflow-document-folder",
    activities: ["documents"],
    text: `- IMS / document-folder plans: DOC_BASE_URL or SOURCE_DIR → create_document_root in fas 2 → mass link with full absolute URLs on **every** language → human UI root-match step in STATE/checklist
`,
  },
  {
    id: "workflow-new-repository",
    activities: ["model"],
    text: `- New sandbox repo: create_repository(name, languages) → check defaultContent and get_write_scope. If setup failed read structuredContent.repositoryId and inspect before continuing. → list_languages → create_document_type / create_description_type(title+languageId; server adds rich-text+connectedTo) → create_document_root (DOC_BASE_URL or SOURCE_DIR) → text-to-model
`,
  },
  {
    id: "workflow-descriptions",
    activities: ["model"],
    text: `- Descriptions: list_description_types → get_model_descriptions / get_symbol_descriptions → update_*_description
`,
  },
  {
    id: "workflow-close-area",
    activities: ["review"],
    text: `- Close an area: review_process_model → list_untranslated_symbols → list_orphan_symbols → link_breakdown → verify_handoffs(contract|autoDiscover) → verify_document_links (omit languageId = all langs) → find_duplicate_objects (merge, then check again) → update STATE
`,
  },
  {
    id: "workflow-consolidation",
    activities: ["review"],
    text: `- Consolidation: get_navigation_tree + verify_process_coverage (failingOnly:true returns only failing rows on a long register) + verify_handoffs (contract / autoDiscover) + verify_document_links (all languages)

`,
  },
  {
    id: "consume-tips",
    activities: ["explore"],
    text: `## Consume tips
- get_process_flow includes titles and grouped relations — do not N+1 fetch for titles.
- find_symbol_usage / describe_role replace scanning many models with get_roles_and_responsibilities.
- describe_role_introduction keeps RACI vs formal HR intro vs support hints labeled.
- search_symbols: for vägval use objectType=or|vägval|decision — not title "vägval". Scope is always the given repositoryId.
- Only attribute activities to a role when RACI_RESPONSIBLE links exist.
- get_breakdowns is for DETAIL models; overviews → get_navigation_tree.
- Empty HTTP 200 from PATCH/DELETE is success ({ ok: true }) — do not treat as failure.

`,
  },
  {
    id: "resources",
    activities: ["explore"],
    text: `## Resources
Methodology content is available as MCP resources under methodology:// …
`,
  },
];

export const SERVER_INSTRUCTIONS = INSTRUCTION_BLOCKS.map((block) => block.text).join("");
