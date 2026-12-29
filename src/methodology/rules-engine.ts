import { isClientError, type TwoC8Client } from "../api/twoc8-client.js";
import type { MethodologyPack, ObjectTypeDef } from "./loader.js";

export interface NamingCheck {
  pass: boolean;
  hint?: string;
  objectTypeId?: string;
  /** Stable id of the rule that failed, so callers can act per rule without parsing the hint. */
  rule?: NamingRule;
}

export type NamingRule =
  | "status-echo"
  | "document-as-object"
  | "document-as-application"
  | "joint-name"
  | "title-length"
  | "compound-performer"
  | "placeholder-performer"
  | "process-wide-document-fan-out"
  | "title-language"
  | "title-verb-form"
  | "document-on-flow"
  | "detail-level";

/** The hint a rule carries in knowledge/rules/naming.yaml; the code default is only a fallback. */
function ruleHint(pack: MethodologyPack, id: NamingRule, fallback: string): string {
  return pack.naming?.rules?.find((r) => r.id === id)?.hint?.trim() ?? fallback;
}

export interface ValidationResult {
  ok: boolean;
  methodologyNotes: string[];
  namingCheck?: NamingCheck;
  configViolations: string[];
  reuseAdvice?: string;
}

function normalize(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase();
}

export function findObjectType(
  pack: MethodologyPack,
  objectType: string,
): ObjectTypeDef | undefined {
  const needle = normalize(objectType);
  return pack.objectTypes.find(
    (ot) =>
      normalize(ot.id) === needle ||
      (ot.apiObjectTypeHints ?? []).some((h) => normalize(h) === needle),
  );
}

const COMPOUND_PERFORMER_HINT =
  "'A / B' is two actors, each named as the source writes it; splitting is not renaming. Keep one title only when the source says it is one position. Likewise two performer symbols + two RACI edges when 'och'/'and' joins two distinct actors. Coordinated compounds with a hyphen before och (e.g. 'Hälso- och sjukvårdschef') are one title.";

const PERFORMER_TYPE_IDS = new Set(["role", "position", "organisation"]);

const PLACEHOLDER_PERFORMER_HINT =
  "This is a placeholder, not a role. A performer is not required: leave it out when the source does not name one.";

const PLACEHOLDER_PERFORMER =
  /^(?:inte|ej|ingen|okänd|okänt|ospecificerad|ospecificerat|saknas|framgår\s+inte|not|no|unknown|unspecified|undefined|n\/a|na|tbd|tba|none)(?![\p{L}])/iu;

/** 'Ej angiven', 'inte angivet i källan', 'Not specified', 'TBD': a gap in the source, not a role. */
export function isPlaceholderPerformer(title: string): boolean {
  return PLACEHOLDER_PERFORMER.test(plainTitle(title));
}

/**
 * Dual-actor titles like "A och B" (not "X- och Y…" coordinated compounds).
 * Soft hyphens / ¬ are ignored for the judgment.
 */
export function isCompoundPerformerTitle(title: string): boolean {
  const plain = plainTitle(title);
  if (!plain) return false;
  // 'A / B' is two names whatever the language.
  if (/\s\/\s/.test(plain)) return true;
  // English 'A and B': two names only when both sides are phrases ('Sales manager and Account
  // manager'); 'Health and Safety Manager' and 'Research and Development' are one coordinated name.
  const en = plain.match(/^(.+?)\s+(?:and|&)\s+(.+)$/i);
  if (en) {
    const words = (t: string) => t.trim().split(/\s+/).length;
    return words(en[1] ?? "") >= 2 && words(en[2] ?? "") >= 1;
  }
  // Swedish coordinated compound: hyphen immediately before och → one title
  if (/-\s*och\b/i.test(plain)) return false;
  const m = plain.match(/^(.+?)\s+och\s+(.+)$/i);
  if (!m) return false;
  const left = m[1]?.trim() ?? "";
  const right = m[2]?.trim() ?? "";
  // Both sides need a real actor phrase (avoid noise like "och" alone)
  return left.length >= 2 && right.length >= 2;
}

export function checkNaming(pack: MethodologyPack, objectType: string, title: string): NamingCheck {
  const def = findObjectType(pack, objectType);
  const patternKey = def?.id ?? normalize(objectType);
  const pattern = pack.naming?.patterns?.[patternKey];
  const objectTypeId = def?.id;
  const hint = pattern?.hint ?? def?.naming;

  // A document is called what it is called: no naming rule asks for another name.
  if (objectTypeId && DOCUMENT_TYPE_IDS.has(objectTypeId)) {
    return { pass: title.trim().length > 0, hint, objectTypeId };
  }

  if (objectTypeId && PERFORMER_TYPE_IDS.has(objectTypeId) && isPlaceholderPerformer(title)) {
    return {
      pass: false,
      hint: ruleHint(pack, "placeholder-performer", PLACEHOLDER_PERFORMER_HINT),
      objectTypeId,
      rule: "placeholder-performer",
    };
  }
  if (objectTypeId && PERFORMER_TYPE_IDS.has(objectTypeId) && isCompoundPerformerTitle(title)) {
    return {
      pass: false,
      hint: COMPOUND_PERFORMER_HINT,
      objectTypeId,
      rule: "compound-performer",
    };
  }

  // One symbol, one name: systems follow the same rule as roles.
  if (objectTypeId && ONE_NAME_TYPE_IDS.has(objectTypeId) && isJointName(title)) {
    return {
      pass: false,
      hint: ruleHint(pack, "joint-name", JOINT_NAME_HINT),
      objectTypeId,
      rule: "joint-name",
    };
  }
  // A document is a document symbol, never an application.
  if (objectTypeId === "application" && documentWordKind(title)) {
    return {
      pass: false,
      hint: ruleHint(pack, "document-as-application", DOCUMENT_AS_APPLICATION_HINT),
      objectTypeId,
      rule: "document-as-application",
    };
  }
  const tooLong = titleLengthIssue(objectTypeId ?? objectType, title, pack);
  if (tooLong) {
    return { pass: false, hint: tooLong, objectTypeId, rule: "title-length" };
  }

  if (!pattern?.regex) {
    return {
      pass: title.trim().length > 0,
      hint,
      objectTypeId,
    };
  }
  const re = compiledPattern(pattern.regex);
  if (!re) {
    return { pass: true, hint: pattern?.hint, objectTypeId };
  }
  return {
    pass: re.test(title.trim()),
    hint,
    objectTypeId,
  };
}

/** Knowledge-pack patterns compiled once; null for a pattern that is not a valid expression. */
const compiledPatterns = new Map<string, RegExp | null>();

export function compiledPattern(source: string): RegExp | null {
  let re = compiledPatterns.get(source);
  if (re === undefined) {
    try {
      re = new RegExp(source, "u");
    } catch (error) {
      re = null;
      // The check is skipped for every title, so say so once instead of passing in silence.
      console.error(
        `modelM8: naming pattern ${JSON.stringify(source)} in the knowledge pack is not a valid regular expression (${error instanceof Error ? error.message : String(error)}); titles are not checked against it.`,
      );
    }
    compiledPatterns.set(source, re);
  }
  return re;
}

