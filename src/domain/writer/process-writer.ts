import { WriterApply } from "./writer-apply.js";

export { VertexChangedError } from "./writer-base.js";

/**
 * Writes models to 2c8. The methods live in a chain of layers, one file per area:
 * base (caches, titles, sizes, placement, edges, rollback) → model → titles → canvas edits →
 * satellites → process map → apply. Each layer may use the layers below it.
 */
export class ProcessWriter extends WriterApply {}
