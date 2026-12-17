import type { ProposedChainNode } from "./types.js";

/**
 * Reading proposal text: hint patterns, titles, roles, object types and the two text styles.
 */

export const ACTIVITY_HINTS = /^(aktivitet(?:er)?|activit(?:y|ies)|steg|step)\s*[:\-–]\s*/i;

/** Standalone performer lines (incl. RACI_RESPONSIBLE:) — never invent Activity from these. */
export const ROLE_HINTS =
  /^(?:raci[_\s-]?responsible|raci|performer|performers|roll(?:er)?|role(?:s)?|ansvarig|befattning|utförare)\s*[:\-–]\s*/i;

export const DOC_HINTS = /^(dokument|document|länk|link|styrdokument|checklista)\s*[:\-–]\s*/i;

/** Explicit BO prefix used heavily by agents (English + Swedish). */
export const BO_HINTS =
  /^(?:input\s+|output\s+)?(?:business\s*objects?|verksamhetsobjekt|värdeobjekt|bo)\s*[:\-–]\s*/i;

export const INPUT_HINTS = /^(input|in|ingång|start|tillstånd)\s*[:\-–]\s*/i;

export const OUTPUT_HINTS = /^(output|ut|resultat|utgång)\s*[:\-–]\s*/i;

export const PROCESS_TITLE = /^(process|processmodell|modell)\s*[:\-–]\s*/i;

export const APP_HINTS = /^(applikation(?:er)?|applications?|systems?|it-stöd|itstöd)\s*[:\-–]\s*/i;

export const USED_BY_HINTS = /^(används|mall|verktyg)\s*[:\-–]\s*/i;

const NOTES_HINTS = /^(notes?|anteckningar?|kommentar(?:er)?)\s*[:\-–]/i;

export const GATEWAY_HINTS =
  /^(vägval|vagval|gateway|decision|beslut|regel(?:\s*\((?:eller|och)\))?|eller|och-regel)\s*[:\-–]\s*/i;

/** Ja:/Nej: or Ja → title */
export const BRANCH_HINTS = /^(ja|nej|yes|no|gren|branch)\s*(?:[:\-–]|→|->)\s*/i;