const DOCUMENT_TYPE_IDS = new Set(["core_document", "mt_document"]);
const ONE_NAME_TYPE_IDS = new Set(["application"]);

const JOINT_NAME_HINT =
  "One symbol, one name: 'A och B', 'A / B' or 'A, B' in one title makes two symbols in one. Use one symbol per system and list them separately (the 'used by' list takes several).";

const DOCUMENT_AS_APPLICATION_HINT =
  "This is a document, not a system. A template, form or checklist is a document symbol below the activity (is used by); a policy, guideline or procedure is a document symbol above it (controls).";

const DOCUMENT_AS_OBJECT_HINT =
  "In practice flow objects are business objects (values that carry the work on). Put the template or form below the activity (is used by) and a policy or guideline above it (controls).";

/** Words that make a title a document. Whole words only ('Practice', 'Contract' and 'Contact' are not documents). */
const SUPPORT_DOCUMENT_WORDS =
  /(?:^|[^\p{L}])(mall(?:ar)?|blankett(?:er)?|checklista(?:or)?|formulär|template(?:s)?|form|checklist)(?![\p{L}])/iu;
const GOVERNING_DOCUMENT_WORDS =
  /(?:^|[^\p{L}])(policy|policyn|riktlinje(?:r)?|instruktion(?:er)?|rutin(?:er)?|styrdokument|guideline(?:s)?|procedure(?:s)?|instruction(?:s)?|directive)(?![\p{L}])/iu;

/** Swedish compounds end in their head word: 'Offertmall', 'Prispolicy', 'Kvalitetsrutin'. */
const SUPPORT_COMPOUND_END = /(?:mall|mallen|mallar|blankett|blanketter|checklista|checklistor)$/iu;
const GOVERNING_COMPOUND_END =
  /(?:policy|policyn|riktlinje|riktlinjen|riktlinjer|instruktion|instruktionen|instruktioner|rutin|rutinen|rutiner)$/iu;

/** `support` for templates, forms and checklists; `governing` for policies, guidelines and procedures. */
export function documentWordKind(title: string): "support" | "governing" | undefined {
  const plain = plainTitle(title);
  if (SUPPORT_DOCUMENT_WORDS.test(plain)) return "support";
  if (GOVERNING_DOCUMENT_WORDS.test(plain)) return "governing";
  const words = plain.split(/[^\p{L}]+/u).filter(Boolean);
  for (const word of words) {
    if (word.length > 5 && SUPPORT_COMPOUND_END.test(word)) return "support";
    if (word.length > 5 && GOVERNING_COMPOUND_END.test(word)) return "governing";
  }
  return undefined;
}

/**
 * The symbol type of an item on a "used by" list when the source does not say: a document word
 * (mall, template, policy, …) makes it a document symbol, anything else is a system. Word
 * boundaries apply, so 'Practice', 'Contract' and 'Contact Manager' stay applications.
 */
export function classifyUsedBy(title: string): "core_document" | "application" {
  return documentWordKind(title) || /(?:^|[^\p{L}])dokument(?![\p{L}])/iu.test(plainTitle(title))
    ? "core_document"
    : "application";
}

/**
 * Whether a title names two or more symbols at once: 'A och B', 'A / B', 'A, B'. Coordinated
 * compounds with a hyphen before och ('Hälso- och sjukvård') are one name.
 */
export function isJointName(title: string): boolean {
  const plain = plainTitle(title);
  if (!plain) return false;
  if (/\s\/\s|,\s+\S/.test(plain)) return true;
  return isCompoundPerformerTitle(plain) || /^(.+?)\s+(?:and|&)\s+(.+)$/i.test(plain);
}

/** Process, activity and business-object titles are short names, not sentences from the source. */
export function titleLengthIssue(
  objectType: string,
  title: string,
  pack?: MethodologyPack,
): string | undefined {
  const form = pack?.naming?.titleForm?.[objectType];
  const max = form?.max ?? { process: 5, activity: 5, businessObject: 5 }[objectType];
  if (!max) return undefined;
  const plain = plainTitle(title);
  const words = plain.split(/\s+/).filter(Boolean).length;
  if (words > max || /[()]/.test(plain)) {
    return `A title is a short name (${form?.target ?? "2–4"} words, at most ${max}); this one has ${words} words${/[()]/.test(plain) ? " and a parenthesis" : ""}. Move the detail to the description.`;
  }
  return undefined;
}

const BO_VALUE_HINT =
  "Name what exists after the activity (value stream), not the activity as done: do not repeat its verb in any form ('Godkänd X' after 'Godkänna X', 'Dokumenterad Y' after 'Dokumentera Y'). Give a short name of two or three words, such as a new case, a need, a decision, a plan or an outcome ('Ny order' after 'Registrera order', 'Testresultat' after 'Testa'), or the new state in another word ('Avslutat ärende' after 'Stänga ärende'). Do not describe the content.";

/** Strip soft hyphens / ¬ for comparison. */
function plainTitle(title: string): string {
  return title.replace(/[\u00AC\u00AD]/g, "").trim();
}

function fold(value: string): string {
  return value.replace(/[åä]/g, "a").replace(/ö/g, "o").replace(/é/g, "e");
}

/**
 * The business object starts with the past participle of the activity's verb ('Bedömd förfrågan'
 * after 'Bedöma förfrågan', 'Prissatt offert' after 'Prissätta uppdraget'): a status sticker on
 * the activity, not a value that carries the work on.
 */
const SWEDISH_IRREGULAR: Record<string, string[]> = {
  ta: ["tagen", "taget", "tagna"],
  ge: ["given", "givet", "givna", "gett"],
  göra: ["gjord", "gjort", "gjorda"],
  lägga: ["lagd", "lagt", "lagda"],
  sätta: ["satt", "satta"],
  se: ["sedd", "sett", "sedda"],
};

/** A decision, an offer or a message is a thing of its own, whatever verb it comes from. */
const NOUNS_OF_VALUE = /^(?:erbjudande|meddelande|utlåtande|uttalande|yttrande|avgörande)/;

const ENGLISH_IRREGULAR: Record<string, string> = {
  make: "made",
  send: "sent",
  write: "written",
  take: "taken",
  give: "given",
  find: "found",
  hold: "held",
  build: "built",
  draw: "drawn",
  begin: "begun",
  choose: "chosen",
  set: "set",
};

/** 'Assess' → assessed; 'Prepare' → prepared; 'Plan' → planned; 'Verify' → verified; 'Send' → sent. */
function englishParticiples(verb: string): string[] {
  const out = [`${verb}ed`];
  if (verb.endsWith("e")) out.push(`${verb}d`);
  if (/[^aeiou]y$/.test(verb)) out.push(`${verb.slice(0, -1)}ied`);
  if (/[^aeiou][aeiou][^aeiouwxy]$/.test(verb)) out.push(`${verb}${verb.slice(-1)}ed`);
  if (ENGLISH_IRREGULAR[verb]) out.push(ENGLISH_IRREGULAR[verb]);
  return out;
}

