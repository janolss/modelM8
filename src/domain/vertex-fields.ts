/**
 * The vertex fields that the 2c8 API accepts in `fields` (OpenAPI build 2026.1-u4, canvas vertices).
 * An unknown name makes 2c8 answer 400 "Attribute <name> does not exist", and the agent then only sees
 * the status, so the names are checked here and unknown ones are left out.
 */
const VERTEX_FIELDS = [
  "border",
  "breakDownSymbol",
  "centerLabel",
  "elidable",
  "height",
  "historyEdited",
  "historyPath",
  "image",
  "inputs",
  "inputs.uuid",
  "labelBounds",
  "labelBounds.height",
  "labelBounds.languageEntity",
  "labelBounds.languageEntity.id",
  "labelBounds.languageEntity.languageUUID",
  "labelBounds.width",
  "labelBounds.x",
  "labelBounds.y",
  "labelTextColor",
  "labelTextFont",
  "labelTextSize",
  "labelTextStyle",
  "layer",
  "layer.layer",
  "lockLabel",
  "lockProportions",
  "locked",
  "manualLabelColor",
  "outputs",
  "outputs.uuid",
  "owningDataObject",
  "showLabel",
  "sizeRatio",
  "symbol",
  "symbol.titles",
  "symbol.titles.languageEntity",
  "symbol.titles.languageEntity.defaultLanguage",
  "symbol.titles.languageEntity.uuid",
  "symbol.titles.rawTitle",
  "symbol.titles.title",
  "symbol.titles.translated",
  "symbol.uuid",
  "symbol.version",
  "transformBr",
  "transformHue",
  "transformRGB",
  "transformSat",
  "uuid",
  "width",
  "x",
  "y",
  "zOrder"
];

const BY_LOWER_CASE = new Map(VERTEX_FIELDS.map((name) => [name.toLowerCase(), name]));

/** The names that are accepted, the ones that were left out, and what to send. */
export function cleanVertexFields(fields: string | undefined): {
  fields: string | undefined;
  ignored: string[];
} {
  if (fields === undefined || fields.trim() === "") return { fields: undefined, ignored: [] };
  const accepted: string[] = [];
  const ignored: string[] = [];
  for (const raw of fields.split(",")) {
    const name = raw.trim();
    if (!name) continue;
    const known = BY_LOWER_CASE.get(name.toLowerCase());
    if (known) accepted.push(known);
    else ignored.push(name);
  }
  return { fields: accepted.length > 0 ? accepted.join(",") : undefined, ignored };
}

/** The top-level fields, for the tool description. */
export const VERTEX_FIELD_HINT = VERTEX_FIELDS.filter((name) => !name.includes(".")).join(", ");

/** Tells the caller which fields were left out, if the result is an object. */
export function withIgnoredFields(result: unknown, ignored: string[]): unknown {
  if (ignored.length === 0 || typeof result !== "object" || result === null || Array.isArray(result)) {
    return result;
  }
  return {
    ...result,
    ignoredFields: ignored,
    note: `These fields do not exist on a vertex and were left out: ${ignored.join(", ")}. Valid fields: ${VERTEX_FIELD_HINT}. The type of a symbol is not on the vertex; read the symbol.`,
  };
}
