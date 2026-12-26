import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { type ImsProposal, readImsProposal } from "./ims-proposal.js";
import { validateIms } from "./ims-validation.js";

const pack = loadMethodologyPack();
const sample = () =>
  readImsProposal(
    JSON.parse(readFileSync(new URL("../../docs/dev/ims-v1.cases.json", import.meta.url), "utf8"))
      .valid,
  );
it("accepts typed reuse and is read-only", () => {
  const p = sample();
  p.objects[5].title = p.objects[3].title;
  p.relations.push({ ...p.relations[4], id: "shared", to: "a2" });
  const frozen = structuredClone(p);
  expect(validateIms(pack, p).ok).toBe(true);
  expect(p).toEqual(frozen);
});
it.each<[string, (p: ImsProposal) => void]>([
  ["reversed", (p) => Object.assign(p.relations[4], { from: "a1", to: "k1" })],
  [
    "wrong-relation",
    (p) => {
      p.relations[3].type = "FLOW";
    },
  ],
  [
    "misclassified-requirement",
    (p) => {
      p.objects[6].type = "core_document";
    },
  ],
  [
    "unplaced-object",
    (p) => {
      p.relations = p.relations.filter((r) => r.from !== "app1");
    },
  ],
  [
    "business-object-repeated",
    (p) => {
      p.objects[7].title = p.objects[0].title;
    },
  ],
  ["duplicate-relation", (p) => p.relations.push({ ...p.relations[0], id: "dup" })],
  [
    "activity-io",
    (p) => {
      p.relations = p.relations.filter((r) => r.from !== "a1");
    },
  ],
  [
    "gateway-paths",
    (p) => {
      p.relations = p.relations.filter((r) => r.from !== "g1" || r.to === "a1");
    },
  ],
  ["unreachable", (p) => p.activities.push({ ...p.activities[0], id: "island" })],
  [
    "title-length",
    (p) => {
      p.activities[0].titles = {
        en_GB: "Register all incoming applications for further examination",
      };
    },
  ],
])("blocks %s with locations", (code, edit) => {
  const p = sample();
  edit(p);
  for (let i = 0; i < 2; i++) {
    const result = validateIms(pack, p);
    expect(result.ok).toBe(false);
    expect(result.findings.find((f) => f.code === code)).toMatchObject({
      severity: "error",
      path: expect.any(String),
      expected: expect.any(String),
      fixes: [expect.any(String)],
      evidence: ["s1"],
    });
  }
});
it("flags lost conditions and units even when the remaining text is verbatim", () => {
  const p = sample();
  p.objects[6].statement = "Anmälan ska registreras";
  const result = validateIms(pack, p);
  expect(result.needsReview).toBe(true);
  expect(result.findings.map((f) => f.code)).toContain("requirement-fidelity");
});
