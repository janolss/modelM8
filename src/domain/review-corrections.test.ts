import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CORRECTIONS, withCorrections } from "./review-corrections.js";

describe("review corrections", () => {
  it("covers every finding the review can report", () => {
    const ids = ["process-review.ts", "process-reader.ts", "translation-check.ts"].flatMap((file) =>
      [
        ...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(
          /\bid: "([^"]+)",\s*severity/g,
        ),
      ].map((m) => m[1] as string),
    );
    expect(ids.length).toBeGreaterThan(30);
    expect(ids.filter((id) => !(id in CORRECTIONS))).toEqual([]);
  });

  it("lists the tools for errors and warnings only", () => {
    const { findings, correctionTools } = withCorrections([
      { id: "compound-performer-title", severity: "warning" },
      { id: "activity-missing-performer", severity: "info" },
    ]);
    expect(findings[1]?.fixWith).toEqual(["set_activity_performer"]);
    expect(correctionTools).toEqual([
      "delete_canvas_edge",
      "delete_canvas_vertex",
      "set_activity_performer",
    ]);
  });
});
