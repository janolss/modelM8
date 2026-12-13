import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { makeZip } from "../test-support/zip.js";
import {
  applyDefaultContent,
  type ContentLanguage,
  readBundledContent,
} from "./default-content.js";

type Call = { method?: string; path: string; body?: Record<string, unknown> };

/** A repository that keeps what is written to it and numbers what it creates. */
function repository(existing: Record<string, Array<Record<string, unknown>>> = {}) {
  const store: Record<string, Array<Record<string, unknown>>> = {
    "description-types": [],
    "document-types": [],
    "layer-types": [],
    "plugin-data": [],
    ...existing,
  };
  const calls: Call[] = [];
  let next = 0;
  const client = {
    async request(call: Call) {
      calls.push(call);
      const kind = call.path.split("/").pop() as string;
      if (call.method === "POST") {
        const row = { uuid: `new-${++next}`, key: call.body?.key, ...call.body };
        store[kind]?.push(row);
        return { uuid: row.uuid };
      }
      return { data: store[kind] ?? [] };
    },
  } as unknown as TwoC8Client;
  return { client, store, calls };
}

const T = (language: string, text: string) => `<title language="${language}">${text}</title>`;
const files = {
  "languages/en.xml": `<mt-language uuid="zen"><title>English</title></mt-language>`,
  "languages/sv.xml": `<mt-language uuid="zsv"><title>Svenska</title></mt-language>`,
  "description-types/d1.xml": `<mt-description-type uuid="zd1" data-type="se.conciliate.rich.text" input-type="rich-text-editor" icon="icon:x"><language-data>${T("zen", "Description")}${T("zsv", "Beskrivning")}</language-data><connected-to><connected-type>MODEL</connected-type><connected-type>ROLE</connected-type></connected-to></mt-description-type>`,
  "description-types/d2.xml": `<mt-description-type uuid="zd2" data-type="se.conciliate.option.attribute" input-type="se.conciliate.option.editor"><language-data>${T("zen", "Status")}${T("zsv", "Status")}<summary language="zen">Not sent</summary></language-data><connected-to><connected-type>ROLE</connected-type></connected-to></mt-description-type>`,
  "document-types/t1.xml": `<mt-document-type uuid="zt1"><language-data>${T("zen", "Checklist")}${T("zsv", "Checklista")}</language-data></mt-document-type>`,
  "layer-types/l1.xml": `<mt-layer-type uuid="zl1"><z-order>0</z-order><model-type>PROCESS_MODEL</model-type><icon-name>icon:a</icon-name><language-data>${T("zen", "Notes")}${T("zsv", "Noteringar")}</language-data><symbol-types><symbol-type>NOTE</symbol-type><symbol-type>RISK</symbol-type></symbol-types></mt-layer-type>`,
  "layer-types/l2.xml": `<mt-layer-type uuid="zl2"><z-order>0</z-order><model-type>PROJECT_MODEL</model-type><language-data>${T("zen", "Notes")}${T("zsv", "Noteringar")}</language-data><symbol-types><symbol-type>NOTE</symbol-type></symbol-types></mt-layer-type>`,
  "query/q1.xml": `<mt-plugin-data uuid="zq1"><plugin-data><plugin-data-entry provider-uuid="prov" uuid="zq1"><key>query</key><root>true</root><text-content>&lt;q type="zt1" sv="zsv" desc="zd1"/&gt;</text-content></plugin-data-entry></plugin-data></mt-plugin-data>`,
  "matrix/m1.xml": "<mt-plugin-data/>",
  "publish-profiles/p1.xml": "<publish-profile/>",
};
const zip = makeZip(files, ["languages/en.xml"]);

const sv: ContentLanguage = { uuid: "r-sv", name: "Svenska", locale: "sv_SE" };
const en: ContentLanguage = { uuid: "r-en", name: "English", locale: "en_GB" };

const titlesOf = (body: Record<string, unknown> | undefined) =>
  Object.fromEntries(
    Object.entries(body?.titles as Record<string, { title: string }>).map(([k, v]) => [k, v.title]),
  );
const created = (calls: Call[], kind: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(`/${kind}`));

