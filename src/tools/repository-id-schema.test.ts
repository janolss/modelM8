import { describe, expect, it } from "vitest";
import * as z from "zod/v4";
import { repositoryId } from "./schemas.js";

describe("repositoryId schema", () => {
  const schema = z.object({ repositoryId });

  it("accepts a UUID in any letter case and trims it", () => {
    const id = "0B6F6F7E-1111-4222-8333-944444444444";
    expect(schema.parse({ repositoryId: ` ${id} ` }).repositoryId).toBe(id);
    expect(schema.parse({ repositoryId: id.toLowerCase() }).repositoryId).toBe(id.toLowerCase());
  });

  it("passes the draft alias on so that the write scope can explain the refusal", () => {
    expect(schema.parse({ repositoryId: "Draft" }).repositoryId).toBe("Draft");
  });

  it("refuses anything else, including path segments", () => {
    for (const value of ["", "repo", "..", ".", "a/b", "0b6f6f7e-1111-4222-8333-94444444444"]) {
      expect(schema.safeParse({ repositoryId: value }).success, value).toBe(false);
    }
  });
});