/** The first word and those joined to it: 'Registrera och prioritera incident' → both verbs. */
function leadingWords(title: string): string[] {
  const words = title.toLowerCase().split(/\s+/).filter(Boolean);
  const out = words.slice(0, 1);
  for (let i = 1; i < words.length; i++)
    if (/^(?:och|and)$/.test(words[i - 1] ?? "") || /,$/.test(words[i - 1] ?? ""))
      out.push(words[i] ?? "");
  return out.map((w) => w.replace(/,$/, ""));
}

/**
 * The forms of a Swedish verb that say it is done: 'registrera' → registrerad, registrerat;
 * 'stänga' → stängd, stängt; 'godkänna' → godkänd; 'skriva' → skriven. Nouns of the same stem
 * ('Prioritet', 'Rapport', 'Utvärderingsresultat') are not among them.
 */
function participleOf(boWord: string, actWord: string): boolean {
  if (actWord.length >= 3 && englishParticiples(actWord).includes(boWord)) return true;
  if (SWEDISH_IRREGULAR[actWord]?.includes(boWord)) return true;
  if (actWord.length < 4 || !actWord.endsWith("a")) return false;
  const bo = fold(boWord);
  const act = fold(actWord);
  const root = act.slice(0, -1);
  // A borrowed verb may keep its English form: 'preboarded' after 'preboarda'.
  if (root.length >= 4 && bo === `${root}ed`) return true;
  const roots = new Set([root, root.replace(/(.)\1$/, "$1"), root.replace(/d$/, "")]);
  if (["d", "t", "de", "ts"].some((end) => bo === act + end)) return true;
  // 'Prissatt' after 'Prissätta', but not 'Beslut' after 'Besluta'.
  if (bo === root) return root.endsWith("tt") && boWord !== actWord.slice(0, -1);
  return [...roots].some((r) =>
    ["d", "t", "da", "ta", "en", "et", "na"].some((end) => bo === r + end),
  );
}

/**
 * The noun that only says the work was done: 'klassificera' → klassificering, 'analysera' →
 * analys, 'evaluate' → evaluation. Other nouns of a verb often name what it gives ('Beställning',
 * 'Rapport'), so they are not among them.
 */
function nounsOfWork(actWord: string): string[] {
  const forms: string[] = [];
  const add = (end: RegExp, ...to: string[]) => {
    if (end.test(actWord)) forms.push(...to.map((t) => actWord.replace(end, t)));
  };
  add(/era$/, "ering", "eringen");
  add(/ysera$/, "ys", "ysen");
  if (actWord.length >= 5) add(/a$/, "ande", "andet");
  add(/ate$/, "ation");
  add(/ify$/, "ification");
  add(/i[sz]e$/, "isation", "ization");
  add(/y[sz]e$/, "ysis");
  return forms.filter((f) => !NOUNS_OF_VALUE.test(f));
}

/**
 * 'Incidentanalys' after 'Analysera incident', 'Supplier evaluation' after 'Evaluate supplier': the
 * object and the verb of the activity turned round. 'Orsaksanalys' tells something more and is not.
 */
function turnedRound(bo: string, act: string): boolean {
  const verbs = leadingWords(act);
  const objects = act
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !verbs.includes(w))
    .map(fold);
  const isObject = (word: string) => {
    const w = fold(word).replace(/[-s]$/, "");
    return w.length >= 4 && objects.some((o) => o.startsWith(w) || w.startsWith(o));
  };
  const [first = "", second = ""] = bo.split(/\s+/);
  return verbs
    .flatMap(nounsOfWork)
    .some(
      (noun) =>
        (first.endsWith(noun) && isObject(first.slice(0, -noun.length))) ||
        (second === noun && isObject(first)),
    );
}

/**
 * 'Kandidat efter screening' after 'Screena kandidat': after what was done, in other words. In
 * that place any noun of the verb only names the activity.
 */
function afterTheWork(bo: string, act: string): boolean {
  const word = /\s(?:efter|after)\s+(\S+)$/.exec(bo)?.[1];
  if (!word) return false;
  return leadingWords(act).some((verb) => {
    const stem = fold(verb.replace(/[ae]$/, ""));
    return stem.length >= 4 && fold(word).startsWith(stem);
  });
}

/** 'Prioritera upp' is written together when it is done: 'uppprioriterad' or 'upprioriterad'. */
function withoutParticle(boWord: string, act: string): string[] {
  const particle = act.split(/\s+/)[1] ?? "";
  if (!/^(?:upp|ner|ned|in|ut|av|om|till|på|över|bort|fram|emot)$/.test(particle)) return [];
  // 'Ta emot' is 'mottagen' when it is done.
  if (particle === "emot") return boWord.startsWith("mot") ? [boWord.slice(3)] : [];
  if (!boWord.startsWith(particle)) return [];
  const rest = boWord.slice(particle.length);
  return [rest, particle.slice(-1) + rest];
}

function participleOfActivityVerb(bo: string, act: string): boolean {
  // Planning a task does not establish that the task has been carried out.
  const planned = /^(?:plan|planera) ([a-zåäö]{4,})ing$/u.exec(act)?.[1];
  if (planned && new RegExp(`^${planned}(?:ed|ad|at|ade)\\b`).test(bo)) return true;
  // With a light verb the noun carries the action, including its qualifier.
  const approval = /^(?:ge|lämna|give|grant) (?:\S+ )?(godkännande|approval)$/.exec(act);
  if (approval) {
    const result = bo.split(/ (?:av|of) /, 1)[0];
    if (result === approval[1] || act.endsWith(` ${result}`)) return true;
  }
  if (afterTheWork(bo, act) || turnedRound(bo, act)) return true;
  const verbs = leadingWords(act);
  // 'Analys och kategorisering' after 'Analysera och kategorisera': the same list as nouns.
  const nouns = leadingWords(bo);
  const same = (n: string) =>
    n.length >= 5 && verbs.some((v) => v.length >= 5 && fold(v).startsWith(fold(n).slice(0, 5)));
  if (
    nouns.length > 1 &&
    bo.trim().split(/\s+/).length === nouns.length * 2 - 1 &&
    nouns.every(same)
  )
    return true;
  return nouns
    .flatMap((n) => [n, ...withoutParticle(n, act)])
    .some((b) => verbs.some((a) => participleOf(b, a) || nounsOfWork(a).includes(b)));
}

/**
 * Detect BO titles that are past-participle restatements of the previous
 * activity (status stickers) rather than value/artefact names.
 */
