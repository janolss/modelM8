/**
 * What every new repository gets in the call that creates it: the languages it was asked
 * for, and one description type for every model and every symbol.
 */
import type { TwoC8Client } from "../api/twoc8-client.js";

export type RequestedLanguage = { name: string; locale: string; default?: boolean };

/** The symbol types of the 2c8 API. Decision rules (vägval) are DECISION. */
const SYMBOL_TYPES = [
  "ADAPTATION",
  "ACTIVITY",
  "APPLICATION",
  "APPLICATION_COLLABORATION",
  "APPLICATION_COMPONENT",
  "APPLICATION_FUNCTION",
  "APPLICATION_INTERACTION",
  "APPLICATION_INTERFACE",
  "APPLICATION_SERVICE",
  "ARCHIVE",
  "BPMN_GROUP",
  "BUSINESS_OBJECT",
  "CAPABILITY",
  "CORE_DOCUMENT",
  "DECISION",
  "FORUM",
  "INFO_AREA",
  "INFO_ENTITY",
  "INFO_FRAME",
  "INFO_GROUP",
  "INDICATOR",
  "INDIVIDUAL",
  "INTERESTED_PARTY",
  "JOIN",
  "LOCATION",
  "MESSAGE",
  "NOTE",
  "ORGANISATION",
  "POSSIBILITY",
  "POSITION",
  "POSITION_TORSO",
  "PROBLEM",
  "PROCESS",
  "PROJECT",
  "REQUIREMENT",
  "RISK",
  "ROLE",
  "STRENGTH",
  "TARGET",
  "TEXT",
  "TIME",
  "TOOL",
  "WEAKNESS",
  "WEB_COMPONENT",
];

/** "MODEL" stands for every kind of model. */
export const DESCRIPTION_CONNECTIONS = ["MODEL", ...SYMBOL_TYPES].map((type) => ({
  type,
  position: 1,
  hidden: "",
}));

const TITLES = { sv: "Beskrivning", other: "Description" };

type Language = { uuid?: string; name?: string; defaultLanguage?: boolean };
type DescriptionType = {
  uuid?: string;
  titles?: Record<string, { title?: string }>;
  connectedTo?: Array<{ type?: string }>;
};

const key = (name: string | undefined) => (name ?? "").trim().toLowerCase();

type Page<T> = { data?: T[] } | T[];

const rows = <T>(page: Page<T>): T[] => (Array.isArray(page) ? page : (page.data ?? []));

export async function listLanguages(client: TwoC8Client, repositoryId: string) {
  return rows(
    await client.request<Page<Language>>({
      path: "/api/v1/repositories/{repositoryId}/languages",
      pathParams: { repositoryId },
    }),
  );
}

async function listDescriptionTypes(client: TwoC8Client, repositoryId: string) {
  return rows(
    await client.request<Page<DescriptionType>>({
      path: "/api/v1/repositories/{repositoryId}/description-types",
      pathParams: { repositoryId },
    }),
  );
}

/** Checks the languages, creates the description type and reads both back. */
export async function completeRepository(
  client: TwoC8Client,
  repositoryId: string,
  requested: RequestedLanguage[],
) {
  const languages = await listLanguages(client, repositoryId);
  const missing = requested.filter((r) => !languages.some((l) => key(l.name) === key(r.name)));
  if (missing.length) {
    throw new Error(
      `the repository lacks the language(s) ${missing.map((m) => m.name).join(", ")}`,
    );
  }
  const titles = Object.fromEntries(
    languages.flatMap((language) => {
      if (!language.uuid) return [];
      const asked = requested.find((r) => key(r.name) === key(language.name));
      const swedish = asked?.locale.startsWith("sv") || key(language.name) === "svenska";
      return [[language.uuid, { title: swedish ? TITLES.sv : TITLES.other, translated: true }]];
    }),
  );
  const ours = (type: DescriptionType) =>
    Object.values(type.titles ?? {}).some((t) => Object.values(TITLES).includes(t.title ?? ""));
  // A repository made from a template may already have one.
  const existing = (await listDescriptionTypes(client, repositoryId)).find(ours);
  if (existing?.uuid) {
    await client.request({
      method: "PATCH",
      path: "/api/v1/repositories/{repositoryId}/description-types/{descriptionTypeId}",
      pathParams: { repositoryId, descriptionTypeId: existing.uuid },
      body: { titles, connectedTo: DESCRIPTION_CONNECTIONS },
    });
  } else {
    await client.request({
      method: "POST",
      path: "/api/v1/repositories/{repositoryId}/description-types",
      pathParams: { repositoryId },
      body: {
        titles,
        dataType: "se.conciliate.rich.text",
        inputType: "rich-text-editor",
        connectedTo: DESCRIPTION_CONNECTIONS,
      },
    });
  }
  const saved = (await listDescriptionTypes(client, repositoryId)).find(ours);
  if (!saved?.uuid) throw new Error("the description type was not found after it was created");
  const connected = new Set((saved.connectedTo ?? []).map((c) => c.type));
  const unconnected = DESCRIPTION_CONNECTIONS.filter((c) => !connected.has(c.type));
  if (unconnected.length) {
    throw new Error(
      `the description type is not connected to ${unconnected.map((c) => c.type).join(", ")}`,
    );
  }
  return {
    languages: languages.map((l) => ({
      uuid: l.uuid,
      name: l.name,
      default: l.defaultLanguage === true,
    })),
    descriptionType: { uuid: saved.uuid, titles: saved.titles },
  };
}
