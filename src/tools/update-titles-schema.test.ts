import { describe, expect, it } from "vitest";
import { z } from "zod";
import { registerWriteTools } from "./write-tools.js";

function inputSchemaOf(tool: string): z.ZodType {
  const found: Record<string, z.ZodRawShape | z.ZodType> = {};
  const server = {
    registerTool(name: string, definition: { inputSchema: z.ZodRawShape }) {
      found[name] = definition.inputSchema;
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: only the registration is exercised
  registerWriteTools(server as any, { writer: {} } as any);
  const schema = found[tool];
  return schema instanceof z.ZodType ? schema : z.object(schema);
}

const repositoryId = "9e64a4e2-c8ed-4483-8a40-0d0ed3117ca6";
const symbolId = "c9220693-5c3a-4788-acba-fa0262e6433c";
const swedish = "f22ee0de-2836-42d5-a436-02798f47d264";

describe("update_titles input", () => {
  it("takes extra titles keyed by language UUID", () => {
    const schema = inputSchemaOf("update_titles");
    const parsed = schema.safeParse({
      repositoryId,
      items: [{ symbolId, title: "Sales", titles: { [swedish]: "Försäljning" } }],
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses locale codes as keys, which 2c8 answers with a bare 400", () => {
    const schema = inputSchemaOf("update_titles");
    const item = schema.safeParse({
      repositoryId,
      languageId: swedish,
      items: [{ symbolId, title: "Sales", titles: { en_US: "Sales" } }],
    });
    const top = schema.safeParse({
      repositoryId,
      languageId: swedish,
      modelId: symbolId,
      title: "Sales",
      titles: { en_US: "Sales", sv_SE: "Försäljning" },
    });
    expect(item.success).toBe(false);
    expect(top.success).toBe(false);
  });
});
