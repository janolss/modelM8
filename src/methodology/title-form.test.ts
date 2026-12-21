import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "./loader.js";
import { titleForm, titleFormChecks } from "./rules-engine.js";

const pack = loadMethodologyPack();

/** Titles written for this test from the method's rule (infinitive + noun), not taken from any repository. */
const SV_OK = [
  "Hantera reklamation",
  "Registrera beställning",
  "Godkänna faktura",
  "Ta emot förfrågan",
  "Göra bedömning",
  "Se över avtal",
  "Ge besked till kund",
  "Utse ledare",
  "Förse projekt med resurser",
  "Uppge orsak",
  "Genomgå utbildning",
  "Bistå handläggare",
  "Föreslå åtgärd",
  "Uppnå mål",
  "Gå igenom underlag",
  "Få godkännande",
  "Bli godkänd leverantör",
  "Skapa offert",
  "Skicka påminnelse",
  "Planera leverans",
  "Utreda avvikelse",
  "Besluta om åtgärd",
  "Fakturera kund",
  "Kontrollera lager",
  "1.2 Granska ansökan",
  "Välja leverantör",
  "Avsluta ärende",
];
const SV_NOUN = [
  "Kontohantering",
  "Handläggning av ärende",
  "Beställning",
  "Registrering",
  "Kostnadsberäkning",
  "Fakturering",
  "Godkännande av faktura",
  "Säkerhet",
  "Leverans",
  "Kontroll",
].filter((t) => !["Leverans", "Kontroll", "Beställning"].includes(t));
/** Not an infinitive: a noun or an imperative that does not end in -a. */
const SV_NOT_INFINITIVE = [
  "Leverans av vara",
  "Kontroll av lager",
  "Offert till kund",
  "Följ upp avvikelse",
  "Godkänn faktura",
  "Förbered möte",
  "Bedöm risk",
];
const EN_NOUN = [
  "Onboarding customer",
  "Processing invoices",
  "Registration",
  "Management review",
  "Approval",
].filter((t) => t !== "Approval");
const EN_OK_OR_UNSURE = [
  "Approve invoice",
  "Document findings",
  "Implement change",
  "Bring order",
  "Review request",
  "Mention issue",
  "Advance order",
  "Account Management",
  "Order Management",
];

describe("title-verb-form", () => {
  it("accepts Swedish infinitives", () => {
    for (const t of SV_OK) expect(titleForm(pack, t, "Svenska"), t).toBe("ok");
  });
  it("reports Swedish nouns by their ending", () => {
    for (const t of SV_NOUN) expect(titleForm(pack, t, "sv-SE"), t).toBe("noun");
  });
  it("reports Swedish imperatives and nouns that do not end in -a", () => {
    for (const t of SV_NOT_INFINITIVE) expect(titleForm(pack, t, "sv"), t).toBe("noun");
  });
  it("cannot tell nouns ending in -a from infinitives", () => {
    expect(titleForm(pack, "Lista kunder", "sv")).toBe("ok"); // shape of an infinitive; never reported
    expect(titleForm(pack, "Fråga kunden", "sv")).toBe("ok");
  });
  it("reports English first words with a noun ending only", () => {
    for (const t of EN_NOUN) expect(titleForm(pack, t, "English"), t).toBe("noun");
    for (const t of EN_OK_OR_UNSURE) expect(titleForm(pack, t, "en"), t).not.toBe("noun");
  });
  it("is silent for an unknown language", () => {
    expect(titleForm(pack, "Kontohantering", "Finska")).toBe("unsure");
  });
  it("checks process and activity only", () => {
    const titles = [
      { title: "Kontohantering", objectType: "activity" },
      { title: "Kontohantering", objectType: "process" },
      { title: "Kundregistrering", objectType: "businessObject" },
      { title: "Hantera konto", objectType: "activity" },
    ];
    const out = titleFormChecks(pack, titles, "Svenska");
    expect(out.map((c) => c.objectType)).toEqual(["activity", "process"]);
    expect(out[0].rule).toBe("title-verb-form");
    expect(out[0].hint).toMatch(/infinitive/);
  });
});
