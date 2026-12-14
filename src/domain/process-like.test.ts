import { describe, expect, it } from "vitest";
import { ProcessReader } from "./process-reader.js";

type Findings = Array<{ id: string; titles: string[] }>;

/** The private check, with the repository's models given instead of read from 2c8. */
async function check(activities: string[], models: Array<{ uuid: string; title: string }>) {
  const reader = new ProcessReader({} as never);
  reader.findModels = async () => ({
    models: models.map((m) => ({ uuid: m.uuid, titles: { sv: { title: m.title } } })),
    totalKnown: true,
    complete: true,
  });
  return (await (
    reader as unknown as {
      processLikeFindings: (args: object, activities: object[]) => Promise<Findings>;
    }
  ).processLikeFindings(
    { repositoryId: "r", modelId: "this" },
    activities.map((title) => ({ title })),
  )) as Findings;
}

describe("activity-looks-like-process", () => {
  const models = [
    { uuid: "this", title: "Registrera order" },
    { uuid: "other", title: "Utveckla säker plattform" },
    { uuid: "third", title: "Leverera projekt till kund" },
  ];

  it("warns about umbrella verbs and titles of other process models", async () => {
    const found = await check(
      ["Hantera incidenter", "utveckla säker plattform", "Leverera projekt", "Skicka faktura"],
      models,
    );
    expect(found.map((f) => f.id)).toEqual(["activity-looks-like-process"]);
    expect(found[0]?.titles).toEqual(["Hantera incidenter", "utveckla säker plattform"]);
  });

  it("leaves ordinary steps alone, also one named as the model they are in or its copy", async () => {
    const copy = { uuid: "copy", title: "Registrera order" };
    expect(
      await check(["Registrera order", "Leverera projekt", "Skicka faktura"], [...models, copy]),
    ).toEqual([]);
  });
});
