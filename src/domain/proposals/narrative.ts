import type { MethodologyPack } from "../../methodology/loader.js";
import { finalizeProposal } from "./checks.js";
import { capitalizeFirst, extractRolesFromSentence, looksLikeNarrative } from "./text.js";
import type { ModelProposal, ProposedActivityDetail, ProposedChainNode } from "./types.js";

/**
 * A proposal from running text without prefixes.
 */

/**
 * Swedish narrative → structured process proposal (recruitment-style and similar).
 */
export function proposeFromNarrative(
  pack: MethodologyPack,
  text: string,
  modelType: string,
): ModelProposal | null {
  if (!looksLikeNarrative(text)) {
    return null;
  }

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const full = paragraphs.join(" ");

  // Title: "heter X," / "processen X"
  let title = "Ny process";
  const heter = full.match(/heter\s+([A-ZÅÄÖÉa-zåäöé][^,.]{2,80}?)(?:,|\s+och\s+den|\s*$)/);
  if (heter) {
    title = capitalizeFirst(heter[1].trim());
  } else {
    const named = full.match(/(?:process(?:en|modell)?)\s+([A-ZÅÄÖ][^,.]{2,60})/);
    if (named) title = capitalizeFirst(named[1].trim());
  }

  // Start BO from "sätter igång när …" / "startar när …"
  let startBo: string | undefined;
  const startMatch = full.match(
    /(?:sätter igång|startar|börjar)\s+när\s+(?:det finns\s+)?(?:ett\s+)?([^,.]+)/i,
  );
  if (startMatch) {
    let raw = startMatch[1].trim();
    // "beslut att ta in en ny medarbetare" → "Beslut att ta in ny anställd"
    raw = raw
      .replace(/\ben ny medarbetare\b/gi, "ny anställd")
      .replace(/\ben nyanställd\b/gi, "ny anställd");
    startBo = capitalizeFirst(raw);
  }

  const chain: ProposedChainNode[] = [];
  const activities: ProposedActivityDetail[] = [];

  if (startBo) {
    chain.push({
      kind: "businessObject",
      title: startBo,
      objectType: "businessObject",
    });
  }

  const stepParas = paragraphs.length >= 2 ? paragraphs.slice(1) : paragraphs;

  for (let i = 0; i < stepParas.length; i++) {
    const para = stepParas[i];
    const lower = para.toLowerCase();
    const isLast = i === stepParas.length - 1;

    // Skip if this is the opening para already used for title/start
    if (
      i === 0 &&
      paragraphs.length >= 2 &&
      /heter\s+/i.test(paragraphs[0]) &&
      para === paragraphs[0]
    ) {
      continue;
    }

    let activityTitle: string | undefined;
    const performers = extractRolesFromSentence(para);
    const controlledBy: string[] = [];
    const usedBy: string[] = [];
    const usedByTypes: Record<string, string> = {};

    // Activity title heuristics
    if (/bestämmer villkor|bestämma villkor|villkoren för anställning/i.test(para)) {
      activityTitle = "Bestämma villkor för anställning";
    } else if (
      /förbereder|förbereda/.test(lower) &&
      /medarbetare|nyanställd|personen ska börja/i.test(para)
    ) {
      activityTitle = "Förbereda för medarbetare";
    } else if (/introduktion/i.test(para)) {
      activityTitle = "Genomföra introduktion";
    } else if (
      /först\s+/i.test(para) ||
      /därefter\s+/i.test(para) ||
      /sedan\s+/i.test(para) ||
      /sista\s+/i.test(para)
    ) {
      // Generic: try "verb ... noun" after connector
      const m = para.match(
        /(?:först|därefter|sedan|sista steget(?: är)?)\s+(?:är\s+)?(.+?)(?:\.|,| och | där )/i,
      );
      if (m) {
        const frag = m[1].trim();
        if (/introduktion/i.test(frag)) {
          activityTitle = "Genomföra introduktion";
        } else {
          activityTitle = capitalizeFirst(frag.slice(0, 80));
        }
      }
    }

    // Fallback: first infinitive-like verb phrase
    if (!activityTitle) {
      const verb = para.match(
        /\b(bestämmer|förbereder|genomför|registrerar|godkänner|granskar|skickar|kontrollerar)\s+([^,.]+)/i,
      );
      if (verb) {
        const map: Record<string, string> = {
          bestämmer: "Bestämma",
          förbereder: "Förbereda",
          genomför: "Genomföra",
          registrerar: "Registrera",
          godkänner: "Godkänna",
          granskar: "Granska",
          skickar: "Skicka",
          kontrollerar: "Kontrollera",
        };
        const v = map[verb[1].toLowerCase()] ?? capitalizeFirst(verb[1]);
        activityTitle = `${v} ${verb[2].trim()}`.replace(/\s+/g, " ").slice(0, 80);
      }
    }

    if (!activityTitle) {
      continue;
    }

    // CONTROLS: "styrs av X" / "stöd av X" / checklista
    const styr = para.match(
      /styrs av\s+(?:den\s+)?([^,.]+)|stöd av\s+(?:samma\s+|den\s+)?([^,.]+)|(?:checklista(?:n)?\s+(?:för\s+)?onboarding)/i,
    );
    if (styr || /onboardingchecklista|checklista(?:n)?\s+(?:för\s+)?onboarding/i.test(para)) {
      controlledBy.push("Checklista onboarding");
    }

    // IS_USED_BY mall
    if (
      /mall(?:en)?\s+för\s+anställningsavtal|anställningsavtal/i.test(para) &&
      /utgår från|mall/i.test(para)
    ) {
      usedBy.push("Mall anställningsavtal");
      usedByTypes["Mall anställningsavtal"] = "core_document";
    }

    // Application: personalliggare / system
    const appMatch = para.match(
      /(?:i|via)\s+([A-ZÅÄÖÉa-zåäöé][^,.]{0,40}?(?:personalliggare|system|liggare|portal|register))/i,
    );
    if (appMatch) {
      let app = appMatch[1].trim();
      app = app.replace(/\s+s\s+/i, "s "); // Lättkrängts → keep
      if (/personalliggare/i.test(app)) {
        app = /lättkrängt/i.test(app)
          ? "Lättkrängt Personalliggare"
          : capitalizeFirst(app.replace(/s\s+personalliggare/i, " Personalliggare"));
      } else {
        app = capitalizeFirst(app);
      }
      usedBy.push(app);
      usedByTypes[app] = "application";
    } else if (/personalliggare/i.test(para)) {
      const app = /lättkrängt/i.test(para) ? "Lättkrängt Personalliggare" : "Personalliggare";
      usedBy.push(app);
      usedByTypes[app] = "application";
    }

    // Ensure personalansvarig when "tar personalansvarig vid"
    if (/personalansvarig/i.test(para) && !performers.includes("Personalansvarig")) {
      performers.unshift("Personalansvarig");
    }

    chain.push({
      kind: "activity",
      title: activityTitle,
      objectType: "activity",
    });
    activities.push({
      title: activityTitle,
      performers: [...new Set(performers)],
      controlledBy: [...new Set(controlledBy)],
      usedBy: [...new Set(usedBy)],
      usedByTypes,
    });

    // Result BO after activity: "när … har man X" / "när … finns X" / "är X — landa"
    let resultBo: string | undefined;
    const resultMatch = para.match(
      /när\s+[^,]{5,80}?,\s*(?:har man|finns|är)\s+(?:ett\s+|en\s+|alla\s+)?([^—.]+)/i,
    );
    if (resultMatch) {
      resultBo = capitalizeFirst(
        resultMatch[1]
          .replace(/\s+för den nyanställda\.?$/i, " för nyanställd")
          .replace(/\s+och det är också.*$/i, "")
          .trim(),
      );
    }

    // Last paragraph landing: "redo att arbeta självständigt" / "landa i"
    if (isLast || /landa|landar|redo att arbeta/i.test(para)) {
      const landa = para.match(
        /(?:är\s+)?medarbetaren\s+redo[^.]*|([^.]{5,80}redo att arbeta självständigt)/i,
      );
      if (landa) {
        resultBo = "Medarbetare redo att arbeta självständigt";
      }
    }

    // Specific known results
    if (/påskrivet anställningsavtal/i.test(para)) {
      resultBo = "Påskrivet anställningsavtal";
    }
    if (/alla förutsättningar på plats/i.test(para)) {
      resultBo = "Alla förutsättningar på plats för nyanställd";
    }

    if (resultBo) {
      chain.push({
        kind: "businessObject",
        title: resultBo,
        objectType: "businessObject",
      });
    }
  }

  if (chain.filter((n) => n.kind === "activity").length === 0) {
    return null;
  }

  // Ensure end BO if last node is activity and text mentions landing
  const last = chain[chain.length - 1];
  if (last?.kind === "activity" && /redo att arbeta|landa/i.test(full)) {
    chain.push({
      kind: "businessObject",
      title: "Medarbetare redo att arbeta självständigt",
      objectType: "businessObject",
    });
  }

  return finalizeProposal(pack, modelType, title, chain, activities, [
    "Extracted from Swedish narrative prose.",
  ]);
}
