/**
 * Which tools correct each review finding. An empty list says that no tool does, so an agent
 * does not search for one.
 */
const MOVE = ["move_canvas_vertices"];
const EDGES = ["update_canvas_edges", "move_canvas_vertices"];
const REWIRE = ["delete_canvas_edge", "create_canvas_edge", "set_step_io"];
const REMOVE = ["delete_canvas_edge", "delete_canvas_vertex"];

export const CORRECTIONS: Record<string, string[]> = {
  "activity-missing-input-bo": ["set_step_io"],
  "activity-missing-output-bo": ["set_step_io"],
  "process-missing-output-bo": ["set_step_io"],
  "activity-missing-performer": ["set_activity_performer"],
  "vägval-flow-to-bo": REWIRE,
  "bo-to-bo-flow": REWIRE,
  "activity-to-activity-flow": REWIRE,
  "forbidden-join": [...REMOVE, "create_canvas_edge"],
  "forbidden-gateway-type": [...REMOVE, "create_canvas_edge"],
  "role-fan-out": [...REMOVE, "set_activity_performer"],
  // Remove the joint symbol from the model, then link one performer per name.
  "compound-performer-title": [...REMOVE, "set_activity_performer"],
  "orphan-performer-vertex": ["delete_canvas_vertex", "set_activity_performer"],
  "role-controls-document": [...REMOVE, "set_activity_controls"],
  "document-on-flow": [...REMOVE, "set_activity_controls", "set_activity_used_by"],
  "process-wide-application-fan-out": REMOVE,
  "process-wide-document-fan-out": [...REMOVE, "link_document"],
  "process-symbol-repeated": ["delete_canvas_vertex"],
  "duplicate-object": ["retarget_vertex_symbol", "update_titles"],
  "business-object-repeated": [
    "create_symbol",
    "retarget_vertex_symbol",
    "delete_canvas_vertex",
    "set_step_io",
  ],
  "process-symbol-missing": ["reuse_symbol"],
  "process-symbol-not-top-left": MOVE,
  "spine-too-far-left": MOVE,
  "map-too-far-left": MOVE,
  "overlapping-vertices": MOVE,
  "label-overlap": MOVE,
  "bo-off-spine-midline": MOVE,
  "spine-misaligned": MOVE,
  "flow-spine-zigzag": MOVE,
  "spacing-too-tight": MOVE,
  "spacing-too-wide": MOVE,
  "multi-io-horizontal-sequence": MOVE,
  "satellite-column-overlap": MOVE,
  "vägval-side-branch-left-of-or": MOVE,
  "flow-attach-wrong-side-out": EDGES,
  "flow-attach-wrong-side-in": EDGES,
  "flow-through-symbol": EDGES,
  "flow-edge-crossings": EDGES,
  "non-orthogonal-flow": EDGES,
  "overview-scope-mismatch": [...REWIRE, ...REMOVE],
  "grouping-has-flow": REMOVE,
  "overview-kind-not-an-overview": [],
  "overview-kind-missing": [],
  "flow-details-missing": [],
  "untranslated-title": ["update_titles"],
  "untranslated-description": ["update_symbol_description"],
  "title-verb-form": ["update_titles"],
  // Whether it is a process of its own is a judgement about the sources, not an edit.
  "activity-looks-like-process": [],
  "model-titles-unchecked": [],
  "translation-check-failed": [],
};

/** Each finding with its tools, and the tools needed for the errors and warnings together. */
export function withCorrections<T extends { id?: unknown; severity?: unknown }>(findings: T[]) {
  const marked = findings.map((f) => ({ ...f, fixWith: CORRECTIONS[String(f.id)] ?? [] }));
  const correctionTools = [
    ...new Set(marked.filter((f) => f.severity !== "info").flatMap((f) => f.fixWith)),
  ];
  return { findings: marked, correctionTools };
}