describe("default content of a new repository", () => {
  it("titles everything in each language of the repository", async () => {
    const { client, calls } = repository();
    const report = await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    expect(report.created).toEqual({ descriptionType: 2, documentType: 1, layerType: 2, query: 1 });
    expect(titlesOf(created(calls, "description-types")[0]?.body)).toEqual({
      "r-sv": "Beskrivning",
      "r-en": "Description",
    });
    expect(titlesOf(created(calls, "layer-types")[0]?.body)).toEqual({
      "r-sv": "Noteringar",
      "r-en": "Notes",
    });
  });

  it("gives an English-only repository English titles, and a Swedish one Swedish", async () => {
    const english = repository();
    await applyDefaultContent(english.client, "repo", zip, [en], "standard-4.5");
    expect(titlesOf(created(english.calls, "document-types")[0]?.body)).toEqual({
      "r-en": "Checklist",
    });
    const swedish = repository();
    await applyDefaultContent(swedish.client, "repo", zip, [sv], "standard-4.5");
    expect(titlesOf(created(swedish.calls, "document-types")[0]?.body)).toEqual({
      "r-sv": "Checklista",
    });
  });

  it("matches a language by its code when the name is different, and falls back to English", async () => {
    const { client, calls } = repository();
    const german: ContentLanguage = { uuid: "r-de", name: "Deutsch", locale: "de_DE" };
    const british: ContentLanguage = { uuid: "r-uk", name: "British English", locale: "en_GB" };
    await applyDefaultContent(client, "repo", zip, [german, british], "standard-4.5");
    expect(titlesOf(created(calls, "document-types")[0]?.body)).toEqual({
      "r-de": "Checklist",
      "r-uk": "Checklist",
    });
  });

  it("sends the connections and layer settings the API wants, and no summary", async () => {
    const { client, calls } = repository();
    await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    const [first, status] = created(calls, "description-types");
    expect(first?.body).toMatchObject({
      dataType: "se.conciliate.rich.text",
      inputType: "rich-text-editor",
      icon: "icon:x",
      connectedTo: [
        { type: "MODEL", position: 0, hidden: "" },
        { type: "ROLE", position: 1, hidden: "" },
      ],
    });
    expect(JSON.stringify(status?.body)).not.toContain("Not sent");
    expect(created(calls, "layer-types")[0]?.body).toMatchObject({
      zOrder: 0,
      modelType: "PROCESS_MODEL",
      objectTypes: "NOTE;RISK;",
      ikon: "icon:a",
    });
  });

  it("keeps layer types of the same title apart when the kind of model differs", async () => {
    const { client } = repository();
    const report = await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    expect(report.created.layerType).toBe(2);
  });

  it("reuses a description type the repository already has, and points the queries at it", async () => {
    const { client, calls } = repository({
      "description-types": [
        {
          uuid: "own",
          titles: { "r-sv": { title: "Beskrivning" }, "r-en": { title: "Description" } },
        },
      ],
    });
    const report = await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    expect(report.reused.descriptionType).toBe(1);
    expect(report.created.descriptionType).toBe(1);
    const query = created(calls, "plugin-data")[0]?.body;
    expect(query?.textContent).toContain('desc="own"');
  });

  it("rewrites what the queries refer to and creates them as plugin data", async () => {
    const { client, calls } = repository();
    await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    const query = created(calls, "plugin-data")[0]?.body;
    expect(query).toMatchObject({ plugin: "prov", key: "query", root: true });
    expect(query?.textContent).toMatch(/^<q type="new-\d+" sv="r-sv" desc="new-\d+"\/>$/);
  });

  it("does not make matrices or publish profiles, and says so", async () => {
    const { client, calls } = repository();
    const report = await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    expect(report.skipped).toEqual([
      "1 matrices (not created through the API)",
      "1 publish profile(s) (the API cannot create them)",
    ]);
    expect(calls.some((c) => c.path.includes("matri"))).toBe(false);
  });

  it("can run again without making anything twice", async () => {
    const { client } = repository();
    await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    const again = await applyDefaultContent(client, "repo", zip, [sv, en], "standard-4.5");
    expect(again.created).toEqual({ descriptionType: 0, documentType: 0, layerType: 0, query: 0 });
    expect(again.reused).toEqual({ descriptionType: 2, documentType: 1, layerType: 2, query: 1 });
  });

  it("reports an item the server refuses and goes on with the rest", async () => {
    const { client } = repository();
    const refusing = {
      async request(call: Call) {
        if (call.method === "POST" && call.path.endsWith("/document-types")) {
          throw new Error("HTTP 400");
        }
        return (client as unknown as { request: (c: Call) => Promise<unknown> }).request(call);
      },
    } as unknown as TwoC8Client;
    const report = await applyDefaultContent(refusing, "repo", zip, [sv, en], "standard-4.5");
    expect(report.failed).toEqual([
      { kind: "documentType", title: "Checklista", error: "HTTP 400" },
    ]);
    expect(report.created.layerType).toBe(2);
  });
});

describe("the bundled standard-4.5 content", () => {
  it("is found next to the knowledge pack and holds what the UI adds", async () => {
    const bundled = readBundledContent();
    const { client } = repository();
    const report = await applyDefaultContent(client, "repo", bundled, [sv, en], "standard-4.5");
    expect(report.created).toEqual({
      descriptionType: 3,
      documentType: 3,
      layerType: 12,
      query: 8,
    });
    expect(report.failed).toEqual([]);
    expect(report.skipped[0]).toMatch(/2 matrices/);
  });

  it("is found in the application's own knowledge pack when KNOWLEDGE_DIR has none", () => {
    const elsewhere = path.dirname(fileURLToPath(import.meta.url));
    expect(readBundledContent(elsewhere).length).toBeGreaterThan(1000);
  });
});
