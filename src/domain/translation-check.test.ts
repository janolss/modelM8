import { expect, it } from "vitest";
import type { TwoC8Client } from "../api/twoc8-client.js";
import { checkTranslations, translationFindings } from "./translation-check.js";

const client = (symbols: Record<string, Record<string, { title: string }>>) =>
  ({
    request: async (req: { path: string; pathParams: { symbolId?: string } }) =>
      req.path.endsWith("/languages")
        ? {
            data: [
              { uuid: "en", name: "English", defaultLanguage: true },
              { uuid: "sv", name: "Svenska" },
            ],
            // 2c8 always gives the total (checked against the test server).
            total: 2,
          }
        : { titles: symbols[req.pathParams.symbolId ?? ""] },
  }) as unknown as TwoC8Client;

const both = (en: string, sv: string) => ({ en: { title: en }, sv: { title: sv } });
const canvas = { vertices: [{ symbol: "a" }, { symbol: "b" }, { symbol: "a" }], edges: [] };

it("a title mirrored to the default language is untranslated", async () => {
  const check = await checkTranslations(
    client({
      a: both("Planera revision", "Planera revision"),
      b: { sv: { title: "Revisionsplan" } },
    }),
    {
      repositoryId: "r",
      modelId: "m",
      model: { titles: both("Internal audit", "Internrevision") },
      canvas,
    },
  );
  expect(check.passed).toBe(false);
  expect(check.symbolIds).toEqual(["a", "b"]);
  expect(check.untranslated.map((u) => [u.id, u.languageId, u.reason])).toEqual([
    ["a", "sv", "same-as-default"],
    ["b", "en", "missing"],
  ]);
  // One finding for all of them; the ids are in `untranslated`.
  expect(translationFindings(check).map((f) => f.titles)).toEqual([
    ["Planera revision", "Revisionsplan"],
  ]);
});

it("declared proper names pass and are listed", async () => {
  const check = await checkTranslations(
    client({ a: both("Cinode CRM", "Cinode CRM"), b: both("Auditor", "Revisor") }),
    {
      repositoryId: "r",
      modelId: "m",
      model: { titles: both("Sales", "Försäljning") },
      canvas,
      unchangedTitles: ["cinode crm"],
    },
  );
  expect(check.passed).toBe(true);
  expect(check.unchangedProperNames).toEqual(["Cinode CRM"]);
});

it("a check that cannot be made does not pass", async () => {
  const failing = {
    request: async () => {
      throw new Error("offline");
    },
  } as unknown as TwoC8Client;
  const check = await checkTranslations(failing, {
    repositoryId: "r",
    modelId: "m",
    model: null,
    canvas,
  });
  expect(check.passed).toBe(false);
  expect(translationFindings(check)[0]?.id).toBe("translation-check-failed");
});

it("checks every repository language, also beyond the first page", async () => {
  const languages = ["en", "sv", "de"].map((id) => ({
    uuid: id,
    name: id,
    defaultLanguage: id === "en",
  }));
  const paged = {
    request: async (req: { path: string; query?: { startAt: number } }) => {
      if (!req.path.endsWith("/languages")) return { titles: {} };
      const start = req.query?.startAt ?? 0;
      return { data: languages.slice(start, start + 2), total: 3 };
    },
  } as unknown as TwoC8Client;
  const check = await checkTranslations(paged, {
    repositoryId: "r",
    modelId: "m",
    model: { titles: both("Internal audit", "Internrevision") },
    canvas: { vertices: [], edges: [] },
  });
  expect(check.languages.map((l) => l.id)).toEqual(["en", "sv", "de"]);
  expect(check.untranslated.map((u) => u.languageId)).toEqual(["de"]);
});
