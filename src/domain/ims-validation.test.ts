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
it("rejects translated imperatives before drawing and accepts their infinitives", () => {
  const p = sample();
  p.language = "en_GB";
  p.title = "Sell managed services";
  p.activities[0].title = "Prepare proposal";
  p.titles = { sv_SE: "Sälj hanterade tjänster" };
  p.activities[0].titles = { sv_SE: "Förbered förslag" };
  const faults = (copy: ImsProposal) =>
    validateIms(pack, copy).findings.filter(
      (finding) => finding.severity === "error" && finding.code === "title-verb-form",
    );
  expect(faults(p)).toHaveLength(2);
  p.titles.sv_SE = "Sälja hanterade tjänster";
  p.activities[0].titles.sv_SE = "Förbereda förslag";
  expect(faults(p)).toEqual([]);
  p.activities[0].titles.sv_SE = p.activities[0].title;
  expect(faults(p)).toEqual([]);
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
it("points out a foreign role name but stops a foreign activity title", () => {
  const p = sample();
  const role = p.objects.find((o) => o.type === "role");
  if (!role) throw new Error("no role in the sample");
  role.title = "Major Incident Manager";
  const named = () =>
    validateIms(pack, p)
      .findings.filter((f) => f.code === "title-language")
      .map((f) => [f.severity, f.path]);
  expect(named()).toEqual([["warning", `${role.id}/title`]]);
  expect(validateIms(pack, p).ok).toBe(true);
  p.activities[0].title = "Kontakta Major Incident Manager";
  expect(named()).toContainEqual(["warning", "a1/title"]);
  p.activities[0].title = "Review the report";
  expect(named()).toContainEqual(["review", "a1/title"]);
});
it("reports long translations for review without blocking drawing", () => {
  const p = sample();
  p.activities[0].titles = {
    en_GB: "Register all incoming applications for further examination",
  };
  const report = validateIms(pack, p);
  expect(report.ok).toBe(true);
  expect(report.findings).toContainEqual(
    expect.objectContaining({
      code: "title-length",
      severity: "review",
      path: "a1/titles/en_GB",
    }),
  );
});

it("warns of a result that repeats its activity without stopping it, and of no other finished state", () => {
  const p = sample();
  const [first] = p.activities;
  const given = p.relations.find((r) => r.type === "FLOW" && r.from === first?.id);
  const result = p.objects.find((o) => o.id === given?.to);
  if (!first || !result) throw new Error("sample has no result");
  first.title = "Produktionssätta förändring";
  const echo = (title: string) => {
    result.title = title;
    return validateIms(pack, p).findings.find((f) => f.code === "status-echo")?.severity;
  };
  expect(echo("Genomförd förändring")).toBeUndefined();
  expect(echo("Produktionssatt förändring")).toBe("warning");
});
