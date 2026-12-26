# IMS activity read-back probe (K01)

Use a dedicated two-activity test model. Store the expected symbol IDs and
activity placement IDs from the write receipt independently of the read-back.
Both activities use the same application and are governed by the same
requirement. One document governs the first activity and supports the second.
Each shared symbol has a separate placement for each activity.

Run from the repository root with a local JSON snapshot on standard input.

```sh
node --import tsx scripts/check-ims-activity-probe.mjs < snapshot.json
```

The snapshot has the following fields.

| Field | Value |
|---|---|
| activities | Ordered pair of activity vertex UUIDs |
| application, requirement, document | Three distinct symbol UUIDs |
| canvas | Read-back containing vertices and edges |

Each vertex needs uuid, y, height and symbol. Include the object type on
the vertex or its expanded symbol. Edges need fromVertex, toVertex and
edgeType. The test in [ims-activity-probe.test.ts](../../src/domain/ims-activity-probe.test.ts)
constructs a minimal example.

Exit code 0 means the six expected links passed the type, direction, placement
and identity checks. Code 1 reports findings and 2 means invalid input.
Keep the JSON result with the test record. Repeat after reapplying the fixture.
Check all additional objects, total counts, configured spacing, label overlap
and visible arrows separately in the client. The probe makes no API calls.

When labels are present, positive-area intersections within each language fail the probe. Hidden arrows also fail. The structured IMS path must call requireImsTypes with the resolved target types before writing.
