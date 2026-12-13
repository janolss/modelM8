import { describe, expect, it } from "vitest";
import { decodeEntities, descend, elements, parseXml } from "./xml.js";

describe("parseXml", () => {
  it("reads elements, attributes, text and entities", () => {
    const root = parseXml(
      `<?xml version="1.0" encoding="utf-8"?><a xmlns="urn:x" id="1"><!-- c --><b language="sv">M&#246;te &amp; mer</b><b language="en"/><c><![CDATA[<raw>]]></c></a>`,
    );
    expect(root.name).toBe("a");
    expect(root.attrs).toEqual({ id: "1" });
    expect(elements(root, "b").map((b) => b.attrs.language)).toEqual(["sv", "en"]);
    expect(descend(root, "b")?.text).toBe("Möte & mer");
    expect(descend(root, "c")?.text).toBe("<raw>");
  });

  it("decodes text that has been escaped twice, as saved queries are", () => {
    const outer = parseXml(`<t>&lt;x a=&quot;1&quot;&gt;</t>`).text;
    expect(outer).toBe('<x a="1">');
    expect(decodeEntities("&amp;lt;")).toBe("&lt;");
  });

  it("refuses a doctype, an unclosed element and a document without elements", () => {
    expect(() => parseXml(`<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>`)).toThrow(/doctype/);
    expect(() => parseXml("<a><b></a>")).toThrow();
    expect(() => parseXml("just text")).toThrow();
  });
});
