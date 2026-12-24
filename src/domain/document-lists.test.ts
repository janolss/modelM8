import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { createDocumentList, documentListContent } from "./document-lists.js";

const args = {
  repositoryId: "repo",
  documentTypeId: "type-1",
  titles: { sv: "Anvisningar", en: "Work instructions" },
  sortBy: { uuid: "sv", locale: "sv_SE" },
};

function client(stored: Array<Record<string, unknown>>) {
  const posted: Array<Record<string, unknown>> = [];
  return {
    posted,
    client: {
      async request(call: {
        method?: string;
        path: string;
        pathParams?: Record<string, string>;
        body?: Record<string, unknown>;
      }) {
        if (call.path.endsWith("/text-content")) {
          return stored.find((e) => e.uuid === call.pathParams?.pluginDataId)?.textContent;
        }
        if (call.method !== "POST") return { data: stored.map(({ textContent, ...e }) => e) };
        posted.push(call.body as Record<string, unknown>);
        stored.push({ uuid: "new", ...call.body });
        return { uuid: "new" };
      },
    } as unknown as TwoC8Client,
  };
}

describe("the saved list of a document type", () => {
  it("selects only the documents of the type, sorted by title", () => {
    const content = documentListContent("type-1", args.titles, args.sortBy);
    expect(content).toContain("mt.filter.docTypes&#34;&gt;type-1&lt;/document-filter");
    expect(content).toContain("sort-by&gt;mt.title&lt;");
    expect(content).toContain("include-no-document-types&gt;false&lt;");
    expect(content).toContain("sort-locale&gt;sv-SE&lt;");
    expect(content).toContain('<title language="en" value="Work instructions"/>');
  });

  it("reuses a list that 2c8 made itself", async () => {
    const own =
      '<entity><annotated><field-value name="queryXML" value="&lt;sub-query&gt;&lt;document-filter filter-type=&quot;mt.filter.docTypes&quot;&gt;type-1&lt;/document-filter&gt;&lt;/sub-query&gt;"/></annotated></entity>';
    const { client: fake, posted } = client([{ uuid: "default", key: "query", textContent: own }]);
    expect(await createDocumentList(fake, args)).toEqual({ uuid: "default", reused: true });
    expect(posted).toHaveLength(0);
  });

  it("is created once", async () => {
    const { client: fake, posted } = client([]);
    expect(await createDocumentList(fake, args)).toEqual({
      uuid: "new",
      reused: false,
    });
    expect(await createDocumentList(fake, args)).toEqual({
      uuid: "new",
      reused: true,
    });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ key: "query", root: true });
  });
});
