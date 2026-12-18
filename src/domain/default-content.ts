/**
 * The default content of a new repository: description types, document types, layer types,
 * saved queries (lists) and matrices. The 2c8 UI adds it when a repository is created; the API does not, so
 * this does. It comes from the export data of the repository's configuration, or, when the
 * configuration has none, from the content that the `standard-4.5` configuration holds
 * (`knowledge/default-content/standard-4.5.zip`).
 *
 * Titles are made for the languages of the new repository: each language gets the title
 * that the content has in that language, and a language the content does not have gets the
 * English one. Description types that need settings (a dropdown, a checklist) are left out,
 * since the API cannot set them (see docs/known-issues-2c8-api.md). Lists and matrices are written as plugin data in the form the UI stores them:
 * the API cannot create lists, and the UI cannot read the matrices that it creates (see
 * docs/known-issues-2c8-api.md). Publish profiles cannot be created through the API.
 */
import fs from "node:fs";
import path from "node:path";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { resolveKnowledgeDir } from "../methodology/paths.js";
import { descend, elements, parseXml, type XmlNode } from "../util/xml.js";
import { readZip } from "../util/zip.js";

export type ExportData = { value?: string; name?: string; createLanguages?: boolean };
export type ContentLanguage = { uuid: string; name: string; locale?: string };

export type Kind = "descriptionType" | "documentType" | "layerType" | "query" | "matrix";
export type ContentReport = {
  applied: boolean;
  /** `configuration` when the configuration holds the content, otherwise `standard-4.5`. */
  source?: "configuration" | "standard-4.5";
  created: Record<Kind, number>;
  reused: Record<Kind, number>;
  failed: Array<{ kind: Kind; title: string; error: string }>;
  skipped: string[];
  reason?: string;
};

export const BUNDLED_CONTENT = path.join("default-content", "standard-4.5.zip");

/** Kinds of description type that work without `refinement`, the only ones the API can make. */
const WITHOUT_REFINEMENT = new Set(["se.conciliate.rich.text", "se.conciliate.simple.text"]);

const key = (text: string | undefined) => (text ?? "").trim().toLowerCase();
const zeroes = (): Record<Kind, number> => ({
  descriptionType: 0,
  documentType: 0,
  layerType: 0,
  query: 0,
  matrix: 0,
});

/** The language code that a language name or locale stands for. */
const CODES: Record<string, string> = { english: "en", svenska: "sv", swedish: "sv" };
const codeOf = (language: { name: string; locale?: string }) =>
  (language.locale ?? "").slice(0, 2).toLowerCase() || CODES[key(language.name)] || "";

type Page<T> = { data?: T[] } | T[];
const rows = <T>(page: Page<T>): T[] => (Array.isArray(page) ? page : (page.data ?? []));

type Existing = {
  uuid?: string;
  titles?: Record<string, { title?: string }>;
  modelType?: string;
  zOrder?: number;
  key?: string;
};

/** The bundled content, found next to the knowledge pack in use or in the application's own. */
export function readBundledContent(knowledgeDir?: string): Buffer {
  for (const dir of [knowledgeDir, undefined]) {
    try {
      const file = path.join(resolveKnowledgeDir(dir), BUNDLED_CONTENT);
      if (fs.existsSync(file)) return fs.readFileSync(file);
    } catch {
      // The next place is tried.
    }
  }
  throw new Error("the default content for new repositories was not found");
}

type Zip = Map<string, Buffer>;
const xmlFiles = (zip: Zip, folder: string) =>
  [...zip.keys()]
    .filter((name) => name.startsWith(`${folder}/`) && name.endsWith(".xml"))
    .sort()
    .map((name) => parseXml((zip.get(name) as Buffer).toString("utf8")));