/** Skip instructional / meta lines agents paste into proposals. */
export function isMetaOrInstructionLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (NOTES_HINTS.test(t)) return true;
  // Bare section headers without content
  if (
    /^(notes?|anteckningar?|kommentar(?:er)?|roles?|roller|business objects?|activit(?:y|ies)|aktivitet(?:er)?|systems?|applikation(?:er)?|applications?)\s*:?\s*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^business objects and activities\b/i.test(t)) return true;
  if (/never status echoes/i.test(t)) return true;
  if (/infinitive verb\s*\+/i.test(t)) return true;
  if (/on FLOW\s*\(/i.test(t)) return true;
  if (/^#+\s/.test(t)) return true;
  return false;
}

export function capitalizeFirst(s: string): string {
  const t = s.trim();
  if (!t) return t;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function cleanTitle(line: string): string {
  let t = line
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(ACTIVITY_HINTS, "")
    .replace(ROLE_HINTS, "")
    .replace(DOC_HINTS, "")
    .replace(BO_HINTS, "")
    .replace(INPUT_HINTS, "")
    .replace(OUTPUT_HINTS, "")
    .replace(PROCESS_TITLE, "")
    .replace(APP_HINTS, "")
    .replace(USED_BY_HINTS, "")
    .replace(GATEWAY_HINTS, "")
    .replace(BRANCH_HINTS, "")
    .replace(NOTES_HINTS, "")
    .trim();
  // Strip trailing RACI / used-by / controls fragments that pollute step titles
  t = t
    .replace(
      /\s+[—–-]\s+(?:performer|performers|ansvarig|role|roles|used by|används(?:\s+av)?|controlled by|controls?|styrdokument)\s*:.*$/i,
      "",
    )
    .replace(/\s+\((?:RACI|performer|used by|används)[^)]*\)\s*$/i, "")
    .trim();
  return t;
}

/**
 * Parse "Title — performer: X — used by: A, B — controlled by: C" style lines.
 */
export function parseInlineActivityAnnotations(line: string): {
  title: string;
  performers: string[];
  usedBy: string[];
  controlledBy: string[];
  usedByTypes: Record<string, string>;
} {
  const normalized = line
    .replace(/\s+[—–]\s+/g, " — ")
    .replace(/\s+-\s+(?=(?:performer|ansvarig|used by|används|controlled by|styr))/i, " — ");
  const parts = normalized.split(/\s+—\s+/);
  const titlePart = parts[0] ?? line;
  const title = cleanTitle(titlePart.replace(ACTIVITY_HINTS, "").trim()) || titlePart.trim();
  const performers: string[] = [];
  const usedBy: string[] = [];
  const controlledBy: string[] = [];
  const usedByTypes: Record<string, string> = {};

  for (const part of parts.slice(1)) {
    const m = part.match(
      /^(performer|performers|ansvarig|role|roles|used by|används(?:\s+av)?|controlled by|controls?|styrdokument|mall(?:ar)?|blankett(?:er)?|checklist(?:a|or)?|templates?)\s*:\s*(.+)$/i,
    );
    if (!m) continue;
    const key = m[1].toLowerCase();
    const values = m[2]
      .split(/\s*,\s*/)
      .map((v) => v.trim())
      .filter(Boolean);
    if (/performer|ansvarig|^role/.test(key)) {
      for (const v of values) performers.push(normalizeRole(v));
    } else if (/^(mall|blankett|checklist|template)/.test(key)) {
      // Explicit: a template, form or checklist is a document symbol below the activity.
      for (const v of values) {
        usedBy.push(v);
        usedByTypes[v] = "core_document";
      }
    } else if (/used|används/.test(key)) {
      usedBy.push(...values);
    } else if (/control|styr/.test(key)) {
      controlledBy.push(...values);
    }
  }
  return { title, performers, usedBy, controlledBy, usedByTypes };
}

export function guessObjectType(line: string): string {
  const lower = line.toLowerCase();
  if (NOTES_HINTS.test(line) || isMetaOrInstructionLine(line)) {
    return "skip";
  }
  if (BO_HINTS.test(line) || INPUT_HINTS.test(line) || OUTPUT_HINTS.test(line)) {
    return "businessObject";
  }
  if (ROLE_HINTS.test(line)) {
    return "role";
  }
  // Bare "roll/befattning" as a word — not "Roles:" list already handled
  if (/^(roll|befattning)\b/.test(lower) && !/^roles?\b/i.test(line)) {
    return "role";
  }
  if (DOC_HINTS.test(line)) {
    return "core_document";
  }
  if (APP_HINTS.test(line)) {
    return "application";
  }
  if (GATEWAY_HINTS.test(line)) {
    return gatewayObjectTypeFromLine(line);
  }
  // Explicit activity prefix wins over trailing "?"
  if (ACTIVITY_HINTS.test(line)) {
    return "activity";
  }
  // Question ending with ? → exclusive vägval create type "or" (never "gateway")
  if (/\?\s*$/.test(line.trim()) && line.trim().length > 3) {
    return "or";
  }
  return "activity";
}

export function gatewayObjectTypeFromLine(line: string): string {
  const lower = line.toLowerCase();
  if (/\boch\b/.test(lower) && /regel|och-regel/.test(lower)) return "and";
  // Exclusive vägval → 2c8 create type "or" (Regel Eller)
  return "or";
}

export function gatewayKind(objectType: string): ProposedChainNode["kind"] {
  const t = objectType.toLowerCase();
  if (t === "and" || t === "och") return "and";
  // kind "gateway" in proposals = exclusive; objectType must be "or"
  return "or";
}

/** Normalize spoken role phrases to symbol titles. */
export function normalizeRole(raw: string): string {
  const t = raw.trim().replace(/\s+/g, " ");
  const lower = t.toLowerCase();
  if (/^kandidaten?$/.test(lower) || /kandidat/.test(lower)) {
    return "Kandidat för anställning";
  }
  if (/personalansvarig/.test(lower)) {
    return "Personalansvarig";
  }
  if (/servicetekniker/.test(lower)) {
    return "Servicetekniker";
  }
  return capitalizeFirst(t);
}

export function extractRolesFromSentence(sentence: string): string[] {
  const roles: string[] = [];
  const lower = sentence.toLowerCase();
  if (lower.includes("personalansvarig")) {
    roles.push("Personalansvarig");
  }
  if (/\bkandidaten?\b/.test(lower) || /kandidat för/.test(lower)) {
    roles.push("Kandidat för anställning");
  }
  if (lower.includes("servicetekniker")) {
    roles.push("Servicetekniker");
  }
  // "X och Y ... ansvaret"
  const ans = sentence.match(
    /(?:delar|tar)\s+([^,.]+?)\s+(?:och\s+([^,.]+?)\s+)?(?:på\s+)?ansvaret/i,
  );
  if (ans) {
    for (const g of [ans[1], ans[2]]) {
      if (!g) continue;
      const parts = g.split(/\s+och\s+/i);
      for (const p of parts) {
        const n = normalizeRole(p.replace(/^en\s+/i, "").trim());
        if (n && !roles.includes(n)) roles.push(n);
      }
    }
  }
  return roles;
}

export function countPrefixedLines(lines: string[]): number {
  return lines.filter(
    (l) =>
      ACTIVITY_HINTS.test(l) ||
      ROLE_HINTS.test(l) ||
      PROCESS_TITLE.test(l) ||
      BO_HINTS.test(l) ||
      INPUT_HINTS.test(l) ||
      OUTPUT_HINTS.test(l) ||
      GATEWAY_HINTS.test(l) ||
      BRANCH_HINTS.test(l) ||
      DOC_HINTS.test(l) ||
      APP_HINTS.test(l),
  ).length;
}

export function looksLikeNarrative(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  // Prefixed structure always wins — never route mixed Activity:/Output: text through narrative.
  if (countPrefixedLines(lines) > 0) {
    return false;
  }
  const lower = text.toLowerCase();
  const paras = text.split(/\n\s*\n/).filter((p) => p.trim());
  if (paras.length >= 2 && /först|därefter|sedan|sista|heter\s+/i.test(lower)) {
    return true;
  }
  if (/heter\s+\S+/.test(lower) && /när\s+/.test(lower)) {
    return true;
  }
  return lines.length >= 2 && text.length > 120;
}

/**
 * Prefix-line heuristic (Aktivitet:, Roll:, Input:, …).
 */
/** True when the text uses Aktivitet:/Output: style prefixes (strict mode). */
export function hasPrefixedStructure(lines: string[]): boolean {
  let n = 0;
  for (const l of lines) {
    if (
      ACTIVITY_HINTS.test(l) ||
      BO_HINTS.test(l) ||
      OUTPUT_HINTS.test(l) ||
      INPUT_HINTS.test(l) ||
      GATEWAY_HINTS.test(l) ||
      BRANCH_HINTS.test(l)
    ) {
      n += 1;
    }
  }
  return n >= 2;
}

/** Unprefixed free prose that must not become activities in strict prefix mode. */
export function isFreeProseInPrefixedMode(line: string): boolean {
  if (line.includes(":")) return false;
  if (BRANCH_HINTS.test(line) || GATEWAY_HINTS.test(line)) return false;
  if (/^\(?\s*(chain|notes?|then|next|finally|also)\b/i.test(line)) return true;
  if (/\b(chain notes?|then →|→ then)\b/i.test(line)) return true;
  // Long unprefixed sentences → almost always narrative notes, not steps
  if (line.length > 90 && /\s/.test(line)) return true;
  return false;
}
