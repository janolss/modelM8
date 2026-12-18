/**
 * How a matrix is stored, so that the 2c8 UI can read it.
 *
 * A matrix is plugin data (provider MATRIX_PLUGIN, key `matrix`) whose text is XML. The UI
 * writes and reads `<entity>` with the fields in `<annotated>` and titles, relations and
 * colours in `<custom>`. `POST` and `PATCH …/matrices` write `<matrix>` with everything
 * straight under the root (MT 2026.1-u4). The API reads both; the UI shows the second without
 * relations and with wrong titles. toUiMatrixXml turns the second into the first. See
 * docs/known-issues-2c8-api.md.
 */
import { descend, elements, parseXml, type XmlNode } from "../util/xml.js";

export const MATRIX_PLUGIN = "19cb5362-246b-4e71-bf5f-1668ee14dfd4";
export const MATRIX_KEY = "matrix";

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const empty = (node: XmlNode) =>
  `<${node.name}${Object.entries(node.attrs)
    .map(([name, value]) => ` ${name}="${escapeXml(value)}"`)
    .join("")}/>`;

const colours = (root: XmlNode, name: string) => {
  const list = descend(root, name);
  const items = list
    ? elements(list, "color").map((c) => `<color>${escapeXml(c.text)}</color>`)
    : [];
  return items.length ? `<${name}>${items.join("")}</${name}>` : `<${name}/>`;
};

/** The matrix UUID that stored matrix XML holds, in either form. */
export function matrixUuidOf(xml: string): string | undefined {
  const root = parseXml(xml);
  const fields = descend(root, "annotated") ?? root;
  return elements(fields, "field-value").find((f) => f.attrs.name === "uuid")?.attrs.value;
}

/** True when the XML is already in the form the UI writes. */
export function isUiMatrixXml(xml: string): boolean {
  return parseXml(xml).name === "entity";
}

/**
 * The XML of a matrix in the form the UI writes. XML already in that form is returned as it
 * is. A grouping of NONE is written without a value, as the UI does.
 */
export function toUiMatrixXml(xml: string): string {
  const root = parseXml(xml);
  if (root.name === "entity") return xml;
  if (root.name !== "matrix") throw new Error(`not matrix XML (root <${root.name}>)`);
  const fields = elements(root, "field-value").map((field) => {
    const grouping = /QueryGrouping$/.test(field.attrs.name ?? "");
    if (grouping && (field.attrs.value ?? "NONE") === "NONE") {
      return empty({ ...field, attrs: { name: field.attrs.name ?? "" } });
    }
    return empty(field);
  });
  const titles = elements(root, "title").map(empty);
  const relations = elements(root, "relation").map(empty);
  return [
    '<?xml version="1.0" encoding="UTF-8"?><entity>',
    `<annotated>${fields.join("")}</annotated>`,
    `<custom><titles>${titles.join("")}</titles><relations>${relations.join("")}</relations>`,
    `${colours(root, "xColors")}${colours(root, "yColors")}</custom></entity>`,
  ].join("");
}
