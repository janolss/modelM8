# Structured IMS proposals v1

The Zod contract in src/domain/ims-proposal.ts emits ims-v1.schema.json.
Copy it and ims-v1.cases.json unchanged to JAIne agent-rs/tests/fixtures/ims_run.
Run both contract suites when changing either file. Negative cases replace one JSON
pointer (without its leading slash) and specify a shared error code.

Source offsets count Unicode scalar values in the exact extracted UTF-8 snapshot,
start inclusive and end exclusive. textVersion is its lowercase SHA-256. A quote
is literal. Titles and interpretations are separate. Local IDs are unique within
the process. catalogId and documentRef refer to external records resolved later.

Only use readImsProposal for structured data. Legacy proposals still have their
own reader. Keep the original graph. prepareImsModel projects activities from
that graph for a specific target type list, including inputs behind gateways.
An incomplete draft can be saved but cannot pass this preflight. This projection
does not authorize writes or replace the later method and publication checks.

Corrections specify revision, target ID, field and replacement. JAIne validates
the resulting revision and compares the revision again inside the transaction.

## Local review (K06)

Call `validate_ims_proposal` with `{proposal}`. It runs in memory with the active
methodology pack. Resolve findings against that exact graph using the local id
in `path` and the source ids in `evidence`. Missing evidence and graph-wide
findings can have no passage. A schema or reference failure can stop deeper
checks. Validate again after edits. An error clears `ok`, a review sets
`needsReview`, and warnings remain visible. Even a clean result grants no
permission to publish and still needs semantic review.

## Symbol verification (K07)

`verify_ims_symbol` takes `{repositoryId, symbolId, objectType}` and reads the
symbol from that repository. It returns the same three values when the symbol
exists with that type, and fails otherwise. It refuses `draft` and writes
nothing. JAIne binds a local catalog id to a symbol only with this receipt.

## Drawing and read-back (K11)

`draw_ims_proposal` draws a checked graph by ids and types, and `check_ims_model`
compares a model with it. Layout is computed before writing (src/domain/ims-layout.ts).
Drawing only adds: nothing is moved or removed, and a new symbol whose place is taken
goes to the nearest free one in its row. A step inserted inside an existing flow is
therefore reported by the read-back instead of rearranged.

Sizes and distances come from the repository's configuration (`symbolsizes` and
`quickdraw.distance-to-new-symbol`). The main way is one straight line, a side way goes
below it. A distance grows only where symbols, texts or lines would collide, and by the
least that avoids it. The read-back reports steps that stand further apart
(`too-far-apart`) or off the line (`bent-flow`).

The flow is an overview: main tasks, handovers between roles and the information that goes
with them. How a task is done stands in the optional `description` of its activity, which
drawing writes to the symbol's Beskrivning/Description unless a text is there already.

A FLOW line enters every symbol on the left and leaves on the right. Only an or/and
gateway may also leave upward or downward. Routing (writer/canvas-geometry.ts), process
review, read-back and `update_canvas_edges` all hold to this.

`set_activity_controls` (`objectType`) and `apply_model_proposal`
(`controlledByTypes`) type a requirement; the default is core_document.

## Logic, conditions and outside parties (K05.7D)

All are optional, so a proposal saved before them still reads the same. A reader from
before them refuses a proposal that uses them: change both applications together.

- `inputMode` on an activity with several inputs says whether `all` are needed or `any`
  is enough. It is not drawn. Without it the review gives the warning `input-logic`.
- `condition` may stand on every relation, for example a requirement that holds only for
  some cases or a role that steps in. It is drawn on the arrow and read back.
- `origin` and `recipient` on a business object name who delivers or takes over outside
  the process, in the source's words. They say nothing about identity in the catalog.
- A decision's outcomes are separate business objects. A refusal ends or goes elsewhere
  and never leads to the step that the approval opens.
- `interpretation` on a relation says that the source does not state it outright.
- An open question holds the drawing back unless it has `blocking: false`.

A document's function belongs to the relation, not the document: the same document can
have `CONTROLS` to one activity and `IS_USED_BY` to another. A requirement keeps its own
`statement` and evidence, and `documentRef` can point to the document it comes from.

## Handovers (K08)

The condition for a handover is the same for drafts (JAIne) and built models
(src/domain/handover-condition.ts): the sender makes the object, also one it uses
further on, the receiver takes it in from outside, and both mean the same symbol.
Change `ims-handover.cases.json` in both repositories together.
