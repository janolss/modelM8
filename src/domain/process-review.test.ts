import { describe, expect, it } from "vitest";
import type { CanvasDto, FlowStep } from "../api/types.js";
import { ownProcessSymbolFindings, reviewProcessCanvas } from "./process-review.js";
import { buildFlowFromCanvas } from "./reader/flow-from-canvas.js";

function vertex(
  uuid: string,
  objectType: string,
  x: number,
  y: number,
  title: string,
): NonNullable<CanvasDto["vertices"]>[number] {
  return {
    uuid,
    objectType,
    x,
    y,
    width: 75,
    height: 50,
    labels: { lang: { title } },
  };
}

describe("reviewProcessCanvas", () => {
  it("only credits a responsible edge between an activity and a performer", () => {
    const vertices = [
      vertex("act", "activity", 200, 120, "Handlägg"),
      vertex("role", "role", 200, 220, "Handläggare"),
      vertex("bo", "businessObject", 320, 120, "Ärende"),
    ];
    const review = (edges: NonNullable<CanvasDto["edges"]>) => {
      const canvas = { vertices, edges };
      return reviewProcessCanvas({
        canvas,
        steps: buildFlowFromCanvas({ model: null, canvas }).steps,
        modelKind: "process",
      }).findings.map((finding) => finding.id);
    };
    for (const edge of [
      { uuid: "e", edgeType: "raciaccountable", fromVertex: "role", toVertex: "act" },
      { uuid: "e", edgeType: "raciresponsible", fromVertex: "bo", toVertex: "act" },
      { uuid: "e", edgeType: "raciresponsible", fromVertex: "role", toVertex: "bo" },
      { uuid: "e", edgeType: "raciresponsible", fromVertex: "missing", toVertex: "act" },
    ]) {
      const findings = review([edge]);
      expect(findings).toContain("activity-missing-performer");
    }
    for (const [fromVertex, toVertex] of [
      ["role", "act"],
      ["act", "role"],
    ]) {
      const findings = review([{ uuid: "e", edgeType: "RACI_RESPONSIBLE", fromVertex, toVertex }]);
      expect(findings).not.toContain("activity-missing-performer");
      expect(findings).not.toContain("orphan-performer-vertex");
    }
  });

  it("detects performer fan-out by activity vertex, including reversed edges and equal titles", () => {
    const canvas: CanvasDto = {
      vertices: [
        vertex("role", "role", 100, 220, "Handläggare"),
        vertex("act1", "activity", 100, 120, "Handlägg"),
        vertex("act2", "activity", 300, 120, "Handlägg"),
      ],
      edges: [
        { uuid: "e1", edgeType: "responsible", fromVertex: "role", toVertex: "act1" },
        { uuid: "e2", edgeType: "responsible", fromVertex: "act2", toVertex: "role" },
      ],
    };
    const result = reviewProcessCanvas({
      canvas,
      steps: buildFlowFromCanvas({ model: null, canvas }).steps,
      modelKind: "process",
    });
    expect(result.findings).toContainEqual(
      expect.objectContaining({ id: "role-fan-out", vertexIds: ["role"] }),
    );
    canvas.edges = [
      { uuid: "e1", edgeType: "responsible", fromVertex: "role", toVertex: "act1" },
      { uuid: "duplicate", edgeType: "responsible", fromVertex: "role", toVertex: "act1" },
    ];
    const single = reviewProcessCanvas({
      canvas,
      steps: buildFlowFromCanvas({ model: null, canvas }).steps,
      modelKind: "process",
    });
    expect(single.findings.map((finding) => finding.id)).not.toContain("role-fan-out");
  });

  it("flags missing performer and missing BO I/O on a lone activity", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-act",
        objectType: "activity",
        title: "Registrera order",
        x: 200,
        y: 120,
        width: 75,
        height: 50,
        inputs: [],
        outputs: [],
        responsible: [],
      },
    ];
    const canvas: CanvasDto = {
      vertices: [vertex("v-act", "activity", 200, 120, "Registrera order")],
      edges: [],
    };
    const result = reviewProcessCanvas({ steps, canvas, modelKind: "process" });
    const ids = result.findings.map((f) => f.id);
    expect(ids).toContain("activity-missing-input-bo");
    expect(ids).toContain("activity-missing-output-bo");
    expect(ids).toContain("activity-missing-performer");
    expect(result.summary.ok).toBe(false);
  });

  it("flags forbidden join symbols", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-join",
        objectType: "join",
        title: "Förbinda",
        x: 200,
        y: 120,
      },
    ];
    const canvas: CanvasDto = {
      vertices: [vertex("v-join", "join", 200, 120, "Förbinda")],
      edges: [],
    };
    const result = reviewProcessCanvas({ steps, canvas, modelKind: "process" });
    expect(result.findings.some((f) => f.id === "forbidden-join")).toBe(true);
  });

  it("accepts a minimal BO → activity → BO chain with performer", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-proc",
        symbolId: "s-proc",
        objectType: "process",
        title: "Orderhantering",
        x: 20,
        y: 20,
        width: 75,
        height: 50,
      },
      {
        vertexId: "v-in",
        objectType: "businessObject",
        title: "Kundbehov",
        x: 80,
        y: 135,
        width: 75,
        height: 18,
        outputs: [{ vertexId: "v-act", objectType: "activity", title: "Registrera order" }],
      },
      {
        vertexId: "v-act",
        objectType: "activity",
        title: "Registrera order",
        x: 200,
        y: 119,
        width: 75,
        height: 50,
        inputs: [{ vertexId: "v-in", objectType: "businessObject", title: "Kundbehov" }],
        outputs: [{ vertexId: "v-out", objectType: "businessObject", title: "Order" }],
        responsible: [{ vertexId: "v-role", objectType: "role", title: "Orderadministratör" }],
      },
      {
        vertexId: "v-out",
        objectType: "businessObject",
        title: "Order",
        x: 320,
        y: 135,
        width: 75,
        height: 18,
        inputs: [{ vertexId: "v-act", objectType: "activity", title: "Registrera order" }],
      },
      {
        vertexId: "v-role",
        objectType: "role",
        title: "Orderadministratör",
        x: 200,
        y: 220,
        width: 75,
        height: 40,
      },
    ];
    const canvas: CanvasDto = {
      vertices: [
        vertex("v-proc", "process", 20, 20, "Orderhantering"),
        vertex("v-in", "businessObject", 80, 135, "Kundbehov"),
        vertex("v-act", "activity", 200, 119, "Registrera order"),
        vertex("v-out", "businessObject", 320, 135, "Order"),
        vertex("v-role", "role", 200, 220, "Orderadministratör"),
      ],
      edges: [
        {
          uuid: "e1",
          edgeType: "flow",
          fromVertex: "v-in",
          toVertex: "v-act",
        },
        {
          uuid: "e2",
          edgeType: "flow",
          fromVertex: "v-act",
          toVertex: "v-out",
        },
        {
          uuid: "e3",
          edgeType: "raciresponsible",
          fromVertex: "v-role",
          toVertex: "v-act",
        },
      ],
    };
    const result = reviewProcessCanvas({ steps, canvas, modelKind: "process" });
    const methodologyErrors = result.findings.filter(
      (f) => f.category === "methodology" && f.severity === "error",
    );
    expect(methodologyErrors.map((f) => f.id)).toEqual([]);
    expect(result.findings.map((f) => f.id)).not.toContain("orphan-performer-vertex");
    expect(result.findings.map((f) => f.id)).not.toContain("compound-performer-title");
  });

  it("flags compound performer titles, orphan roles, and role→CONTROLS", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-act",
        objectType: "activity",
        title: "Godkänna plan",
        x: 200,
        y: 120,
        width: 75,
        height: 50,
        inputs: [],
        outputs: [],
        responsible: [
          {
            vertexId: "v-dual",
            objectType: "role",
            title: "Projektägare och Projektkontoret",
          },
        ],
      },
      {
        vertexId: "v-dual",
        objectType: "role",
        title: "Projektägare och Projektkontoret",
        x: 200,
        y: 220,
      },
      {
        vertexId: "v-orphan",
        objectType: "role",
        title: "Kvalitetsfunktion",
        x: 40,
        y: 220,
      },
      {
        vertexId: "v-doc",
        objectType: "core_document",
        title: "Checklista",
        x: 40,
        y: 40,
      },
    ];
    const canvas: CanvasDto = {
      vertices: [
        vertex("v-act", "activity", 200, 120, "Godkänna plan"),
        vertex("v-dual", "role", 200, 220, "Projektägare och Projektkontoret"),
        vertex("v-orphan", "role", 40, 220, "Kvalitetsfunktion"),
        {
          ...vertex("v-doc", "core_document", 40, 40, "Checklista"),
          width: 60,
          height: 40,
        },
      ],
      edges: [
        {
          uuid: "e-raci",
          edgeType: "raciresponsible",
          fromVertex: "v-dual",
          toVertex: "v-act",
        },
        {
          uuid: "e-ctrl",
          edgeType: "controls",
          fromVertex: "v-orphan",
          toVertex: "v-doc",
        },
      ],
    };
    const result = reviewProcessCanvas({ steps, canvas, modelKind: "process" });
    const ids = result.findings.map((f) => f.id);
    expect(ids).toContain("compound-performer-title");
    expect(ids).toContain("orphan-performer-vertex");
    expect(ids).toContain("role-controls-document");
  });

  it("flags wide overview gaps and three-band approved exceptions", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-in",
        objectType: "businessObject",
        title: "Lead",
        x: 50,
        y: 191,
        width: 75,
        height: 18,
        outputs: [{ vertexId: "v-p", objectType: "process", title: "Sell" }],
      },
      {
        vertexId: "v-p",
        objectType: "process",
        title: "Sell",
        x: 250,
        y: 175,
        width: 75,
        height: 50,
        inputs: [{ vertexId: "v-in", objectType: "businessObject", title: "Lead" }],
        outputs: [{ vertexId: "v-out", objectType: "businessObject", title: "Package" }],
      },
      {
        vertexId: "v-out",
        objectType: "businessObject",
        title: "Package",
        x: 450,
        y: 191,
        width: 75,
        height: 18,
        inputs: [{ vertexId: "v-p", objectType: "process", title: "Sell" }],
      },
      {
        vertexId: "v-mgmt",
        objectType: "process",
        title: "Audit",
        x: 100,
        y: 40,
        width: 75,
        height: 50,
        inputs: [],
        outputs: [],
      },
    ];
    const canvas: CanvasDto = {
      vertices: [
        vertex("v-in", "businessObject", 50, 191, "Lead"),
        vertex("v-p", "process", 250, 175, "Sell"),
        vertex("v-out", "businessObject", 450, 191, "Package"),
        vertex("v-mgmt", "process", 100, 40, "Audit"),
      ],
      edges: [
        { uuid: "e1", edgeType: "flow", fromVertex: "v-in", toVertex: "v-p" },
        { uuid: "e2", edgeType: "flow", fromVertex: "v-p", toVertex: "v-out" },
      ],
    };
    // gap in→p = 250-(50+75)=125; with gapX=40 map threshold=80 → spacing-too-wide
    const wide = reviewProcessCanvas({
      steps,
      canvas,
      modelKind: "process-map",
      distance: { top: 40, left: 40, bottom: 40, right: 40 },
      layoutMode: "threeBand",
    });
    expect(wide.findings.some((f) => f.id === "spacing-too-wide")).toBe(true);
    const approved = wide.findings.find((f) => f.id === "process-missing-input-bo-approved");
    expect(approved?.severity).toBe("info");
    expect(wide.findings.some((f) => f.id === "process-missing-input-bo")).toBe(false);
    expect(approved?.suggestion).toMatch(/coreProcessIds|ledning|stöd/i);
  });

  it("threeBand: core-band chevron without FLOW is approved (coreProcessIds)", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-in",
        objectType: "businessObject",
        title: "Incident",
        x: 50,
        y: 191,
        width: 75,
        height: 50,
      },
      {
        vertexId: "v-p",
        objectType: "process",
        title: "Handle incident",
        x: 250,
        y: 175,
        width: 75,
        height: 50,
        inputs: [{ vertexId: "v-in", objectType: "businessObject", title: "Incident" }],
        outputs: [{ vertexId: "v-out", objectType: "businessObject", title: "Problem need" }],
      },
      {
        vertexId: "v-out",
        objectType: "businessObject",
        title: "Problem need",
        x: 450,
        y: 191,
        width: 75,
        height: 50,
      },
      {
        vertexId: "v-peer",
        objectType: "process",
        title: "Planera",
        x: 600,
        y: 175,
        width: 75,
        height: 50,
        inputs: [],
        outputs: [],
      },
    ];
    const canvas: CanvasDto = {
      vertices: [
        vertex("v-in", "businessObject", 50, 191, "Incident"),
        vertex("v-p", "process", 250, 175, "Handle incident"),
        vertex("v-out", "businessObject", 450, 191, "Problem need"),
        vertex("v-peer", "process", 600, 175, "Planera"),
      ],
      edges: [
        { uuid: "e1", edgeType: "flow", fromVertex: "v-in", toVertex: "v-p" },
        { uuid: "e2", edgeType: "flow", fromVertex: "v-p", toVertex: "v-out" },
      ],
    };
    const reviewed = reviewProcessCanvas({
      steps,
      canvas,
      modelKind: "process-map",
      distance: { top: 40, left: 40, bottom: 40, right: 40 },
      layoutMode: "threeBand",
    });
    expect(reviewed.findings.some((f) => f.id === "process-missing-input-bo")).toBe(false);
    expect(
      reviewed.findings.some(
        (f) => f.id === "process-missing-input-bo-approved" && f.titles?.includes("Planera"),
      ),
    ).toBe(true);
  });

  it("does not flag coordinated X- och Y… performer titles as compound", () => {
    const steps: FlowStep[] = [
      {
        vertexId: "v-act",
        objectType: "activity",
        title: "Leder vården",
        x: 200,
        y: 120,
        inputs: [{ vertexId: "v-in", objectType: "businessObject", title: "Behov" }],
        outputs: [{ vertexId: "v-out", objectType: "businessObject", title: "Beslut" }],
        responsible: [
          { vertexId: "v-role", objectType: "position", title: "Hälso- och sjukvårdschef" },
        ],
      },
      {
        vertexId: "v-in",
        objectType: "businessObject",
        title: "Behov",
        x: 80,
        y: 135,
      },
      {
        vertexId: "v-out",
        objectType: "businessObject",
        title: "Beslut",
        x: 320,
        y: 135,
      },
      {
        vertexId: "v-role",
        objectType: "position",
        title: "Hälso- och sjukvårdschef",
        x: 200,
        y: 220,
      },
    ];
    const canvas: CanvasDto = {
      vertices: [
        vertex("v-in", "businessObject", 80, 135, "Behov"),
        vertex("v-act", "activity", 200, 120, "Leder vården"),
        vertex("v-out", "businessObject", 320, 135, "Beslut"),
        vertex("v-role", "position", 200, 220, "Hälso- och sjukvårdschef"),
      ],
      edges: [
        { uuid: "e1", edgeType: "flow", fromVertex: "v-in", toVertex: "v-act" },
        { uuid: "e2", edgeType: "flow", fromVertex: "v-act", toVertex: "v-out" },
        {
          uuid: "e3",
          edgeType: "raciresponsible",
          fromVertex: "v-role",
          toVertex: "v-act",
        },
      ],
    };
    const result = reviewProcessCanvas({ steps, canvas, modelKind: "process" });
    expect(result.findings.map((f) => f.id)).not.toContain("compound-performer-title");
    expect(result.findings.map((f) => f.id)).not.toContain("orphan-performer-vertex");
  });

  it("reports a FLOW line that runs through another symbol as an error", () => {
    const vertices = [
      vertex("a", "activity", 100, 100, "Skicka offert"),
      vertex("bo", "businessObject", 260, 100, "Offert"),
      vertex("b", "activity", 420, 100, "Förhandla"),
      vertex("c", "activity", 420, 300, "Granska"),
    ];
    const run = (points: Array<{ x: number; y: number }>) => {
      const canvas = {
        vertices,
        edges: [{ uuid: "e", edgeType: "FLOW", fromVertex: "bo", toVertex: "c", points }],
      } as CanvasDto;
      return reviewProcessCanvas({
        canvas,
        steps: buildFlowFromCanvas({ model: null, canvas }).steps,
        modelKind: "process",
      }).findings;
    };
    // Back through the activity before it, then down.
    const bad = run([
      { x: 260, y: 125 },
      { x: 150, y: 125 },
      { x: 150, y: 325 },
      { x: 420, y: 325 },
    ]);
    const hit = bad.find((f) => f.id === "flow-through-symbol");
    expect(hit?.severity).toBe("error");
    expect(hit?.titles).toContain("Skicka offert");
    // Out of the right edge, then down on free space, into the left edge.
    const good = run([
      { x: 335, y: 125 },
      { x: 380, y: 125 },
      { x: 380, y: 325 },
      { x: 420, y: 325 },
    ]);
    expect(good.map((f) => f.id)).not.toContain("flow-through-symbol");
  });

  it("does not call a second business object stacked below the primary one off the midline", () => {
    const review = (secondY: number, secondX: number) => {
      const canvas = {
        vertices: [
          vertex("p", "process", 100, 100, "Hantera försäljning"),
          vertex("bo1", "businessObject", 260, 100, "Kundärende"),
          vertex("bo2", "businessObject", secondX, secondY, "Notering i CRM"),
          vertex("p2", "process", 400, 100, "Hantera kundsupport"),
          vertex("bo0", "businessObject", 20, 100, "Lead"),
          vertex("bo3", "businessObject", 540, 100, "Avslutat ärende"),
        ],
        edges: [],
      } as CanvasDto;
      return reviewProcessCanvas({
        canvas,
        steps: buildFlowFromCanvas({ model: null, canvas }).steps,
        modelKind: "process",
      }).findings.map((f) => f.id);
    };
    expect(review(152, 260)).not.toContain("bo-off-spine-midline");
    expect(review(152, 330)).toContain("bo-off-spine-midline");
  });

  it("warns when the label of a business object lies on top of the next one", () => {
    const bo = (uuid: string, y: number, title: string) => ({
      ...vertex(uuid, "businessObject", 260, y, title),
      width: 18,
      height: 18,
    });
    const review = (secondY: number) => {
      const canvas = {
        vertices: [
          bo("a", 135, "Kundärende med avtal och behovsbeskrivning"),
          bo("b", secondY, "Notering i CRM"),
        ],
        edges: [],
      } as CanvasDto;
      return reviewProcessCanvas({
        canvas,
        steps: buildFlowFromCanvas({ model: null, canvas }).steps,
        modelKind: "process",
      }).findings.map((f) => f.id);
    };
    expect(review(170)).toContain("label-overlap");
    expect(review(230)).not.toContain("label-overlap");
  });

  it("reports a pair of overlapping satellites once, under the activity nearest to it", () => {
    const canvas: CanvasDto = {
      vertices: [
        vertex("a1", "activity", 100, 100, "Första"),
        vertex("a2", "activity", 300, 100, "Andra"),
        vertex("a3", "activity", 500, 100, "Tredje"),
        vertex("a4", "activity", 700, 100, "Fjärde"),
        vertex("role", "role", 500, 180, "Handläggare"),
        vertex("app", "application", 505, 185, "System"),
      ],
      edges: [],
    };
    const result = reviewProcessCanvas({
      steps: buildFlowFromCanvas({ model: null, canvas }).steps,
      canvas,
      modelKind: "process",
    });
    const overlaps = result.findings.filter((f) => f.id === "satellite-column-overlap");
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]?.titles?.[0]).toBe("Tredje");
    expect(overlaps[0]?.vertexIds).toEqual(["a3", "role", "app"]);
  });
});