export function isBusinessObjectStatusEcho(
  boTitle: string,
  previousActivityTitle: string,
): boolean {
  const bo = plainTitle(boTitle).toLowerCase();
  const act = plainTitle(previousActivityTitle).toLowerCase();
  if (!bo || !act) return false;

  const pairs: Array<{ act: RegExp; bo: RegExp }> = [
    { act: /\bgodkänn/i, bo: /^godkänd\b/i },
    { act: /\bdokumenter/i, bo: /^dokumenterad\b/i },
    { act: /\brevider|revision/i, bo: /^reviderad\b/i },
    { act: /\bgenomför/i, bo: /^genomförd\b/i },
    { act: /\bregistrer/i, bo: /^registrerad\b/i },
    { act: /\bplanera\b/i, bo: /^planerad\b/i },
    { act: /\bbestäm/i, bo: /^bestämd\b/i },
    { act: /\bskap/i, bo: /^skapad\b/i },
    { act: /\buför/i, bo: /^utförd\b/i },
  ];

  const statusBo =
    /^(dokumenterad|godkänd|reviderad|genomförd|utförd|avklarad|beslutad|planerad|registrerad|skapad)\b/i.test(
      bo,
    );
  if (!statusBo) {
    return participleOfActivityVerb(bo, act);
  }

  const pairHit = pairs.some((p) => p.act.test(act) && p.bo.test(bo));

  const stop = new Set([
    "och",
    "för",
    "av",
    "att",
    "en",
    "ett",
    "den",
    "det",
    "i",
    "på",
    "med",
    "via",
  ]);
  const tokens = (s: string) =>
    s
      .split(/[^a-zåäöé0-9]+/i)
      .map((t) => t.toLowerCase())
      .filter((t) => t.length >= 3 && !stop.has(t));

  const actToks = tokens(
    act.replace(
      /^(genomföra|dokumentera|godkänna|revidera|planera|bestämma|registrera|utföra)\s+/i,
      "",
    ),
  );
  const boToks = tokens(
    bo.replace(
      /^(dokumenterad|godkänd|reviderad|genomförd|utförd|avklarad|beslutad|planerad)\s+/i,
      "",
    ),
  );
  if (actToks.length === 0 || boToks.length === 0) {
    return pairHit;
  }
  const overlap = boToks.filter((t) =>
    actToks.some(
      (a) =>
        a.includes(t) ||
        t.includes(a) ||
        a.startsWith(t.slice(0, Math.min(4, t.length))) ||
        t.startsWith(a.slice(0, Math.min(4, a.length))),
    ),
  );
  // 'Genomförd förändring' after 'Produktionssätta förändring' names the new state in other words,
  // and 'Beslutad tilldelning' after 'Tilldela incident' names a decision.
  if (!pairHit && /^(?:genomförd|utförd|avklarad|beslutad)\b/i.test(bo)) return false;
  return pairHit || overlap.length > 0;
}

/**
 * Naming check for FLOW business objects: value/artefact vs status echo.
 */
export function checkBusinessObjectValue(
  pack: MethodologyPack,
  boTitle: string,
  previousActivityTitle?: string,
): NamingCheck {
  const base = checkNaming(pack, "businessObject", boTitle);
  if (previousActivityTitle && isBusinessObjectStatusEcho(boTitle, previousActivityTitle)) {
    return {
      pass: false,
      hint: BO_VALUE_HINT,
      objectTypeId: "businessObject",
      rule: "status-echo",
    };
  }
  if (/^(?:resultat\s+av|results?\s+of)\b/i.test(plainTitle(boTitle))) {
    return {
      pass: false,
      hint: BO_VALUE_HINT,
      objectTypeId: "businessObject",
      rule: "status-echo",
    };
  }
  if (documentWordKind(boTitle)) {
    return {
      pass: false,
      hint: ruleHint(pack, "document-as-object", DOCUMENT_AS_OBJECT_HINT),
      objectTypeId: "businessObject",
      rule: "document-as-object",
    };
  }
  const tooLong = titleLengthIssue("businessObject", boTitle, pack);
  if (tooLong) {
    return { pass: false, hint: tooLong, objectTypeId: "businessObject", rule: "title-length" };
  }
  // Standalone weak anti-pattern: bare "Dokumenterad/Genomförd …" without artefact clarity
  if (
    !previousActivityTitle &&
    /^(dokumenterad|genomförd|utförd|avklarad)\s+\S+/i.test(plainTitle(boTitle))
  ) {
    return {
      pass: false,
      hint: BO_VALUE_HINT,
      objectTypeId: "businessObject",
      rule: "status-echo",
    };
  }
  return {
    ...base,
    hint: base.hint ?? BO_VALUE_HINT,
  };
}

export function methodologyNotesForObject(pack: MethodologyPack, objectType: string): string[] {
  const def = findObjectType(pack, objectType);
  if (!def) {
    return [`No methodology entry for objectType '${objectType}'.`];
  }
  const notes = [`${def.title?.sv ?? def.id}: ${def.usage ?? ""}`.trim()];
  if (def.naming) {
    notes.push(`Naming: ${def.naming}`);
  }
  if (def.id === "activity") {
    notes.push(
      "Model a performer (role, position or organisation) when it is known. From a document: only if the document says who does the step's work (in the step, or in a roles table whose listed responsibility names it), never invented. When the user asks directly, do as they ask.",
    );
  }
  return notes.filter(Boolean);
}

export async function loadRepoConfiguration(
  client: TwoC8Client,
  repositoryId: string,
): Promise<unknown | null> {
  try {
    return await client.request({
      path: "/api/v1/repositories/{repositoryId}/configuration",
      pathParams: { repositoryId },
    });
  } catch (error) {
    // No configuration (4xx) means defaults; an outage must not be cached as "no configuration".
    if (isClientError(error)) return null;
    throw error;
  }
}

export interface SymbolSizeSpec {
  width: number;
  height: number;
  canChange?: boolean;
}

