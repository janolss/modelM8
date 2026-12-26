import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { imsSchema, prepareImsModel, readImsProposal } from "./ims-proposal.js";

function fixture(file: string) {
  return JSON.parse(
    readFileSync(new URL(`../../docs/dev/ims-v1.${file}.json`, import.meta.url), "utf8"),
  );
}
const { valid, invalid } = fixture("cases");
const types = [
  "PROCESS",
  "ACTIVITY",
  "CORE_DOCUMENT",
  "REQUIREMENT",
  "ROLE",
  "APPLICATION",
  "BUSINESS_OBJECT",
  "OR",
];
it("ships the current schema", () => expect(imsSchema).toEqual(fixture("schema")));
for (const [path, value, code] of invalid) {
  it(`rejects ${path} with ${code}`, () => {
    const copy = structuredClone(valid);
    const keys = path.split("/");
    const key = keys.pop();
    keys.reduce((obj, k) => obj[k], copy)[key] = value;
    expect(() => readImsProposal(copy)).toThrow(code);
  });
}
it("keeps typed references through round trips and renames", () => {
  const p = readImsProposal(valid);
  expect(p).toEqual(valid);
  p.activities[0].title = "Ändra anmälan";
  const model = prepareImsModel(JSON.parse(JSON.stringify(p)), types);
  expect(model.activities[0].controlledBy.map((o) => o.id)).toEqual(["d1", "k1"]);
  expect(model.activities[1].controlledBy).toEqual([]);
  expect(model.activities[1].usedBy[0].id).toBe("d1");
  expect(model.activities[0].inputs).toEqual(["b1"]);
  expect(model.activities[0].outputs).toEqual(["b2"]);
  expect(model.activities[1].outputs).toEqual(["b3"]);
  expect(model.relations).toEqual(p.relations);
  expect(() =>
    prepareImsModel(
      p,
      types.filter((t) => t !== "REQUIREMENT"),
    ),
  ).toThrow("missing-symbol-type: requirement");
});
it("stores open questions but blocks publication", () => {
  const p = readImsProposal({
    ...valid,
    openQuestions: [{ id: "q", target: "a1", field: "title", question: "Namn?" }],
  });
  expect(() => prepareImsModel(p, types)).toThrow("incomplete-draft");
});