describe("ownProcessSymbolFindings", () => {
  const chevron = (vertexId: string, x: number, y: number, symbolId = "own"): FlowStep => ({
    vertexId,
    symbolId,
    objectType: "process",
    title: "Lead Generation",
    x,
    y,
  });
  const ids = (processes: FlowStep[], hasActivities = true) =>
    ownProcessSymbolFindings(processes, hasActivities).map((f) => [f.id, f.severity]);

  it("accepts the process symbol once in the top-left corner", () => {
    expect(ids([chevron("corner", 20, 20)])).toEqual([]);
  });

  it("reports the same process symbol placed twice, with both placements", () => {
    const findings = ownProcessSymbolFindings(
      [chevron("corner", 20, 20), chevron("second", 140, 20)],
      true,
    );
    expect(findings.map((f) => [f.id, f.severity])).toEqual([["process-symbol-repeated", "error"]]);
    expect(findings[0]?.vertexIds).toEqual(["corner", "second"]);
  });

  it("reports a detail model without its process symbol, or with it outside the corner", () => {
    expect(ids([])).toEqual([["process-symbol-missing", "error"]]);
    expect(ids([chevron("away", 300, 20)])).toEqual([["process-symbol-not-top-left", "error"]]);
  });

  it("leaves models without activities to the process map rules", () => {
    expect(ids([], false)).toEqual([]);
    expect(ids([chevron("a", 100, 100), chevron("b", 100, 100)], false)).toEqual([]);
  });

  it("is part of the review of a detail model", () => {
    const canvas: CanvasDto = {
      vertices: [
        vertex("corner", "process", 20, 20, "Lead Generation"),
        vertex("second", "process", 140, 20, "Lead Generation"),
        vertex("act", "activity", 200, 120, "Registrera leads"),
      ],
      edges: [],
    };
    const steps = buildFlowFromCanvas({ model: null, canvas }).steps.map((s) =>
      s.objectType === "process" ? { ...s, symbolId: "own" } : s,
    );
    const found = reviewProcessCanvas({ canvas, steps, modelKind: "process" }).findings.map(
      (f) => f.id,
    );
    expect(found).toContain("process-symbol-repeated");
  });
});
