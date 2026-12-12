import { describe, expect, it } from "vitest";
import { cleanVertexFields, withIgnoredFields } from "./vertex-fields.js";

describe("vertex fields", () => {
  it("keeps valid names, also in another case, and leaves out unknown ones", () => {
    expect(cleanVertexFields("uuid,x,y,symbol,symbolType")).toEqual({
      fields: "uuid,x,y,symbol",
      ignored: ["symbolType"],
    });
    expect(cleanVertexFields("UUID, Symbol.Titles.Title")).toEqual({
      fields: "uuid,symbol.titles.title",
      ignored: [],
    });
  });

  it("asks for the default fields when none of the names is valid", () => {
    expect(cleanVertexFields("label,symbolsizes")).toEqual({
      fields: undefined,
      ignored: ["label", "symbolsizes"],
    });
    expect(cleanVertexFields(undefined)).toEqual({ fields: undefined, ignored: [] });
    expect(cleanVertexFields("  ")).toEqual({ fields: undefined, ignored: [] });
  });

  it("tells the caller what was left out", () => {
    const result = withIgnoredFields({ data: [] }, ["label"]) as { ignoredFields: string[]; note: string };
    expect(result.ignoredFields).toEqual(["label"]);
    expect(result.note).toContain("label");
    expect(withIgnoredFields({ data: [] }, [])).toEqual({ data: [] });
    expect(withIgnoredFields("text", ["x"])).toBe("text");
  });
});
