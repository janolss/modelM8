import { describe, expect, it } from "vitest";
import { checkActivityProbe } from "./ims-activity-probe.js";

function fixture() {
  const vertices = ["a", "b"].map((uuid) => ({
    uuid,
    y: 100,
    height: 30,
    symbol: { uuid: `s${uuid}`, objectType: "ACTIVITY" },
  }));
  const edges = [];
  for (const [uuid, objectType] of [
    ["app", "APPLICATION"],
    ["req", "REQUIREMENT"],
    ["doc", "CORE_DOCUMENT"],
  ]) {
    for (const activity of ["a", "b"]) {
      const above = uuid === "req" || (uuid === "doc" && activity === "a");
      vertices.push({
        uuid: uuid + activity,
        symbol: { uuid, objectType },
        height: 25,
        y: above ? 50 : 150,
      });
      edges.push({
        fromVertex: uuid + activity,
        toVertex: activity,
        edgeType: above ? "CONTROLS" : "IS_USED_BY",
      });
    }
  }
  return {
    activities: ["a", "b"],
    application: "app",
    requirement: "req",
    document: "doc",
    canvas: { vertices, edges },
  };
}

describe("K01 activity probe", () => {
  it("tracks reused symbols, with one document governing A and supporting B", () => {
    const data = fixture();
    const result = checkActivityProbe(data);
    expect(result.findings).toEqual([]);
    expect(result.observed).toHaveLength(6);
    expect(checkActivityProbe(JSON.parse(JSON.stringify(data)))).toEqual(result);
  });
  it("accepts expanded edge references and flat symbols", () => {
    const data = fixture();
    const vertices = data.canvas.vertices.map((v) => ({
      ...v,
      symbol: v.symbol.uuid,
      objectType: v.symbol.objectType,
    }));
    const edges = data.canvas.edges.map((e) => ({ ...e, toVertex: { uuid: e.toVertex } }));
    expect(checkActivityProbe({ ...data, canvas: { vertices, edges } }).ok).toBe(true);
  });
  it("does not accept an empty or ambiguous probe", () => {
    expect(() => checkActivityProbe({})).toThrow();
    expect(() => checkActivityProbe({ ...fixture(), application: "doc" })).toThrow();
  });
  it.each<[string, (canvas: ReturnType<typeof fixture>["canvas"]) => void]>([
    [
      "wrong-type",
      (c) => {
        c.vertices[4].symbol.objectType = "CORE_DOCUMENT";
      },
    ],
    [
      "reversed",
      (c) => {
        c.edges[0] = { fromVertex: "a", toVertex: "appa", edgeType: "IS_USED_BY" };
      },
    ],
    [
      "wrong-side",
      (c) => {
        c.vertices[2].y = 120;
      },
    ],
    [
      "missing",
      (c) => {
        c.edges.pop();
      },
    ],
    [
      "wrong-target",
      (c) => {
        c.edges[1].toVertex = "a";
      },
    ],
    [
      "wrong-relation",
      (c) => {
        c.edges[5].edgeType = "CONTROLS";
      },
    ],
    [
      "link-count",
      (c) => {
        c.edges.push(c.edges[2]);
      },
    ],
    [
      "placement-count",
      (c) => {
        c.vertices[3].symbol.uuid = "other";
      },
    ],
  ])("detects %s", (code, change) => {
    const data = fixture();
    change(data.canvas);
    const result = checkActivityProbe(data);
    expect(result.ok).toBe(false);
    expect(result.findings.some((f) => f.startsWith(`${code}:`))).toBe(true);
  });
});

import { requireImsTypes } from "./ims-preflight.js";

it("fails before writing if a requirement would have to become a document", () => {
  expect(() => requireImsTypes(["CORE_DOCUMENT"], ["requirement"])).toThrow(
    "missing-symbol-type: requirement",
  );
  expect(() => requireImsTypes([], ["activity"])).toThrow("missing-symbol-type");
  requireImsTypes(["REQUIREMENT", "CORE_DOCUMENT"], ["requirement", "core_document"]);
});
it("flags a hidden arrow", () => {
  const data = fixture();
  Object.assign(data.canvas.edges[0], { hideArrow: true });
  expect(checkActivityProbe(data).findings).toContain("hidden-arrow:appa");
});
it("checks actual label rectangles within the same language, including one unit of overlap", () => {
  const data = fixture();
  const box = { x: 1, y: 5, width: 30, height: 27 };
  Object.assign(data.canvas.vertices[2], { labels: { sv: box, en: box } });
  Object.assign(data.canvas.vertices[3], {
    labels: { sv: { ...box, x: 30 }, en: { ...box, x: 31 } },
  });
  expect(checkActivityProbe(data).findings).toEqual(["label-overlap:sv:appa:appb"]);
});