export interface QuickdrawDistance {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** Fallback sizes when repository configuration omits a type (common for activity/application). */
const FALLBACK_SYMBOL_SIZES: Record<string, SymbolSizeSpec> = {
  activity: { width: 75, height: 50 },
  process: { width: 90, height: 50 },
  businessobject: { width: 18, height: 18 },
  role: { width: 30, height: 18 },
  position: { width: 30, height: 18 },
  organization: { width: 30, height: 18 },
  organisation: { width: 30, height: 18 },
  application: { width: 20, height: 25 },
  coredocument: { width: 18, height: 18 },
  document: { width: 18, height: 18 },
  or: { width: 30, height: 30 },
  eller: { width: 30, height: 30 },
  decision: { width: 30, height: 30 },
  and: { width: 30, height: 30 },
  gateway: { width: 30, height: 30 },
};

function objectTypeKey(objectType: string): string {
  return objectType
    .trim()
    .toLowerCase()
    .replace(/[_\s-]/g, "");
}

/**
 * Parse symbolsizes.symbol[] from repository configuration.
 */
export function extractSymbolSizes(config: unknown): Map<string, SymbolSizeSpec> {
  const map = new Map<string, SymbolSizeSpec>();
  const root = config as {
    symbolsizes?: { symbol?: Array<Record<string, unknown>> };
  } | null;
  const list = root?.symbolsizes?.symbol;
  if (!Array.isArray(list)) {
    return map;
  }
  for (const item of list) {
    const type = String(item.type ?? "");
    const width = Number(item.width);
    const height = Number(item.height);
    if (!type || !Number.isFinite(width) || !Number.isFinite(height)) {
      continue;
    }
    map.set(objectTypeKey(type), {
      width,
      height,
      canChange: item.canchange === true || item.canchange === "true",
    });
  }
  return map;
}

/**
 * Quickdraw placement margins (not a general process-flow gap).
 * Present as quickdraw["distance-to-new-symbol"] = { top, left, bottom, right }.
 */
export function extractQuickdrawDistance(config: unknown): QuickdrawDistance | null {
  const root = config as {
    quickdraw?: Record<string, unknown>;
  } | null;
  const dist = root?.quickdraw?.["distance-to-new-symbol"] as Record<string, unknown> | undefined;
  if (!dist) {
    return null;
  }
  const top = Number(dist.top);
  const left = Number(dist.left);
  const bottom = Number(dist.bottom);
  const right = Number(dist.right);
  if (![top, left, bottom, right].every(Number.isFinite)) {
    return null;
  }
  return { top, left, bottom, right };
}

export function resolveSymbolSize(objectType: string, config: unknown | null): SymbolSizeSpec {
  const key = objectTypeKey(objectType);
  if (config) {
    const fromConfig = extractSymbolSizes(config).get(key);
    if (fromConfig) {
      return fromConfig;
    }
  }
  return (
    FALLBACK_SYMBOL_SIZES[key] ?? {
      width: 75,
      height: 50,
    }
  );
}

export type OutsideLabelSide = "above" | "below" | "left" | "right";
export type LabelPlacement = "inside" | OutsideLabelSide;

/**
 * Large symbols (activity/process) keep labels inside; small icons use an outside label.
 */
export function labelPlacementForObjectType(
  objectType: string,
  size: SymbolSizeSpec,
): LabelPlacement {
  const key = objectTypeKey(objectType);
  if (key === "activity" || key === "process") {
    return "inside";
  }
  // OpenAPI: vertices smaller than 65×20 with centerLabel use above/below
  if (size.width < 65 || size.height < 40) {
    return "below";
  }
  return "inside";
}

/**
 * Place outside label on the opposite side of the edge attachment so text
 * does not sit on the relation (e.g. CONTROLS doc above activity → label above).
 */
export function outsideLabelAwayFromEdge(
  edgeAttachSide: "top" | "bottom" | "left" | "right",
): OutsideLabelSide {
  switch (edgeAttachSide) {
    case "top":
      return "below";
    case "bottom":
      return "above";
    case "left":
      return "right";
    case "right":
      return "left";
  }
}

/**
 * Best-effort extraction of allowed type strings from opaque configuration JSON.
 */
export function extractAllowedTypes(config: unknown): {
  modelTypes: string[];
  objectTypes: string[];
} {
  const modelTypes = new Set<string>();
  const objectTypes = new Set<string>();

  const visit = (node: unknown, keyHint = ""): void => {
    if (node == null) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item, keyHint);
      }
      return;
    }
    if (typeof node !== "object") {
      if (typeof node === "string") {
        const key = normalize(keyHint);
        if (key.includes("modeltype") || key === "modeltypes") {
          modelTypes.add(node);
        }
        if (key.includes("objecttype") || key === "objecttypes" || key.includes("symboltype")) {
          objectTypes.add(node);
        }
      }
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (
        typeof v === "string" &&
        (normalize(k) === "modeltype" || normalize(k) === "objecttype")
      ) {
        if (normalize(k) === "modeltype") {
          modelTypes.add(v);
        } else {
          objectTypes.add(v);
        }
      }
      visit(v, k);
    }
  };

  visit(config);
  return {
    modelTypes: [...modelTypes],
    objectTypes: [...objectTypes],
  };
}

export function validateProposedSymbol(
  pack: MethodologyPack,
  args: {
    objectType: string;
    title: string;
    repoConfig?: unknown | null;
    /** Preceding activity title — used to detect BO status echoes. */
    previousActivityTitle?: string;
  },
): ValidationResult {
  const notes = methodologyNotesForObject(pack, args.objectType);
  const isBo =
    normalize(args.objectType) === "businessobject" ||
    findObjectType(pack, args.objectType)?.id === "businessObject";
  const namingCheck = isBo
    ? checkBusinessObjectValue(pack, args.title, args.previousActivityTitle)
    : checkNaming(pack, args.objectType, args.title);
  const configViolations: string[] = [];

  if (args.repoConfig) {
    const allowed = extractAllowedTypes(args.repoConfig);
    if (
      allowed.objectTypes.length > 0 &&
      !allowed.objectTypes.some((t) => normalize(t) === normalize(args.objectType))
    ) {
      // Only flag when we found an allow-list that looks intentional
      const def = findObjectType(pack, args.objectType);
      const hints = def?.apiObjectTypeHints ?? [args.objectType];
      const match = hints.some((h) =>
        allowed.objectTypes.some((t) => normalize(t) === normalize(h)),
      );
      if (!match) {
        configViolations.push(
          `objectType '${args.objectType}' may not be allowed by repository configuration`,
        );
      }
    }
  }

  return {
    ok: namingCheck.pass && configViolations.length === 0,
    methodologyNotes: notes,
    namingCheck,
    configViolations,
    reuseAdvice:
      "Call search_symbols before creating; reuse existing UUID when the concept matches.",
  };
}

