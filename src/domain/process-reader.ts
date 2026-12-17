import { ReaderProcess } from "./reader/reader-process.js";

export { USAGE_SCAN_BUDGET } from "./reader/reader-base.js";

/**
 * Reads and explains models from 2c8. The methods live in a chain of layers, one file per area:
 * base (loading, documents, symbol lookup) → models → symbols and roles → process maps →
 * processes. Each layer may use the layers below it.
 */
export class ProcessReader extends ReaderProcess {}