export async function applyDefaultContent(
  client: TwoC8Client,
  repositoryId: string,
  zipFile: Buffer,
  languages: ContentLanguage[],
  source: ContentReport["source"],
): Promise<ContentReport> {
  const report: ContentReport = {
    applied: true,
    source,
    created: zeroes(),
    reused: zeroes(),
    failed: [],
    skipped: [],
  };
  const zip = readZip(zipFile);

  // The languages of the content, and which language of the repository each one stands for.
  const zipLanguages = xmlFiles(zip, "languages").map((node) => ({
    uuid: node.attrs.uuid ?? "",
    title: descend(node, "title")?.text ?? "",
  }));
  const zipToRepository = new Map<string, string>();
  for (const zl of zipLanguages) {
    const same = languages.find(
      (l) =>
        key(l.name) === key(zl.title) ||
        (codeOf(l) !== "" && codeOf(l) === codeOf({ name: zl.title })),
    );
    if (same) zipToRepository.set(zl.uuid, same.uuid);
  }
  const english = zipLanguages.find((zl) => codeOf({ name: zl.title }) === "en");

  /** What the content calls a thing in every language of the repository. */
  const titlesOf = (node: XmlNode): Record<string, string> => {
    const byZip = new Map(
      elements(descend(node, "language-data") ?? node, "title").map((t) => [
        t.attrs.language ?? "",
        t.text,
      ]),
    );
    return titlesFrom(byZip);
  };
  /** The titles for the repository's languages, from titles by language of the content. */
  const titlesFrom = (byZip: Map<string, string>): Record<string, string> => {
    const fallback = (english && byZip.get(english.uuid)) || [...byZip.values()][0] || "";
    const titles: Record<string, string> = {};
    for (const language of languages) {
      const zl = zipLanguages.find((z) => zipToRepository.get(z.uuid) === language.uuid);
      titles[language.uuid] = (zl && byZip.get(zl.uuid)) || fallback;
    }
    return titles;
  };
  /**
   * Plugin data text (a list or a matrix) with one title for each language of the repository,
   * and none for a language the repository does not have. Values stay as escaped in the XML.
   */
  const retitled = (text: string): string =>
    text.replace(/<titles>([\s\S]*?)<\/titles>/, (_whole, inner: string) => {
      const byZip = new Map<string, string>();
      for (const [, attrs = ""] of inner.matchAll(/<title\b([^>]*?)\/?>/g)) {
        const language = /\blanguage="([^"]*)"/.exec(attrs)?.[1];
        const value = /\bvalue="([^"]*)"/.exec(attrs)?.[1];
        if (language && value !== undefined) byZip.set(language, value);
      }
      if (byZip.size === 0) return `<titles>${inner}</titles>`;
      const titles = Object.entries(titlesFrom(byZip))
        .map(([language, value]) => `<title language="${language}" value="${value}"/>`)
        .join("");
      return `<titles>${titles}</titles>`;
    });
  const withTitles = (titles: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(titles).map(([language, title]) => [language, { title, translated: true }]),
    );

  type Collection = "description-types" | "document-types" | "layer-types" | "plugin-data";
  // One literal path for each call, so that the spec check can see which operations are used.
  const list = async (kind: Collection): Promise<Existing[]> => {
    const query = { maxResults: 200 };
    const pathParams = { repositoryId };
    switch (kind) {
      case "description-types":
        return rows(
          await client.request<Page<Existing>>({
            path: "/api/v1/repositories/{repositoryId}/description-types",
            pathParams,
            query,
          }),
        );
      case "document-types":
        return rows(
          await client.request<Page<Existing>>({
            path: "/api/v1/repositories/{repositoryId}/document-types",
            pathParams,
            query,
          }),
        );
      case "layer-types":
        return rows(
          await client.request<Page<Existing>>({
            path: "/api/v1/repositories/{repositoryId}/layer-types",
            pathParams,
            query,
          }),
        );
      case "plugin-data":
        return rows(
          await client.request<Page<Existing>>({
            path: "/api/v1/repositories/{repositoryId}/plugin-data",
            pathParams,
            query,
          }),
        );
    }
  };
  const post = async (kind: Collection, body: Record<string, unknown>) => {
    const pathParams = { repositoryId };
    const method = "POST";
    switch (kind) {
      case "description-types":
        return client.request<{ uuid?: string }>({
          method,
          path: "/api/v1/repositories/{repositoryId}/description-types",
          pathParams,
          body,
        });
      case "document-types":
        return client.request<{ uuid?: string }>({
          method,
          path: "/api/v1/repositories/{repositoryId}/document-types",
          pathParams,
          body,
        });
      case "layer-types":
        return client.request<{ uuid?: string }>({
          method,
          path: "/api/v1/repositories/{repositoryId}/layer-types",
          pathParams,
          body,
        });
      case "plugin-data":
        return client.request<{ uuid?: string }>({
          method,
          path: "/api/v1/repositories/{repositoryId}/plugin-data",
          pathParams,
          body,
        });
    }
  };
  const namesOf = (existing: Existing) =>
    Object.values(existing.titles ?? {}).map((t) => key(t.title));

  /** Zip UUID → UUID in the repository, for what the queries refer to. */
  const uuidMap = new Map<string, string>();
  for (const [from, to] of zipToRepository) uuidMap.set(from, to);

  const make = async (
    kind: Kind,
    path: Collection,
    node: XmlNode,
    titles: Record<string, string>,
    existing: Existing[],
    body: Record<string, unknown>,
    same: (found: Existing) => boolean = () => true,
  ) => {
    const wanted = Object.values(titles).map(key);
    const found = existing.find((e) => namesOf(e).some((n) => wanted.includes(n)) && same(e));
    const title = Object.values(titles)[0] ?? "";
    if (found?.uuid) {
      if (node.attrs.uuid) uuidMap.set(node.attrs.uuid, found.uuid);
      report.reused[kind]++;
      return;
    }
    try {
      const made = await post(path, body);
      if (node.attrs.uuid && made?.uuid) uuidMap.set(node.attrs.uuid, made.uuid);
      existing.push({ uuid: made?.uuid, titles: withTitles(titles) });
      report.created[kind]++;
    } catch (error) {
      report.failed.push({
        kind,
        title,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // Description types. The summary is left out: the server refuses it on some types. Kinds
  // that need their settings (`refinement`: alternatives, a relation, an object type) are left
  // out too: the API refuses or damages them, and the UI then shows only "Val 0" or fails.
  const descriptionTypes = await list("description-types");
  const unusable: string[] = [];
  for (const node of xmlFiles(zip, "description-types")) {
    const titles = titlesOf(node);
    if (!WITHOUT_REFINEMENT.has(node.attrs["data-type"] ?? "")) {
      unusable.push(Object.values(titles)[0] ?? node.attrs.uuid ?? "");
      continue;
    }
    await make("descriptionType", "description-types", node, titles, descriptionTypes, {
      titles: withTitles(titles),
      dataType: node.attrs["data-type"],
      inputType: node.attrs["input-type"],
      icon: node.attrs.icon,
      connectedTo: elements(descend(node, "connected-to") ?? node, "connected-type").map(
        (connected, position) => ({ type: connected.text, position, hidden: "" }),
      ),
    });
  }

  const documentTypes = await list("document-types");
  for (const node of xmlFiles(zip, "document-types")) {
    const titles = titlesOf(node);
    await make("documentType", "document-types", node, titles, documentTypes, {
      titles: withTitles(titles),
    });
  }

  // Several layer types have the same title for different kinds of model.
  const layerTypes = await list("layer-types");
  for (const node of xmlFiles(zip, "layer-types")) {
    const titles = titlesOf(node);
    const modelType = descend(node, "model-type")?.text ?? "";
    const zOrder = Number(descend(node, "z-order")?.text ?? 0);
    await make(
      "layerType",
      "layer-types",
      node,
      titles,
      layerTypes,
      {
        titles: withTitles(titles),
        zOrder,
        modelType,
        objectTypes: elements(descend(node, "symbol-types") ?? node, "symbol-type")
          .map((type) => `${type.text};`)
          .join(""),
        ikon: descend(node, "icon-name")?.text,
      },
      (found) => found.modelType === modelType && found.zOrder === zOrder,
    );
  }

  // Lists refer to the others by UUID, and matrices to the lists, so they come last.
  const pluginData = await list("plugin-data");
  const writePluginData = async (kind: "query" | "matrix", folder: string) => {
    const nodes = xmlFiles(zip, folder);
    if (pluginData.some((entry) => entry.key === kind)) {
      report.reused[kind] = nodes.length;
      return;
    }
    for (const node of nodes) {
      const entry = descend(node, "plugin-data", "plugin-data-entry");
      let text = retitled(descend(entry ?? node, "text-content")?.text ?? "");
      for (const [from, to] of uuidMap) text = text.split(from).join(to);
      try {
        await post("plugin-data", {
          plugin: entry?.attrs["provider-uuid"],
          key: descend(entry ?? node, "key")?.text ?? kind,
          root: descend(entry ?? node, "root")?.text === "true",
          textContent: text,
        });
        report.created[kind]++;
      } catch (error) {
        report.failed.push({
          kind,
          title: entry?.attrs.uuid ?? "",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  await writePluginData("query", "query");
  await writePluginData("matrix", "matrix");

  if (unusable.length) {
    report.skipped.push(
      `${unusable.length} description type(s) whose settings the API cannot set: ${unusable.join(", ")} (add them in the 2c8 UI)`,
    );
  }
  const profiles = [...zip.keys()].filter(
    (n) => n.startsWith("publish-profiles/") && n.endsWith(".xml"),
  );
  if (profiles.length) {
    report.skipped.push(`${profiles.length} publish profile(s) (the API cannot create them)`);
  }
  return report;
}

/** The content for a repository: the configuration's own, or the bundled one. */
export async function addDefaultContent(
  client: TwoC8Client,
  repositoryId: string,
  languages: ContentLanguage[],
  knowledgeDir?: string,
): Promise<ContentReport> {
  let zipFile: Buffer;
  let source: ContentReport["source"];
  try {
    const configuration = await client.request<{ exportdata?: ExportData }>({
      path: "/api/v1/repositories/{repositoryId}/configuration",
      pathParams: { repositoryId },
    });
    if (configuration.exportdata?.value) {
      zipFile = Buffer.from(configuration.exportdata.value, "base64");
      source = "configuration";
    } else {
      zipFile = readBundledContent(knowledgeDir);
      source = "standard-4.5";
    }
  } catch {
    zipFile = readBundledContent(knowledgeDir);
    source = "standard-4.5";
  }
  try {
    return await applyDefaultContent(client, repositoryId, zipFile, languages, source);
  } catch (error) {
    return {
      applied: false,
      source,
      created: zeroes(),
      reused: zeroes(),
      failed: [],
      skipped: [],
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