export function getMethodologyTopic(
  pack: MethodologyPack,
  topic: string,
  options: { compact?: boolean } = {},
): unknown {
  const t = normalize(topic);
  // Fold accents so vägval / vagval both resolve
  const tFold = t.normalize("NFD").replace(/\p{M}/gu, "");

  if (t === "sources") {
    return pack.sources;
  }

  // Vägval / "gateway" jargon → Regel (Eller) = or
  const exclusiveAliases = new Set([
    "vagval",
    "vägval",
    "gateway",
    "gateways",
    "decision",
    "regel",
    "eller",
    "beslut",
    "xor",
    "or",
  ]);
  if (exclusiveAliases.has(t) || exclusiveAliases.has(tFold)) {
    const object = pack.objectTypes.find((ot) => ot.id === "or");
    const rule = pack.rules.gateways;
    if (rule || object) {
      return {
        ...(rule && typeof rule === "object" ? (rule as object) : {}),
        kind: "vägval",
        id: "vägval",
        createObjectType: "or",
        methodologyNameSv: "Regel (Eller)",
        searchObjectTypes: ["or", "vägval", "decision"],
        neverUse: ["gateway", "join", "förbinda"],
        agentNote:
          'There is no "gateway" create type in 2c8. Call resolve_branching_object_type — useObjectType is "or".',
        objectType: object,
      };
    }
  }

  const object = pack.objectTypes.find(
    (ot) =>
      normalize(ot.id) === t ||
      normalize(ot.id).normalize("NFD").replace(/\p{M}/gu, "") === tFold ||
      (ot.apiObjectTypeHints ?? []).some(
        (h) => normalize(h) === t || normalize(h).normalize("NFD").replace(/\p{M}/gu, "") === tFold,
      ),
  );
  const model = pack.modelTypes.find(
    (mt) => normalize(mt.id) === t || (mt.apiModelTypeHints ?? []).some((h) => normalize(h) === t),
  );
  if (object && model) {
    return { kind: "modelAndObjectType", modelType: model, objectType: object };
  }
  if (model) {
    return { kind: "modelType", ...model };
  }
  if (object) {
    return { kind: "objectType", ...object };
  }

  // The whole method for turning a source document into a model, in parts that can be given to an
  // agent one message at a time. Built from knowledge/rules, never hand-written here.
  if (["document-to-model", "text-to-model", "prefixed-text"].includes(t)) {
    return documentToModelBundle(pack, options.compact === true);
  }

  // Main process map: management, core and support bands (L0 threeBand)
  const mainMapAliases = new Set([
    "main-process-map",
    "huvudprocesskarta",
    "threeband",
    "three-band",
    "l0",
    "ledning-karna-stod",
  ]);
  if (mainMapAliases.has(t) || mainMapAliases.has(tFold)) {
    const rule = pack.rules["main-process-map"];
    if (rule) return { kind: "rule", ...(rule as object) };
  }

  // The three kinds of model: flow map, grouped overview, detail flow
  const overviewKindAliases = new Set([
    "overview-kinds",
    "overviews",
    "overview",
    "oversikter",
    "grupperad-oversikt",
    "flodeskarta",
    "grouping",
  ]);
  if (overviewKindAliases.has(t) || overviewKindAliases.has(tFold)) {
    const rule = pack.rules["overview-kinds"];
    if (rule) return { kind: "rule", ...(rule as object) };
  }

  // Process-wide vs step-specific document placement
  const docOnProcessAliases = new Set([
    "documents-on-process",
    "document-on-process",
    "process-wide-documents",
    "document-fan-out",
    "documents-fan-out",
    "styrdokument-placering",
  ]);
  if (docOnProcessAliases.has(t) || docOnProcessAliases.has(tFold)) {
    const rule = pack.rules["documents-on-process"];
    if (rule) {
      return { kind: "rule", ...(rule as object) };
    }
  }

  // RACI / performers (compound titles + placement)
  const raciAliases = new Set(["raci", "performer", "performers", "ansvar", "roll-raci"]);
  if (raciAliases.has(t) || raciAliases.has(tFold)) {
    const role = pack.objectTypes.find((ot) => ot.id === "role");
    const position = pack.objectTypes.find((ot) => ot.id === "position");
    const processFlow = pack.rules["process-flow"];
    const edges = pack.relations.edges;
    return {
      kind: "raci",
      id: "raci",
      summary:
        "Performers (role/position/organisation) own activities via RACI_RESPONSIBLE; place under each activity. Split dual 'A och B' titles into two symbols unless intentional joint function.",
      objectTypes: { role, position },
      naming: pack.naming?.patterns
        ? {
            role: pack.naming.patterns.role,
            position: pack.naming.patterns.position,
            organisation: pack.naming.patterns.organisation,
          }
        : undefined,
      processFlow,
      edges,
      nextSuggestedTools: [
        "set_activity_performer",
        "search_symbols",
        "validate_against_methodology",
        "describe_role",
      ],
    };
  }

  if (pack.rules[t]) {
    return { kind: "rule", ...(pack.rules[t] as object) };
  }
  if (pack.documents[t]) {
    return { kind: "documents", ...(pack.documents[t] as object) };
  }
  if (pack.structure[t]) {
    return { kind: "structure", ...(pack.structure[t] as object) };
  }
  if (pack.relations[t]) {
    return { kind: "relations", ...(pack.relations[t] as object) };
  }

  return {
    kind: "index",
    availableTopics: [
      ...pack.objectTypes.map((o) => o.id),
      ...pack.modelTypes.map((m) => m.id),
      ...Object.keys(pack.rules),
      ...Object.keys(pack.documents),
      ...Object.keys(pack.structure),
      ...Object.keys(pack.relations),
      "sources",
    ],
  };
}

type BundlePart = { topic: string; text: string };

function asLines(value: unknown, prefix = "- "): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((v) => asLines(v, prefix));
  }
  if (typeof value === "string") return [`${prefix}${value.replace(/\s+/g, " ").trim()}`];
  return [];
}

/** One rule file as plain text: its summary, guidance, rules (id, severity, description, hint), examples. */
function ruleAsText(id: string, rule: unknown): string {
  const r = (rule ?? {}) as Record<string, unknown>;
  const out: string[] = [`## ${id}`];
  if (typeof r.appliesWhen === "string")
    out.push(`Applies when: ${r.appliesWhen.replace(/\s+/g, " ").trim()}`);
  if (typeof r.summary === "string") out.push(r.summary.replace(/\s+/g, " ").trim());
  for (const key of ["guidance", "agentChecklist", "goodExamples", "antiPatterns"]) {
    const lines = asLines(r[key]);
    if (lines.length) out.push(`${key}:`, ...lines);
  }
  if (Array.isArray(r.examples)) {
    out.push("examples:");
    for (const e of r.examples as Array<{ source?: string; model?: string }>) {
      out.push(`- source: ${e.source ?? ""} → model: ${e.model ?? ""}`);
    }
  }
  const rules = Array.isArray(r.rules) ? (r.rules as Array<Record<string, unknown>>) : [];
  if (rules.length) {
    out.push("rules:");
    for (const x of rules) {
      const text = [x.description, x.hint]
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.replace(/\s+/g, " ").trim())
        .join(" Hint: ");
      out.push(`- ${String(x.id)} (${String(x.severity ?? "info")}): ${text}`);
    }
  }
  const form = r.titleForm as Record<string, { target?: string; max?: number }> | undefined;
  if (form) {
    out.push(
      "titleForm (words per title): " +
        Object.entries(form)
          .map(([k, v]) => `${k} ${v.target ?? "?"} (max ${v.max ?? "?"})`)
          .join(", "),
    );
  }
  return out.join("\n");
}

