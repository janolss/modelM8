import { describe, expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { completeRepository, DESCRIPTION_CONNECTIONS } from "./repository-setup.js";
import { WriteScope } from "./write-scope.js";

const requested = [
  { name: "Svenska", locale: "sv_SE", default: true },
  { name: "English", locale: "en_GB" },
];
const languages = [
  { uuid: "sv", name: "Svenska", defaultLanguage: true },
  { uuid: "en", name: "English" },
];

function backend(options: { languages?: unknown[]; drop?: boolean } = {}) {
  const types: Array<Record<string, unknown>> = [];
  const writes: Array<Record<string, unknown>> = [];
  const client = {
    async request(call: { method?: string; path: string; body?: Record<string, unknown> }) {
      if (call.method) {
        writes.push(call.body ?? {});
        if (!options.drop) types.push({ uuid: "d1", ...call.body });
        return {};
      }
      return { data: call.path.endsWith("/languages") ? (options.languages ?? languages) : types };
    },
  } as unknown as TwoC8Client;
  return { client, writes };
}

describe("a new repository", () => {
  it("gets one description type for every model and symbol, titled in each language", async () => {
    const { client, writes } = backend();
    const done = await completeRepository(client, "repo", requested);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.titles).toEqual({
      sv: { title: "Beskrivning", translated: true },
      en: { title: "Description", translated: true },
    });
    expect(writes[0]?.connectedTo).toEqual(DESCRIPTION_CONNECTIONS);
    expect(DESCRIPTION_CONNECTIONS.map((c) => c.type)).toEqual(
      expect.arrayContaining(["MODEL", "PROCESS", "ACTIVITY", "BUSINESS_OBJECT", "DECISION"]),
    );
    expect(done.descriptionType.uuid).toBe("d1");
  });

  it("is not complete when a language is missing or the type cannot be read back", async () => {
    await expect(
      completeRepository(backend({ languages: [languages[0]] }).client, "repo", requested),
    ).rejects.toThrow(/lacks the language\(s\) English/);
    await expect(
      completeRepository(backend({ drop: true }).client, "repo", requested),
    ).rejects.toThrow(/not found after it was created/);
  });

  it("can be finished before the write scope is locked to it, and no longer", async () => {
    const scope = new WriteScope({
      denyRepositoryIds: [],
      denyRepositoryNames: [],
      autoLockOnCreate: false,
      requireLockBeforeWrite: true,
      unlockMode: "restart",
    });
    await scope.whileCreating("new", async () => scope.assertWritable("new"));
    expect(() => scope.assertWritable("new")).toThrow(/unlocked/);
  });
});
