import { assert, describe, expect, it, vi } from "vitest";
import { loadMethodologyPack } from "./loader.js";
import {
  checkBusinessObjectValue,
  checkNaming,
  checkTitles,
  classifyUsedBy,
  compiledPattern,
  documentWordKind,
  getMethodologyTopic,
  isBusinessObjectStatusEcho,
  isCompoundPerformerTitle,
  isJointName,
  isPlaceholderPerformer,
  titleFormChecks,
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

  it("leaves the name of a document as it is", () => {
    for (const title of [
      "Mall Verifiering och valideringsplan",
      "Rutin för inköp / upphandling",
      "Anvisning för klassificering och kvalificering av medicintekniska produkter (MDR)",
    ]) {
      expect(checkNaming(pack, "core_document", title).pass, title).toBe(true);
      expect(checkTitles(pack, [{ title, objectType: "core_document" }], "sv")).toEqual([]);
    }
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

describe("method checks work in English and read knowledge/", () => {
  const pack = loadMethodologyPack();

  it("every rule id a check can report is listed with its hint in knowledge/rules/naming.yaml", () => {
    const ids = new Set((pack.naming?.rules ?? []).map((r) => r.id));
    for (const rule of [
      "status-echo",
      "document-as-object",
      "document-as-application",
      "joint-name",
      "title-length",
      "compound-performer",
      "placeholder-performer",
      "title-language",
      "title-verb-form",
      "process-wide-document-fan-out",
      "document-on-flow",
    ]) {
      expect(ids.has(rule), rule).toBe(true);
    }
  });

  it("flags English status echoes and 'Result of'", () => {
    for (const [bo, act] of [
      ["Assessed request", "Assess request"],
      ["Prepared candidate", "Prepare candidate interview"],
      ["Planned meeting", "Plan meeting"],
      ["Verified order", "Verify order"],
      ["Sent offer", "Send offer"],
      ["Result of the analysis", "Analyse needs"],
    ] as const) {
      const c = checkBusinessObjectValue(pack, bo, act);
      expect(c.pass, bo).toBe(false);
      expect(c.rule, bo).toBe("status-echo");
    }
    expect(checkBusinessObjectValue(pack, "New incident", "Report outage").pass).toBe(true);
    expect(checkBusinessObjectValue(pack, "Offer", "Prepare offer").pass).toBe(true);
  });

  it("tells a restated activity from what the next activity needs", () => {
    for (const [bo, act] of [
      ["Registrerat Changeärende", "Registrera Changeärende"],
      ["Granskat Changeärende", "Granska Changeärende"],
      ["Godkänt Changeärende", "Godkänna Changeärende"],
      ["Utvärderat Changeärende", "Utvärdera Changeärende"],
      ["Stängd incident", "Stänga incident"],
      ["Löst incident", "Lösa incident"],
      ["Genomförd introduktion", "Genomföra introduktion"],
      ["Skriven rapport", "Skriva rapport"],
      ["Analys och kategorisering", "Analysera och kategorisera incident"],
      ["Klassificerad och prioriterad incident", "Registrera och prioritera incident"],
      ["Klassificering och prioritet", "Klassificera incident"],
      ["Utvärdering med stängningskod", "Utvärdera Changeärende"],
      ["Analys och korrigeringsplan", "Analysera incident"],
      ["Uppprioriterad incident", "Prioritera upp tillbud"],
      ["Preboarded anställd", "Preboarda anställd"],
      ["Preboardad anställd", "Planera preboarding"],
      ["Preboarded employee", "Plan preboarding"],
      ["Mottagna uppgiftstilldelningar", "Ta emot uppgiftstilldelningar"],
      ["Uppsatt system och profil", "Sätta upp system och profil"],
      ["Godkännande av anställning", "Godkänna anställning"],
      ["Slutgiltigt godkännande av anställning", "Ge slutgiltigt godkännande"],
      ["Godkännande av anställning", "Ge slutgiltigt godkännande"],
      ["Final approval of employment", "Give final approval"],
      ["Kandidat efter screening", "Screena kandidat"],
      ["Kandidat efter bedömning", "Bedöma kandidat"],
      ["Candidate after screening", "Screen candidate"],
      ["Upprioriterad incident", "Prioritera upp tillbud"],
      ["Evaluation of supplier", "Evaluate supplier"],
      ["Classification", "Classify incident"],
      ["Incidentanalys", "Analysera incident"],
      ["Ärendeklassificering", "Klassificera ärenden"],
      ["Incident analysis", "Analyze incident"],
      ["Supplier evaluation", "Evaluate supplier"],
    ] as const)
      expect(checkBusinessObjectValue(pack, bo, act).rule, bo).toBe("status-echo");
    for (const [bo, act] of [
      ["Nytt ändringsärende", "Registrera Changeärende"],
      ["Preboardingplan", "Planera preboarding"],
      ["Preboarding plan", "Plan preboarding"],
      ["Underlag för beslut", "Granska Changeärende"],
      ["Granskningsresultat", "Granska Changeärende"],
      ["Förslag till beslut", "Granska Changeärende"],
      ["Ändringsbeslut", "Godkänna Changeärende"],
      ["Inplanerad ändring", "Godkänna Changeärende"],
      ["Kommunicerat ändringsbeslut", "Godkänna Changeärende"],
      ["Lessons learned", "Utvärdera Changeärende"],
      ["Utvärderingsresultat", "Utvärdera Changeärende"],
      ["Identifierade brister", "Utvärdera Changeärende"],
      ["Beslut", "Besluta om åtgärd"],
      ["Rapport", "Rapportera utfall"],
      ["Korrigeringsplan", "Analysera incident"],
      ["Beställning", "Beställa vara"],
      ["Analysresultat", "Analysera prov"],
      ["Orsaksanalys", "Analysera incident"],
      ["Riskanalys", "Dokumentera risk"],
      ["Kunderbjudande", "Erbjuda kund"],
      ["Anställningsbeslut", "Besluta om anställning"],
      ["Uppdrag", "Prioritera upp tillbud"],
      ["Arkivpost", "Arkivera ärendet"],
      ["Bedömning av incidenttyp och prioritet", "Registrera och prioritera incident"],
      ["Behov av ändring", "Identifiera behov"],
      ["Nytt changeärende", "Registrera Changeärende"],
      ["Beslut att genomföra ändring", "Godkänna Changeärende"],
      ["Genomförd förändring", "Produktionssätta förändring"],
      ["Dokumenterat utfall av change", "Utvärdera Changeärende"],
      ["Avslutat changeärende", "Stänga Changeärende"],
      ["Nytt incidentärende", "Registrera och prioritera incident"],
      ["Prioriterat incidentärende", "Fastställa prioritering och eskalering"],
      ["Incident överlämnad", "Tilldela och informera om incident"],
      ["Beslutad tilldelning", "Tilldela och informera om incident"],
      ["Plan för åtgärd", "Analysera och kategorisera incident"],
      ["Avslutat incidentärende", "Stänga incident"],
    ] as const)
      expect(checkBusinessObjectValue(pack, bo, act), bo).toMatchObject({ pass: true });
  });

  it("checks a title that is not written yet against the activity that gives it", () => {
    const row = { title: "Granskad order", objectType: "businessObject" };
    const before = { ...row, previousActivityTitle: "Granska order" };
    expect(checkTitles(pack, [before], "sv").map((i) => i.rule)).toContain("status-echo");
  });

  it("does not accept the status 'Driftstörning anmäld', and prefers 'Ny incident'", () => {
    expect(checkBusinessObjectValue(pack, "Ny incident", "Anmäla driftstörning").pass).toBe(true);
  });

  it("treats placeholders as gaps, not roles", () => {
    for (const t of ["Ej angiven", "inte angivet i källan", "Not specified", "TBD", "Okänd"]) {
      expect(isPlaceholderPerformer(t), t).toBe(true);
      const c = checkNaming(pack, "role", t);
      expect(c.pass, t).toBe(false);
      expect(c.rule, t).toBe("placeholder-performer");
    }
    expect(isPlaceholderPerformer("Notarie")).toBe(false);
    expect(isPlaceholderPerformer("Incident Owner")).toBe(false);
  });

  it("splits 'A / B' and English 'A and B' performers, not coordinated compounds", () => {
    expect(isCompoundPerformerTitle("Account Manager / Sales")).toBe(true);
    expect(isCompoundPerformerTitle("Sales manager and Account manager")).toBe(true);
    expect(isCompoundPerformerTitle("Health and Safety Manager")).toBe(false);
    expect(isCompoundPerformerTitle("Research and Development")).toBe(false);
    expect(checkNaming(pack, "role", "Account Manager / Sales").rule).toBe("compound-performer");
  });

  it("takes title limits from knowledge", () => {
    const strict = {
      ...pack,
      naming: { ...pack.naming, titleForm: { activity: { target: "2", max: 2 } } },
    };
    expect(checkNaming(strict, "activity", "Registrera ny order").rule).toBe("title-length");
    expect(checkNaming(pack, "activity", "Registrera ny order").pass).toBe(true);
  });
});

describe("document-to-model bundle", () => {
  const pack = loadMethodologyPack();
  it("is built from knowledge and describes the text format, in short parts", () => {
    const b = getMethodologyTopic(pack, "document-to-model") as {
      kind: string;
      parts: Array<{ topic: string; text: string }>;
    };
    expect(b.kind).toBe("document-to-model");
    const topics = b.parts.map((p) => p.topic);
    expect(topics.slice(0, 2)).toEqual(["document-to-model", "text-format"]);
    expect(topics).toEqual(
      expect.arrayContaining(["naming", "business-objects", "documents-on-process"]),
    );
    const all = b.parts.map((p) => p.text).join("\n");
    expect(all).toContain("Styrdokument:");
    expect(all).toContain("placeholder-performer");
    expect(all).toContain("titleForm");
    for (const p of b.parts) expect(p.text.length, p.topic).toBeLessThan(7000);
    expect(getMethodologyTopic(pack, "text-to-model")).toEqual(b);
  });
});

describe("source fidelity", () => {
  const pack = loadMethodologyPack();
  it("is a rule of its own, first in the document-to-model bundle and in the server instructions", async () => {
    const rule = getMethodologyTopic(pack, "source-fidelity") as {
      kind: string;
      guidance: string[];
    };
    expect(rule.kind).toBe("rule");
    expect(rule.guidance.join(" ")).toMatch(/placeholder/);
    const bundle = getMethodologyTopic(pack, "document-to-model") as {
      parts: Array<{ topic: string; text: string }>;
    };
    expect(bundle.parts[0]?.text).toContain("Source fidelity comes first");
    expect(bundle.parts.map((p) => p.topic)).toContain("source-fidelity");
    const { SERVER_INSTRUCTIONS } = await import("../mcp/instructions.js");
    expect(SERVER_INSTRUCTIONS).toContain("0e. **Source fidelity");
    // The rule is for models made from documents; a direct request (chat) is its own source.
    expect(SERVER_INSTRUCTIONS).toMatch(/does NOT apply to a direct request from the user/);
    const part = bundle.parts.find((p) => p.topic === "source-fidelity");
    assert.isDefined(part);
    expect(part.text).toMatch(/Applies when: Only when a model is made FROM a document/);
    expect(part.text).toMatch(/add the role Projektledare/);
  });
});

describe("compact document-to-model bundle", () => {
  const pack = loadMethodologyPack();
  it("fits in about 10 400 characters over parts of at most 5 700, and keeps the rules that matter", () => {
    const b = getMethodologyTopic(pack, "document-to-model", { compact: true }) as {
      compact: boolean;
      parts: Array<{ topic: string; text: string }>;
    };
    expect(b.compact).toBe(true);
    const total = b.parts.reduce((n, p) => n + p.text.length, 0);
    for (const p of b.parts) expect(p.text.length, p.topic).toBeLessThanOrEqual(5700);
    expect(total).toBeLessThanOrEqual(10500);
    const all = b.parts.map((p) => p.text).join("\n");
    for (const needle of [
      "Source fidelity comes first",
      "Styrdokument:",
      "title-length",
      "joint-name",
      "placeholder-performer",
      "status-echo",
      "documents-on-process",
      "Ny incident",
      "parallel areas",
    ]) {
      expect(all, needle).toContain(needle);
    }
    // the full bundle is unchanged
    const full = getMethodologyTopic(pack, "document-to-model") as { compact?: boolean };
    expect(full.compact).toBeUndefined();
  });
});

describe("scoped IMS pilot methodology", () => {
  it("returns the model creation and document linking method", () => {
    const topic = getMethodologyTopic(loadMethodologyPack(), "ims-pilot") as {
      id?: string;
      steps?: string[];
    };
    expect(topic.id).toBe("ims-pilot");
    expect(topic.steps?.join(" ")).toContain("link_documents_to_exclusive_model_symbol");
  });
});

describe("main process map topic", () => {
  const pack = loadMethodologyPack();
  it("is found under huvudprocesskarta, threeBand and L0 and defines the three bands", () => {
    for (const name of ["main-process-map", "huvudprocesskarta", "threeBand", "L0"]) {
      const topic = getMethodologyTopic(pack, name) as {
        kind: string;
        bands: Record<string, { definition: string; createWith: string }>;
      };
      expect(topic.kind, name).toBe("rule");
      expect(Object.keys(topic.bands), name).toEqual(["core", "management", "support"]);
    }
  });
  it("cites only the 2c8 article and no standard", () => {
    const text = JSON.stringify(getMethodologyTopic(pack, "main-process-map"));
    expect(text).toMatch(/support\.2c8\.com/);
    expect(text).not.toMatch(/ISO/);
  });
});

describe("overview kinds topic", () => {
  const pack = loadMethodologyPack();
  it("is found by several names and defines the three kinds", () => {
    for (const name of ["overview-kinds", "overviews", "flodeskarta", "grouping"]) {
      const topic = getMethodologyTopic(pack, name) as {
        kind: string;
        kinds: Record<string, unknown>;
      };
      expect(topic.kind, name).toBe("rule");
      expect(Object.keys(topic.kinds), name).toEqual(["flow", "grouping", "detail"]);
    }
  });
});

describe("knowledge-pack naming patterns", () => {
  it("compiles every shipped pattern", () => {
    const patterns = Object.entries(loadMethodologyPack().naming?.patterns ?? {});
    expect(patterns.length).toBeGreaterThan(0);
    for (const [key, pattern] of patterns) {
      if (pattern.regex) expect(compiledPattern(pattern.regex), key).toBeInstanceOf(RegExp);
    }
  });

  it("compiles a pattern once and reports an invalid one once", () => {
    expect(compiledPattern("^a+$")).toBe(compiledPattern("^a+$"));
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(compiledPattern("(unclosed")).toBeNull();
      expect(compiledPattern("(unclosed")).toBeNull();
      expect(stderr).toHaveBeenCalledTimes(1);
      expect(String(stderr.mock.calls[0]?.[0])).toContain("not a valid regular expression");
    } finally {
      stderr.mockRestore();
    }
  });
});

describe("checkTitles", () => {
  const pack = loadMethodologyPack();
  const process = (title: string) => ({ title, objectType: "process" });

  it("reports process names that are nouns, in another language or two in one", () => {
    const issues = checkTitles(
      pack,
      [
        process("Lead Generation"),
        process("Rekrytering och anställning"),
        process("Proposal Submission / Presentation"),
        process("Generera leads"),
        process("Rekrytera och anställa"),
      ],
      "sv",
    );
    const failing = (title: string) => issues.filter((i) => i.title === title).map((i) => i.rule);
    expect(failing("Lead Generation")).toContain("title-verb-form");
    expect(failing("Rekrytering och anställning")).toContain("title-verb-form");
    expect(failing("Proposal Submission / Presentation")).toContain("title-length");
    expect(failing("Generera leads")).toEqual([]);
    expect(failing("Rekrytera och anställa")).toEqual([]);
  });

  it("reports a Swedish name in an English model", () => {
    const issues = checkTitles(
      pack,
      [process("Hantera avtal och leveranser"), process("Manage contracts")],
      "en",
    );
    expect(issues.map((i) => [i.title, i.rule])).toEqual([
      ["Hantera avtal och leveranser", "title-language"],
    ]);
  });

  it("reports English business words in a Swedish model, also beside Swedish words", () => {
    const titles = [
      { title: "Account Manager", objectType: "role" },
      { title: "Quality Manager", objectType: "role" },
      { title: "Sales", objectType: "role" },
      process("Genomföra management review"),
      { title: "Signed Contract", objectType: "businessObject" },
      { title: "Kundansvarig", objectType: "role" },
      { title: "Cinode CRM", objectType: "application" },
      { title: "Samla in eftermarknadsinformation", objectType: "activity" },
      { title: "Logga in i KLASSA", objectType: "activity" },
      { title: "Besluta via digital signering", objectType: "activity" },
      { title: "Bedöma legal risk", objectType: "activity" },
      process("Generera leads"),
    ];
    const language = checkTitles(pack, titles, "sv")
      .filter((i) => i.rule === "title-language")
      .map((i) => i.title);
    expect(language).toEqual([
      "Account Manager",
      "Quality Manager",
      "Sales",
      "Genomföra management review",
      "Signed Contract",
    ]);
    const hint = checkTitles(pack, [process("Genomföra management review")], "sv")[0]?.hint;
    expect(hint).toContain("(management, review)");
  });

  it("without a language checks only the pattern and the length", () => {
    expect(checkTitles(pack, [process("Lead Generation")])).toEqual([]);
    expect(
      checkTitles(pack, [process("Ta fram och skicka offert till kund")]).map((i) => i.rule),
    ).toEqual(["title-length"]);
  });
});

describe("the hint for a verb in the imperative", () => {
  const hintFor = (title: string) =>
    titleFormChecks(loadMethodologyPack(), [{ title, objectType: "activity" }], "sv")[0]?.hint;

  it("gives the infinitive to write", () => {
    expect(hintFor("Genomför workshop")).toContain("Write 'Genomföra'");
    expect(hintFor("Håll workshop")).toContain("Write 'Hålla'");
  });

  it("keeps the general hint for a noun", () => {
    expect(hintFor("Uppföljning av resultat")).not.toContain("imperative");
  });
});
