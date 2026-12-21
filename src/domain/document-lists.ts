/**
 * The saved list of the documents of one document type, such as "Mallar". The API cannot
 * create lists (`POST …/lists` answers 405), so it is written as plugin data in the form the
 * 2c8 UI stores them, as the default content of a new repository is.
 */
import { randomUUID } from "node:crypto";
import type { TwoC8Client } from "../api/twoc8-client.js";

/** The plugin of the 2c8 UI that owns saved lists. */
const LIST_PLUGIN = "93e42c60-8419-11e3-baa7-0800200c9a66";

export type ListLanguage = { uuid: string; locale: string };

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&#34;");

/** The stored definition of a list of the documents of one type, sorted by title. */
export function documentListContent(
  documentTypeId: string,
  titles: Record<string, string>,
  sortBy: ListLanguage,
): string {
  const language = `${sortBy.uuid}|${sortBy.locale.slice(0, 2)}`;
  const element = (name: string, value: string) => `<${name}>${escapeXml(value)}</${name}>`;
  const query = [
    '<?xml version="1.0" encoding="UTF-8"?><query><sub-query',
    ' query-type="se.conciliate.mt.store.MTDocumentQueryImpl"',
    ' result-type="se.conciliate.extensions.store.MTDocument">',
    "<contexts/>",
    element("select-all", "true"),
    element("select-unused", "false"),
    element("with-document-types", documentTypeId),
    element("include-no-document-types", "false"),
    element("title-language", language),
    element("sort-column", "TITLE"),
    element("ascending", "true"),
    element("sort-language", language),
    element("sort-locale", sortBy.locale.replace("_", "-")),
    "</sub-query></query>",
  ].join("");
  const names = Object.entries(titles)
    .map(([id, title]) => `<title language="${escapeXml(id)}" value="${escapeXml(title)}"/>`)
    .join("");
  return [
    '<?xml version="1.0" encoding="UTF-8"?><entity><annotated>',
    '<field-value name="columnIdFilter" value="title"/>',
    '<field-value name="sortColumn"/>',
    `<field-value name="queryXML" value="${escapeXml(query)}"/>`,
    `<field-value name="uuid" value="${randomUUID()}"/>`,
    `</annotated><custom><titles>${names}</titles></custom></entity>`,
  ].join("");
}

type PluginData = { uuid?: string; key?: string };

/** Creates the list, unless a saved list of this document type is already there. */
export async function createDocumentList(
  client: TwoC8Client,
  args: {
    repositoryId: string;
    documentTypeId: string;
    titles: Record<string, string>;
    sortBy: ListLanguage;
  },
): Promise<{ uuid?: string; reused: boolean }> {
  const pathParams = { repositoryId: args.repositoryId };
  const path = "/api/v1/repositories/{repositoryId}/plugin-data";
  const page = await client.request<{ data?: PluginData[] } | PluginData[]>({
    path,
    pathParams,
    query: { maxResults: 200 },
  });
  const wanted = `with-document-types&gt;${args.documentTypeId}&lt;`;
  // The list of entries does not carry their content; it is read entry by entry.
  for (const entry of (Array.isArray(page) ? page : (page.data ?? [])).filter(
    (entry) => entry.key === "query" && entry.uuid,
  )) {
    const text = await client.request<string>({
      path: `${path}/{pluginDataId}/text-content`,
      pathParams: { ...pathParams, pluginDataId: entry.uuid as string },
      responseType: "text",
      headers: { Accept: "*/*" },
    });
    if (typeof text === "string" && text.includes(wanted)) {
      return { uuid: entry.uuid, reused: true };
    }
  }
  const made = await client.request<{ uuid?: string }>({
    method: "POST",
    path,
    pathParams,
    body: {
      plugin: LIST_PLUGIN,
      key: "query",
      root: true,
      textContent: documentListContent(args.documentTypeId, args.titles, args.sortBy),
    },
  });
  return { uuid: made?.uuid, reused: false };
}
