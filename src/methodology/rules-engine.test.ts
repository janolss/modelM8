import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "./loader.js";
import {
  checkBusinessObjectValue,
  checkNaming,
  classifyUsedBy,
  documentWordKind,
  getMethodologyTopic,
  isBusinessObjectStatusEcho,
  isCompoundPerformerTitle,
  isJointName,
} from "./rules-engine.js";

describe("rules-engine naming", () => {
  const pack = loadMethodologyPack();

  it("checkNaming accepts infinitive activity titles", () => {
    const ok = checkNaming(pack, "activity", "Registrera order");
    expect(ok.pass).toBe(true);
  });

  it("detects status-echo BO titles", () => {
    expect(isBusinessObjectStatusEcho("Godkänd order", "Godkänna order")).toBe(true);
    expect(isBusinessObjectStatusEcho("Orderbekräftelse", "Registrera order")).toBe(false);
  });

  it("checkBusinessObjectValue fails on status echoes", () => {
    const bad = checkBusinessObjectValue(pack, "Dokumenterad risk", "Dokumentera risk");
    expect(bad.pass).toBe(false);
    expect(bad.hint).toMatch(/value|artefact|capability/i);

    const good = checkBusinessObjectValue(pack, "Riskanalys", "Dokumentera risk");
    expect(good.pass).toBe(true);
  });

  it("flags dual-actor performer titles joined by och", () => {
    expect(isCompoundPerformerTitle("Projektägare och Projektkontoret")).toBe(true);
    expect(isCompoundPerformerTitle("Dokument¬ägare och kvalitets¬funktion")).toBe(true);
    expect(isCompoundPerformerTitle("Hälso- och sjukvårdschef")).toBe(false);
    expect(isCompoundPerformerTitle("Projektägare")).toBe(false);

    const bad = checkNaming(pack, "role", "Projektägare och Projektkontoret");
    expect(bad.pass).toBe(false);
    expect(bad.hint).toMatch(/two performer|RACI/i);

    const coordinated = checkNaming(pack, "position", "Hälso- och sjukvårdschef");
    expect(coordinated.pass).toBe(true);
  });

  it("get_methodology(raci) surfaces compound-performer guidance", () => {
    const topic = getMethodologyTopic(pack, "raci") as { kind?: string; summary?: string };
    expect(topic.kind).toBe("raci");
    expect(topic.summary).toMatch(/och/i);
  });
});

describe("method checks that used to live in the calling tool", () => {
  const pack = loadMethodologyPack();

  it("flags a business object that is the participle of the activity's verb", () => {
    for (const [bo, act] of [
      ["Bedömd förfrågan", "Bedöma förfrågan"],
      ["Prissatt offert", "Prissätta uppdraget"],
      ["Skickad offert", "Skicka offert"],
      ["Kvalificerad möjlighet", "Kvalificera möjlighet"],
    ] as const) {
      const c = checkBusinessObjectValue(pack, bo, act);
      expect(c.pass, bo).toBe(false);
      expect(c.rule).toBe("status-echo");
    }
    expect(checkBusinessObjectValue(pack, "Offert", "Ta fram offert").pass).toBe(true);
    expect(checkBusinessObjectValue(pack, "Offertunderlag", "Bedöma förfrågan").pass).toBe(true);
    expect(checkBusinessObjectValue(pack, "Resultat av analysen", "Analysera behov").rule).toBe(
      "status-echo",
    );
  });

  it("does not treat a document as a business object", () => {
    const c = checkBusinessObjectValue(pack, "Standardoffertmall", "Ta fram offert");
    expect(c.pass).toBe(false);
    expect(c.rule).toBe("document-as-object");
    expect(checkBusinessObjectValue(pack, "Offert", "Ta fram offert").pass).toBe(true);
  });

  it("tells documents from systems by whole words, in Swedish and English", () => {
    expect(documentWordKind("Account plan template")).toBe("support");
    expect(documentWordKind("Offertmall")).toBe("support");
    expect(documentWordKind("Prispolicy")).toBe("governing");
    expect(documentWordKind("Plattform")).toBeUndefined();
    expect(documentWordKind("Pricing policy")).toBe("governing");
    expect(classifyUsedBy("Account plan template")).toBe("core_document");
    expect(classifyUsedBy("Checklista onboarding")).toBe("core_document");
    for (const system of ["Contact Manager", "Practice Manager", "Contract Hub", "CRM-systemet"]) {
      expect(classifyUsedBy(system), system).toBe("application");
    }
  });

  it("flags two symbols in one name for systems and documents, not coordinated compounds", () => {
    expect(isJointName("CRM och ERP")).toBe(true);
    expect(isJointName("CRM / ERP")).toBe(true);
    expect(isJointName("Hälso- och sjukvårdssystem")).toBe(false);
    expect(checkNaming(pack, "application", "CRM och ERP").rule).toBe("joint-name");
    expect(checkNaming(pack, "application", "Offertmall och prislista").pass).toBe(false);
    expect(checkNaming(pack, "application", "Cinode CRM").pass).toBe(true);
  });

  it("flags a document filed as an application", () => {
    const c = checkNaming(pack, "application", "Offer template");
    expect(c.pass).toBe(false);
    expect(c.rule).toBe("document-as-application");
  });

  it("flags titles that are sentences", () => {
    const long = checkNaming(
      pack,
      "activity",
      "Registrera kundens beställning i ordersystemet enligt rutinen",
    );
    expect(long.pass).toBe(false);
    expect(long.rule).toBe("title-length");
    expect(checkNaming(pack, "activity", "Registrera beställning").pass).toBe(true);
  });
});
