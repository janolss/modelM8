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

A FLOW line enters every symbol on the left and leaves on the right. Only an or/and
gateway may also leave upward or downward. Routing (writer/canvas-geometry.ts), process
review, read-back and `update_canvas_edges` all hold to this.

`set_activity_controls` (`objectType`) and `apply_model_proposal`
(`controlledByTypes`) type a requirement; the default is core_document.
