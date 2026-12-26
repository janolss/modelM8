import { describe, expect, it } from "vitest";
import { twinsOf } from "./object-twins.js";

const object = (uuid: string, objectType: string, sv: string, en: string) => ({
  uuid,
  objectType,
  titles: { sv: { title: sv }, en: { title: en } },
});

describe("an object is stored once", () => {
  const all = [
    object("a", "ACTIVITY", "Kontakta kund", "Contact customer"),
    object("b", "ROLE", "Säljare", "Sales"),
    object("c", "PROCESS", "Sälja", "Sales"),
  ];

  it("finds it by a name in any language, soft hyphens aside", () => {
    const found = twinsOf(all, { uuid: "x", objectType: "ACTIVITY" }, [
      "Ta kontakt med kund",
      "contact cus\u00adtomer",
    ]);
    expect(found.map((o) => o.uuid)).toEqual(["a"]);
  });

  it("keeps types apart and never finds the object itself", () => {
    expect(twinsOf(all, { uuid: "b", objectType: "ROLE" }, ["Sales"])).toEqual([]);
    expect(twinsOf(all, { uuid: "x", objectType: "ROLE" }, ["Sales"])).toHaveLength(1);
  });
});