const clip = (text: string, n: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`;
};

/**
 * The rules a model needs while it writes the text, one line each: what the checks will report,
 * with their rule ids, plus the few guidance lines that shape the text. Built from knowledge/.
 */
function compactRules(pack: MethodologyPack, doc: Record<string, unknown>): string {
  const out: string[] = ["# Rules the checks apply (each finding carries the rule id and a hint)"];
  const sf = pack.rules["source-fidelity"] as Record<string, unknown> | undefined;
  if (sf) {
    out.push("## source-fidelity");
    if (typeof sf.appliesWhen === "string") out.push(`Applies when: ${clip(sf.appliesWhen, 300)}`);
    out.push(...asLines(sf.guidance).map((l) => clip(l, 170)));
  }
  const bo = pack.rules["business-objects"] as Record<string, unknown> | undefined;
  if (bo) {
    out.push("## business-objects");
    out.push(
      ...asLines(bo.guidance)
        .slice(0, 4)
        .map((l) => clip(l, 200)),
    );
    const good = Array.isArray(bo.goodExamples)
      ? [...(bo.goodExamples as string[]).slice(0, 2), ...(bo.goodExamples as string[]).slice(-2)]
      : [];
    const bad = Array.isArray(bo.antiPatterns) ? (bo.antiPatterns as string[]).slice(0, 4) : [];
    if (good.length) out.push(`good: ${good.join("; ")}`);
    if (bad.length) out.push(`not: ${bad.map((b) => clip(b, 90)).join("; ")}`);
  }
  const level = pack.rules["process-or-activity"] as Record<string, unknown> | undefined;
  if (level) out.push("## process-or-activity", clip(String(level.compact ?? ""), 200));
  const dp = pack.rules["documents-on-process"] as Record<string, unknown> | undefined;
  if (dp) {
    out.push("## documents-on-process");
    out.push(
      ...asLines(dp.guidance)
        .slice(0, 4)
        .map((l) => clip(l, 170)),
    );
  }
  const naming = pack.naming;
  if (naming) {
    out.push("## naming");
    for (const [k, v] of Object.entries(naming.patterns ?? {})) {
      if (["process", "activity", "businessObject"].includes(k) && v.hint)
        out.push(`${k}: ${clip(v.hint, 150)}`);
    }
    if (naming.titleForm) {
      out.push(
        "titleForm (words per title): " +
          Object.entries(naming.titleForm)
            .map(([k, v]) => `${k} ${v.target ?? "?"} (max ${v.max ?? "?"})`)
            .join(", "),
      );
    }
    for (const r of naming.rules ?? []) {
      const text = r.hint ?? r.description ?? "";
      out.push(`- ${r.id}: ${clip(text, 135)}`);
    }
  }
  const tl = pack.rules["title-language"] as Record<string, unknown> | undefined;
  if (tl) out.push(`## title-language\n${clip(String(tl.summary ?? ""), 260)}`);
  void doc;
  return out.join("\n");
}

function documentToModelBundle(pack: MethodologyPack, compact = false): unknown {
  const doc = (pack.rules["document-to-model"] ?? {}) as Record<string, unknown>;
  const head: string[] = [
    `# ${(doc.title as { en?: string } | undefined)?.en ?? "Document to model"}`,
  ];
  if (typeof doc.principle === "string")
    head.push(`Principle: ${doc.principle.replace(/\s+/g, " ").trim()}`);
  if (typeof doc.summary === "string") head.push(doc.summary.replace(/\s+/g, " ").trim());
  head.push("Source kinds:");
  for (const k of (doc.sourceKinds as Array<{ kind: string; description: string }>) ?? []) {
    head.push(
      `- ${k.kind}: ${compact ? clip(k.description, 130) : k.description.replace(/\s+/g, " ").trim()}`,
    );
  }
  head.push("Steps:", ...asLines(doc.steps, "- "));
  const format: string[] = ["# Text format read by propose_model_from_text"];
  for (const f of (doc.textFormat as Array<{ line: string; meaning: string }>) ?? []) {
    format.push(`${f.line}\n  ${f.meaning.replace(/\s+/g, " ").trim()}`);
  }
  if (typeof doc.example === "string") format.push("Example:", doc.example.trim());
  const parts: BundlePart[] = [
    { topic: "document-to-model", text: head.join("\n") },
    { topic: "text-format", text: format.join("\n") },
  ];
  if (compact) {
    parts.push({ topic: "rules", text: compactRules(pack, doc) });
    return {
      kind: "document-to-model",
      id: "document-to-model",
      compact: true,
      summary: doc.summary,
      note: "Compact: the working method, the text format and the rules the checks apply, about 10 000 characters in 3 parts. Call without compact for the full rule texts.",
      parts,
    };
  }
  for (const id of (doc.includes as string[] | undefined) ?? []) {
    if (pack.rules[id]) parts.push({ topic: id, text: ruleAsText(id, pack.rules[id]) });
  }
  return {
    kind: "document-to-model",
    id: "document-to-model",
    summary: doc.summary,
    note: "parts[] are plain text in reading order; each is short enough to give to an agent as one message.",
    parts,
  };
}

type LanguageCheck = {
  title: string;
  objectType: string;
  pass: boolean;
  hint: string;
  rule: NamingRule;
};

type LanguageDef = {
  names?: string[];
  functionWords?: string[];
  letters?: string;
  words?: string[];
};

function languageDefs(pack: MethodologyPack): Record<string, LanguageDef> {
  const rule = pack.rules["title-language"] as
    | { languages?: Record<string, LanguageDef> }
    | undefined;
  return rule?.languages ?? {};
}

/** 'sv', 'Svenska', 'sv-SE', 'Swedish' → the key used in knowledge/rules/title-language.yaml. */
export function resolveTitleLanguage(pack: MethodologyPack, language: string): string | undefined {
  const needle = normalize(language);
  for (const [key, def] of Object.entries(languageDefs(pack))) {
    if (key === needle || (def.names ?? []).some((n) => normalize(n) === needle)) return key;
  }
  return undefined;
}

/**
 * Which other language a title clearly belongs to ('sv' for 'Skapa offert och avtal'), and the
 * words that tell. A word of another language's own vocabulary ('Manager', 'Review') tells
 * wherever it stands, also in a title that is otherwise in the primary language; function words
 * and letters tell only when the title carries none of the primary language. A title without
 * such markers (a product name, 'Cinode CRM') is never reported.
 */
export function foreignTitleMarkers(
  pack: MethodologyPack,
  title: string,
  primary: string,
): { language: string; words: string[] } | undefined {
  const defs = languageDefs(pack);
  const own = defs[primary];
  if (!own) return undefined;
  const words = plainTitle(title)
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  for (const [key, def] of Object.entries(defs)) {
    if (key === primary) continue;
    const vocabulary = [...new Set(words.filter((w) => (def.words ?? []).includes(w)))];
    if (vocabulary.length > 0) return { language: key, words: vocabulary };
  }
  const markers = (def: LanguageDef) =>
    words.filter((w) => (def.functionWords ?? []).includes(w)).length +
    (def.letters
      ? [...plainTitle(title).toLowerCase()].filter((c) => def.letters?.includes(c)).length
      : 0);
  if (markers(own) > 0) return undefined;
  for (const [key, def] of Object.entries(defs)) {
    if (key !== primary && markers(def) > 0) return { language: key, words: [] };
  }
  return undefined;
}

/** The language running text is written in, by its function words. */
export function proseLanguage(pack: MethodologyPack, text: string): string | undefined {
  const words = text.toLowerCase().split(/[^\p{L}]+/u);
  const [best, next] = Object.entries(languageDefs(pack))
    .map(([key, def]) => ({
      key,
      hits: words.filter((w) => (def.functionWords ?? []).includes(w)).length,
    }))
    .sort((a, b) => b.hits - a.hits);
  return best && best.hits > (next?.hits ?? 0) ? best.key : undefined;
}

/** The language of {@link foreignTitleMarkers}, without the words. */
export function foreignTitleLanguage(
  pack: MethodologyPack,
  title: string,
  primary: string,
): string | undefined {
  return foreignTitleMarkers(pack, title, primary)?.language;
}

/** `title-language` checks for every title in a proposal. */
export function titleLanguageChecks(
  pack: MethodologyPack,
  titles: Array<{ title: string; objectType: string }>,
  language: string,
): LanguageCheck[] {
  const primary = resolveTitleLanguage(pack, language);
  if (!primary) return [];
  const hint = pack.naming?.rules?.find((r) => r.id === "title-language")?.hint?.trim() ?? "";
  const seen = new Set<string>();
  const out: LanguageCheck[] = [];
  for (const t of titles) {
    const key = `${t.objectType}|${t.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const other = foreignTitleMarkers(pack, t.title, primary);
    if (other) {
      const said = other.words.length ? ` (${other.words.join(", ")})` : "";
      out.push({
        title: t.title,
        objectType: t.objectType,
        pass: false,
        hint: `Looks ${other.language}${said}, the model is ${primary}. ${hint}`,
        rule: "title-language",
      });
    }
  }
  return out;
}

type TitleFormDef = {
  infinitiveEnding?: string;
  shortInfinitives?: string[];
  nounEndings?: string[];
  verbsWithNounEnding?: string[];
  otherIsNotInfinitive?: boolean;
};

export type TitleForm = "noun" | "ok" | "unsure";

/**
 * Is the first word of a process or activity title a verb? 'noun' only when its shape says so
 * (Swedish -ning, -else, -het, -nad, -ande, -ion; English -ing, -tion, -ment and the like);
 * 'ok' when it has the Swedish infinitive shape; everything else is 'unsure' and not reported.
 */
export function titleForm(pack: MethodologyPack, title: string, language: string): TitleForm {
  const key = resolveTitleLanguage(pack, language);
  const defs = (
    pack.rules["title-form"] as { languages?: Record<string, TitleFormDef> } | undefined
  )?.languages;
  const def = key ? defs?.[key] : undefined;
  if (!def) return "unsure";
  const first = plainTitle(title)
    .replace(/^[\d.\s)\-–]+/u, "")
    .split(/[^\p{L}]+/u)
    .find(Boolean)
    ?.toLowerCase();
  if (!first) return "unsure";
  if ((def.verbsWithNounEnding ?? []).includes(first)) return "unsure";
  if ((def.nounEndings ?? []).some((e) => first.length > e.length + 1 && first.endsWith(e))) {
    return "noun";
  }
  if (def.infinitiveEnding && first.length > 1 && first.endsWith(def.infinitiveEnding)) return "ok";
  if ((def.shortInfinitives ?? []).includes(first)) return "ok";
  return def.otherIsNotInfinitive ? "noun" : "unsure";
}

const FORM_TYPES = new Set(["process", "activity", "aktivitet", "processteg"]);

/** A title that fails a naming rule, with the rule and what to do. */
export type TitleIssue = { title: string; objectType: string; rule: NamingRule; hint: string };

/**
 * Every naming rule that applies to a title, for titles that are not written yet (a process
 * register, a list of names): the object type's pattern and length, the verb form of a process
 * or activity, and the language of the model. A process or activity title that joins two
 * names with '/' or '&' is two in one. Only failing titles are returned.
 */
export function checkTitles(
  pack: MethodologyPack,
  titles: Array<{ title: string; objectType: string; previousActivityTitle?: string }>,
  language?: string,
): TitleIssue[] {
  const out: TitleIssue[] = [];
  const seen = new Set<string>();
  const add = (issue: TitleIssue) => {
    const key = `${issue.objectType}|${issue.title}|${issue.rule}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(issue);
    }
  };
  const named = titles.filter(
    (t) => !DOCUMENT_TYPE_IDS.has(findObjectType(pack, t.objectType)?.id ?? ""),
  );
  for (const t of named) {
    const naming =
      t.previousActivityTitle && findObjectType(pack, t.objectType)?.id === "businessObject"
        ? checkBusinessObjectValue(pack, t.title, t.previousActivityTitle)
        : checkNaming(pack, t.objectType, t.title);
    if (!naming.pass) {
      add({
        title: t.title,
        objectType: t.objectType,
        rule: naming.rule ?? "title-length",
        hint: naming.hint ?? "",
      });
    }
    if (FORM_TYPES.has(t.objectType.toLowerCase()) && /\s\/\s|&/u.test(t.title)) {
      add({
        title: t.title,
        objectType: t.objectType,
        rule: "title-length",
        hint: ruleHint(
          pack,
          "title-length",
          "A title is a short name; '/' or '&' joins two names in one.",
        ),
      });
    }
  }
  if (language) {
    for (const c of [
      ...titleFormChecks(pack, named, language),
      ...titleLanguageChecks(pack, named, language),
    ]) {
      add({ title: c.title, objectType: c.objectType, rule: c.rule, hint: c.hint });
    }
  }
  return out;
}

/**
 * For a title that starts with another form of a verb, such as the imperative 'Genomför': the
 * infinitive to write instead, where the language makes it by adding the ending.
 */
function infinitiveHint(
  pack: MethodologyPack,
  title: string,
  language: string,
): string | undefined {
  const key = resolveTitleLanguage(pack, language);
  const defs = (
    pack.rules["title-form"] as { languages?: Record<string, TitleFormDef> } | undefined
  )?.languages;
  const def = key ? defs?.[key] : undefined;
  const ending = def?.infinitiveEnding;
  const word = plainTitle(title)
    .replace(/^[\d.\s)\-–]+/u, "")
    .split(/[^\p{L}]+/u)
    .find(Boolean);
  if (!ending || !word || word.length < 2 || /[aeiouyåäö]$/iu.test(word)) return undefined;
  const lower = word.toLowerCase();
  if ((def?.nounEndings ?? []).some((e) => lower.length > e.length + 1 && lower.endsWith(e))) {
    return undefined;
  }
  return `'${word}' is not the infinitive (it reads as the imperative). Write '${word}${ending}' and keep the rest of the title.`;
}

/** `title-verb-form` checks for process and activity titles; other object types are skipped. */
export function titleFormChecks(
  pack: MethodologyPack,
  titles: Array<{ title: string; objectType: string }>,
  language: string,
): LanguageCheck[] {
  const hint = ruleHint(pack, "title-verb-form", "");
  const seen = new Set<string>();
  const out: LanguageCheck[] = [];
  for (const t of titles) {
    if (!FORM_TYPES.has(t.objectType.toLowerCase())) continue;
    const key = `${t.objectType}|${t.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (titleForm(pack, t.title, language) === "noun") {
      out.push({
        title: t.title,
        objectType: t.objectType,
        pass: false,
        hint: infinitiveHint(pack, t.title, language) ?? hint,
        rule: "title-verb-form",
      });
    }
  }
  return out;
}
