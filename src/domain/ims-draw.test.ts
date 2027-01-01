import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { lightNormType } from "../util/model-type-sets.js";
import { asHtml, ImsDrawer } from "./ims-draw.js";
import {
  type Box,
  hit,
  type LayoutMetrics,
  layoutIms,
  overlaps,
  placeCondition,
} from "./ims-layout.js";
import { type ImsProposal, readImsProposal } from "./ims-proposal.js";
import { checkImsModel, type ImsCanvas, symbolType } from "./ims-readback.js";

const pack = loadMethodologyPack();
const sample = () => {
  const p = readImsProposal(
    JSON.parse(readFileSync(new URL("../../docs/dev/ims-v1.cases.json", import.meta.url), "utf8"))
      .valid,
  );
  // A longer English wording than the Swedish one has to find room too.
  p.objects[3].titles = { en_GB: "The case management portal for all departments" };
  p.objects[6].titles = { en_GB: "Registration deadline after receiving it" };
  return p;
};

// The type names as a real repository configuration lists them.
const config = {
  objecttypes: [
    {
      objecttype: [
        "process",
        "activity",
        "businessobject",
        "role",
        "application",
        "core_document",
        "requirement",
        "gateway",
      ],
    },
  ],
};

/** Just enough of 2c8 to write a model and read it back. */
function fake() {
  const symbols = new Map<string, { uuid: string; objectType: string; titles: Titles }>();
  type Titles = Record<string, { title: string }>;
  const canvas: Required<ImsCanvas> = { vertices: [], edges: [] };
  const writes: string[] = [];
  const described = new Map<string, Array<{ content?: Record<string, unknown> }>>();
  let modelTitles: Titles = {};
  let next = 0;
  const id = () => `${String(++next).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const request = async (r: {
    method?: string;
    path: string;
    pathParams?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  }) => {
    const method = r.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${r.path.split("/").at(-1)}`);
    if (r.path.endsWith("/languages"))
      return {
        data: [
          { uuid: "sv", name: "Svenska", defaultLanguage: true },
          { uuid: "en", name: "English" },
        ],
      };
    if (r.path.endsWith("/models")) {
      modelTitles = r.body?.titles as Titles;
      return { uuid: id() };
    }
    if (r.path.endsWith("/models/{modelId}")) {
      if (method === "PATCH") Object.assign(modelTitles, r.body?.titles);
      return { titles: modelTitles };
    }
    if (r.path.endsWith("/canvas")) return structuredClone(canvas);
    if (r.path.endsWith("/vertices")) {
      const body = r.body as Record<string, unknown>;
      const symbol = symbols.get(body.symbol as string);
      const vertex = { ...body, uuid: id(), objectType: symbol?.objectType };
      canvas.vertices.push(vertex as never);
      return vertex;
    }
    if (r.path.endsWith("/edges")) {
      canvas.edges.push({ ...(r.body as object), uuid: id() });
      return {};
    }
    if (r.path.endsWith("/description-types"))
      return { data: [{ uuid: "text", titles: { sv: { title: "Beskrivning" } } }] };
    const symbolId = r.pathParams?.symbolId ?? "";
    if (r.path.endsWith("/descriptions")) return { data: described.get(symbolId) ?? [] };
    if (r.path.endsWith("/descriptions/{descriptionTypeId}")) {
      described.set(symbolId, [
        { ...(r.body as object), descriptionType: r.pathParams?.descriptionTypeId },
      ]);
      return {};
    }
    if (r.path.endsWith("/symbols/{symbolId}")) {
      const symbol = symbols.get(r.pathParams?.symbolId ?? "");
      if (symbol && r.query?.projection === "SIMPLE")
        return { uuid: symbol.uuid, objectType: symbol.objectType };
      return symbol;
    }
    if (r.path.endsWith("/symbols") && method === "POST") {
      const body = r.body as { objectType: string; titles: Titles };
      const symbol = { uuid: id(), ...body, objectType: body.objectType.toUpperCase() };
      symbols.set(symbol.uuid, symbol);
      return symbol;
    }
    if (r.path.endsWith("/symbols")) return { data: [], total: 0 };
    return config;
  };
  const client = { request } as unknown as ConstructorParameters<typeof ImsDrawer>[0];
  return { drawer: new ImsDrawer(client, pack), canvas, symbols, writes, described };
}

const metrics: LayoutMetrics = {
  size: (type) =>
    type === "activity" || type === "process"
      ? { width: 75, height: 50 }
      : { width: 30, height: 30 },
  inside: (type) => type === "activity" || type === "process",
  label: (title) => ({ width: 60, height: Math.ceil(title.length / 11) * 14 }),
  gaps: { top: 30, bottom: 30, left: 40, right: 40 },
};

describe("layout", () => {
  it("leaves room for every symbol and label, above and below each activity", () => {
    const p = sample();
    const layout = layoutIms(p, ["sv_SE", "en_GB"], metrics);
    expect(overlaps(layout, metrics.inside)).toEqual([]);
    const box = (key: string) => layout.placements.find((v) => v.key === key)?.box;
    for (const v of layout.placements.filter((v) => v.activity)) {
      const activity = box(v.activity as string);
      if (!activity) throw new Error("no activity");
      if (v.relation === "CONTROLS") expect(v.box.y + v.box.height).toBeLessThan(activity.y);
      else expect(v.box.y).toBeGreaterThan(activity.y + activity.height);
    }
    for (const v of layout.placements) expect(v.box.y).toBeGreaterThanOrEqual(8);
    expect(layout.edges).toHaveLength(p.relations.length);
  });
  it("puts two branches in two lanes and survives a loop back", () => {
    const p = sample();
    const back = { ...p, relations: [...p.relations] } as ImsProposal;
    back.relations.push({ id: "back", from: "a1", to: "b1", type: "FLOW", evidence: ["s1"] });
    expect(overlaps(layoutIms(back, ["sv_SE"], metrics), metrics.inside)).toEqual([]);
  });
  it("keeps a result beside what gives it and an outside input out of the way", () => {
    const p = sample();
    const make = (id: string, type: string) => ({ ...p.objects[0], id, title: id, type });
    const flow = (from: string, to: string) => ({ ...p.relations[0], from, to, type: "FLOW" });
    const graph = {
      ...p,
      activities: ["a1", "a2", "a3"].map((id) => ({ ...p.activities[0], id, title: id })),
      // The outside input and the second result come first, as they may in a draft.
      objects: ["in", "late", "r3", "r2", "r1"].map((id) => make(id, "businessObject")),
      relations: [
        flow("in", "a1"),
        flow("a1", "r1"),
        flow("r1", "a2"),
        flow("r1", "a3"),
        flow("late", "a3"),
        flow("a2", "r2"),
        flow("a3", "r3"),
      ],
      gateways: [],
    } as unknown as typeof p;
    const layout = layoutIms(graph, ["sv_SE"], metrics);
    const row = (key: string) => {
      const box = layout.placements.find((v) => v.key === key)?.box;
      return box ? box.y + box.height / 2 : Number.NaN;
    };
    for (const [activity, result] of [
      ["a1", "r1"],
      ["a2", "r2"],
      ["a3", "r3"],
    ])
      expect(row(result)).toBeCloseTo(row(activity), 0);
    expect(row("late")).toBeCloseTo(row("a3"), 0);
  });
  /** A plain line of activities, each with one role. */
  const line = (roles: Record<string, string[]> = {}) => {
    const p = sample();
    const ids = ["a1", "a2", "a3"];
    const relation = (from: string, to: string, type = "FLOW") => ({
      ...p.relations[0],
      id: `${from}-${to}`,
      condition: undefined,
      from,
      to,
      type,
    });
    const names = [...new Set(Object.values(roles).flat())];
    return {
      ...p,
      gateways: [],
      activities: ids.map((id) => ({ id, title: id, evidence: ["s1"] })),
      objects: [
        ...["b0", "b1", "b2", "b3"].map((id) => ({
          id,
          title: id,
          type: "businessObject",
          evidence: ["s1"],
        })),
        ...names.map((id) => ({ id, title: id, type: "role", evidence: ["s1"] })),
      ],
      relations: [
        ...ids.flatMap((id, i) => [relation(`b${i}`, id), relation(id, `b${i + 1}`)]),
        ...Object.entries(roles).flatMap(([a, all]) =>
          all.map((r) => relation(r, a, "RACI_RESPONSIBLE")),
        ),
      ],
    } as unknown as ImsProposal;
  };
  const distances = (p: ImsProposal) => {
    const layout = layoutIms(p, ["sv_SE"], metrics);
    expect(overlaps(layout, metrics.inside)).toEqual([]);
    const at = (key: string) => layout.placements.find((v) => v.key === key)?.box as Box;
    const flow = ["b0", "a1", "b1", "a2", "b2", "a3", "b3"].map(at);
    expect(new Set(flow.map((b) => b.y + b.height / 2)).size).toBe(1);
    return { layout, gaps: flow.slice(1).map((b, i) => b.x - flow[i].x - flow[i].width) };
  };
  it("stands at the configured distances on one straight line", () => {
    const { layout, gaps } = distances(line({ a1: ["R"], a2: ["R"], a3: ["R"] }));
    expect(gaps).toEqual([40, 40, 40, 40, 40, 40]);
    for (const v of layout.placements.filter((v) => v.activity)) {
      const box = layout.placements.find((o) => o.key === v.activity)?.box as Box;
      expect(v.box.y - box.y - box.height).toBe(30);
      expect(v.box.x + v.box.width / 2).toBeCloseTo(box.x + box.width / 2, -0.5);
    }
  });
  it("widens only the distance where something would collide", () => {
    const { gaps } = distances(line({ a1: ["R", "S", "T", "U"], a2: ["R"], a3: ["R"] }));
    expect(gaps.filter((g) => g !== 40)).toHaveLength(1);
    expect(Math.max(...gaps)).toBeLessThan(160);
  });
  it("puts the condition of a line where it covers nothing", () => {
    const line = [
      { x: 0, y: 100 },
      { x: 400, y: 100 },
    ];
    const size = { width: 100, height: 30 };
    const first = placeCondition(line, size, []);
    expect(first).toEqual({ x: 150, y: 68 });
    const next = placeCondition(line, size, [{ ...first, ...size }]);
    expect(hit({ ...next, ...size }, { ...first, ...size })).toBe(false);
  });
});

const extended = () =>
  readImsProposal(
    JSON.parse(readFileSync(new URL("../../docs/dev/ims-v1.cases.json", import.meta.url), "utf8"))
      .validExtended,
  );

describe("conditions on what hangs on an activity", () => {
  it("are drawn clear of the symbols and read back", async () => {
    const two = fake();
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: extended() });
    expect(first.data.findings).toEqual([]);
    const labels = two.canvas.edges
      .filter((e) => lightNormType(e.edgeType) !== "flow")
      .map((e) => Object.values(e.labels ?? {})[0] as unknown as Box & { title: string })
      .filter((l) => l.title);
    expect(labels.map((l) => l.title).sort()).toEqual(["Vid frånvaro", "Värmekänslig utrustning"]);
    for (const [i, label] of labels.entries()) {
      expect(two.canvas.vertices.filter((v) => hit(v, label))).toEqual([]);
      expect(labels.slice(i + 1).filter((other) => hit(other, label))).toEqual([]);
    }
  });
  it("are missed when the arrow has lost them", async () => {
    const two = fake();
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: extended() });
    for (const e of two.canvas.edges) e.labels = {};
    const seen = checkImsModel({
      proposal: extended(),
      symbols: first.data.symbols,
      canvas: two.canvas,
      inside: metrics.inside,
    });
    expect(seen.findings.map((f) => [f.code, f.detail])).toEqual([
      ["missing-condition", "Vid frånvaro"],
      ["missing-condition", "Värmekänslig utrustning"],
    ]);
  });
});

describe("drawing", () => {
  it("writes how an activity is done as a list and escapes what the source says", () => {
    expect(asHtml("Så går det till:\n- väg < 2 kg\n- packa\n\nGörs när: alltid")).toBe(
      "<p>Så går det till:</p><ul><li>väg &lt; 2 kg</li><li>packa</li></ul><p>Görs när: alltid</p>",
    );
  });
  it("describes an activity once and never writes over what somebody has written", async () => {
    const two = fake();
    const p = sample();
    p.activities[0].description = "- registrera";
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    expect(first.data.descriptions).toBe(1);
    const again = await two.drawer.draw({
      repositoryId: "repo",
      proposal: p,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
    });
    expect(again.data.descriptions).toBe(0);
  });
  it("writes a description in every language and only fills in what is missing", async () => {
    const two = fake();
    const p = sample();
    p.activities[0].description = "- registrera";
    const activity = p.activities[0].id;
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    // The model was drawn in one language: the same call with the other completes it.
    const args = {
      repositoryId: "repo",
      proposal: p,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
      descriptions: { [activity]: { en_GB: "- register" } },
    };
    expect((await two.drawer.draw(args)).data.descriptions).toBe(1);
    const content = two.described.get(first.data.symbols[activity])?.[0].content;
    expect(Object.values(content ?? {})).toEqual([
      { value: "<ul><li>registrera</li></ul>" },
      { value: "<ul><li>register</li></ul>" },
    ]);
    expect((await two.drawer.draw(args)).data.descriptions).toBe(0);
  });
  it("checks condition labels in the correct language slot", async () => {
    const two = fake();
    const p = sample();
    const r = p.relations.find((r) => r.type === "CONTROLS");
    if (!r) throw new Error("no control");
    r.condition = "Om godkänd";
    r.conditions = { en_GB: "If approved" };
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    const edge = two.canvas.edges.find((e) => e.labels?.en?.title === "If approved");
    expect(edge?.labels?.sv?.title).toBe("Om godkänd");
    if (!edge?.labels?.en) throw new Error("missing label");
    edge.labels.en.title = "Om godkänd";
    const seen = await two.drawer.check({
      repositoryId: "repo",
      proposal: p,
      symbols: data.symbols,
      modelId: data.modelId,
    });
    expect(seen.data.findings.map((f) => f.code)).toContain("missing-condition");
  });
  it("updates a previous translation but preserves a manual edit", async () => {
    const two = fake();
    const p = sample();
    const a = p.activities[0];
    a.description = "Spara";
    a.descriptions = { en_GB: "Save" };
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    const args = {
      repositoryId: "repo",
      proposal: p,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
      previousDescriptions: { [a.id]: { sv_SE: "Spara", en_GB: "Save" } },
    };
    a.description = "Spara filen";
    a.descriptions.en_GB = "Save the file";
    expect((await two.drawer.draw(args)).data.descriptions).toBe(1);
    expect((await two.drawer.draw(args)).data.descriptions).toBe(0);
    const content = two.described.get(first.data.symbols[a.id])?.[0].content;
    if (!content) throw new Error("no descriptions");
    content.en = { value: "Manual" };
    await expect(two.drawer.draw(args)).rejects.toThrow("Description conflict");
    expect(content.en).toEqual({ value: "Manual" });
  });
  it("reads actual translated titles and reports a changed title without rewriting it", async () => {
    const two = fake();
    const proposal = sample();
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal });
    expect(data.findings).toEqual([]);
    const args = { repositoryId: "repo", proposal, modelId: data.modelId, symbols: data.symbols };
    const symbol = two.symbols.get(data.symbols.k1);
    if (!symbol) throw new Error("no requirement");
    const before = two.writes.length;
    expect((await two.drawer.check(args)).data.ok).toBe(true);
    symbol.titles.en.title = "Manual edit";
    const seen = await two.drawer.check(args);
    expect(seen.data.ok).toBe(false);
    expect(seen.data.findings).toEqual([{ code: "unexpected-title", node: "k1", detail: "en_GB" }]);
    expect(two.writes).toHaveLength(before);
    expect(symbol.titles.en.title).toBe("Manual edit");
  });
  it("resumes a drawing without a receipt and refuses an ambiguous binding before any write", async () => {
    const two = fake();
    const proposal = sample();
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal });
    const args = { repositoryId: "repo", proposal, modelId: data.modelId };
    const before = two.writes.length;
    const resumed = await two.drawer.draw(args);
    expect(resumed.data.symbols).toEqual(data.symbols);
    expect(two.writes).toHaveLength(before);
    const extra = structuredClone(two.canvas.vertices[0]);
    const src = two.symbols.get(extra.symbol as string);
    if (!src) throw new Error("no symbol");
    two.symbols.set("duplicate", { ...src, uuid: "duplicate" });
    two.canvas.vertices.push({ ...extra, uuid: "other", symbol: "duplicate" });
    await expect(two.drawer.draw(args)).rejects.toThrow("Cannot uniquely bind");
    expect(two.writes).toHaveLength(before);
  });
  it("adds only a missing input when a previous drawing has no receipt", async () => {
    const two = fake();
    const proposal = sample();
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal });
    const v = two.canvas.vertices.find((v) => v.symbol === data.symbols.b1);
    if (!v) throw new Error("no input");
    two.canvas.vertices = two.canvas.vertices.filter((n) => n !== v);
    two.canvas.edges = two.canvas.edges.filter(
      (e) => e.fromVertex !== v.uuid && e.toVertex !== v.uuid,
    );
    const args = { repositoryId: "repo", proposal, modelId: data.modelId };
    const old = structuredClone(two.canvas.vertices);
    const recovered = await two.drawer.draw(args);
    expect(recovered.data.created.vertices).toBe(1);
    expect(recovered.data.created.edges).toBe(1);
    expect(two.canvas.vertices.slice(0, old.length)).toEqual(old);
    expect(recovered.data.findings).toEqual([]);
    const before = two.writes.length;
    expect((await two.drawer.draw(args)).data.ok).toBe(true);
    expect(two.writes).toHaveLength(before);
  });
  it("reports steps that stand too far apart or off the line", async () => {
    const two = fake();
    const p = sample();
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    const flow = p.relations.filter((r) => r.type === "FLOW");
    const end = flow.find((r) => !flow.some((o) => o.from === r.to))?.to ?? "";
    const last = two.canvas.vertices.find((v) => v.symbol === data.symbols[end]);
    if (!last) throw new Error("no end of the flow");
    last.x = (last.x ?? 0) + 200;
    const seen = await two.drawer.check({
      repositoryId: "repo",
      proposal: p,
      modelId: data.modelId as string,
      symbols: data.symbols,
    });
    expect(seen.data.findings.map((f) => f.code)).toContain("too-far-apart");
  });

  it("draws every relation once, reads it back and repeats without changes", async () => {
    const two = fake();
    const p = sample();
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    expect(first.data.findings).toEqual([]);
    const requirement = two.symbols.get(first.data.symbols.k1);
    expect(requirement?.objectType).toBe("REQUIREMENT");
    expect(requirement?.titles.en?.title).toBe("Registration deadline after receiving it");
    expect(two.symbols.get(first.data.symbols.d1)?.objectType).toBe("CORE_DOCUMENT");
    const before = two.writes.length;
    const again = await two.drawer.draw({
      repositoryId: "repo",
      proposal: p,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
    });
    expect(again.data.findings).toEqual([]);
    expect(again.data.created).toEqual({ symbols: 0, vertices: 0, edges: 0 });
    expect(two.writes).toHaveLength(before);
  });

  it("puts an addition in a free place and moves nothing that stands", async () => {
    const two = fake();
    const p = sample();
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    const before = structuredClone(two.canvas.vertices);
    const more = structuredClone(p);
    const app = more.objects.find((o) => o.type === "application");
    const used = more.relations.find((r) => r.type === "IS_USED_BY" && r.from === app?.id);
    if (!app || !used) throw new Error("sample has no application");
    more.objects.push({ ...app, id: "added", title: "Arkiv", titles: { en_GB: "Archive" } });
    more.relations.push({ ...used, id: "added-use", from: "added" });
    const next = await two.drawer.draw({
      repositoryId: "repo",
      proposal: more,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
    });
    expect(next.data.findings).toEqual([]);
    expect(next.data.created).toEqual({ symbols: 1, vertices: 1, edges: 1 });
    expect(two.canvas.vertices.slice(0, before.length)).toEqual(before);
  });

  it("puts a new step on the line of the step before it, wherever that stands", async () => {
    const two = fake();
    const p = sample();
    const first = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    // A model laid out by someone else: everything stands lower than computed.
    for (const v of two.canvas.vertices) v.y = (v.y ?? 0) + 300;
    for (const v of two.canvas.vertices)
      for (const label of Object.values(v.labels ?? {})) if (label) label.y = (label.y ?? 0) + 300;
    const more = structuredClone(p);
    const flow = more.relations.filter((r) => r.type === "FLOW");
    // The object the flow ends in: nothing continues from it yet.
    const end = more.objects.find(
      (o) => flow.some((r) => r.to === o.id) && !flow.some((r) => r.from === o.id),
    );
    if (!end) throw new Error("sample has no final object");
    const step = more.activities[more.activities.length - 1];
    more.activities.push({ ...step, id: "later", title: "Arkivera ärendet", titles: undefined });
    more.objects.push({ ...end, id: "kept", title: "Arkivpost", titles: undefined });
    more.relations.push(
      { ...flow[0], id: "to-later", from: end.id, to: "later" },
      { ...flow[0], id: "from-later", from: "later", to: "kept" },
    );
    const next = await two.drawer.draw({
      repositoryId: "repo",
      proposal: more,
      modelId: first.data.modelId,
      symbols: first.data.symbols,
    });
    const at = (node: string) =>
      two.canvas.vertices.find((v) => v.symbol === next.data.symbols[node]);
    const middle = (v: ReturnType<typeof at>) => (v?.y ?? 0) + (v?.height ?? 0) / 2;
    expect(middle(at("later"))).toBe(middle(at(end.id)));
    expect(at("later")?.x ?? 0).toBeGreaterThan(at(end.id)?.x ?? 0);
  });

  it("writes nothing for a proposal with errors, a missing type or a wrong given symbol", async () => {
    const two = fake();
    const broken = sample();
    broken.relations = broken.relations.filter((r) => r.from !== "a1");
    await expect(two.drawer.draw({ repositoryId: "repo", proposal: broken })).rejects.toThrow(
      "Nothing was written",
    );
    const types = config.objecttypes[0].objecttype;
    const dropped = types.splice(6, 1);
    await expect(
      new ImsDrawer({ request: async () => config } as never, pack).draw({
        repositoryId: "repo",
        proposal: sample(),
      }),
    ).rejects.toThrow("missing-symbol-type");
    types.splice(6, 0, ...dropped);
    two.symbols.set("x", { uuid: "x", objectType: "CORE_DOCUMENT", titles: {} });
    await expect(
      two.drawer.draw({ repositoryId: "repo", proposal: sample(), symbols: { k1: "x" } }),
    ).rejects.toThrow("wrong type");
    expect(two.writes).toEqual([]);
  });

  it("finds each injected fault and nothing else", async () => {
    const two = fake();
    const p = sample();
    const { data } = await two.drawer.draw({ repositoryId: "repo", proposal: p });
    const check = (edit: (canvas: Required<ImsCanvas>) => void) => {
      const canvas = structuredClone(two.canvas);
      edit(canvas);
      return checkImsModel({
        proposal: p,
        symbols: data.symbols,
        canvas,
        inside: (type) => metrics.inside(symbolType(type)),
      }).findings.map((f) => f.code);
    };
    expect(
      check((c) => {
        for (const uuid of ["foreign", "role", "input", "output"])
          c.vertices.push({ uuid, symbol: uuid });
        for (const [fromVertex, toVertex] of [
          ["role", "foreign"],
          ["input", "foreign"],
          ["foreign", "output"],
        ])
          c.edges.push({ fromVertex, toVertex, edgeType: "FLOW" });
      }),
    ).toEqual([...Array(4).fill("unexpected-placement"), ...Array(3).fill("unexpected-relation")]);
    const requirement = (c: Required<ImsCanvas>) => {
      const vertex = c.vertices.find((v) => v.symbol === data.symbols.k1);
      const edge = c.edges.find((e) => e.fromVertex === vertex?.uuid);
      if (!vertex || !edge) throw new Error("no requirement");
      return { vertex, edge };
    };
    expect(
      check((c) => {
        const { edge } = requirement(c);
        [edge.fromVertex, edge.toVertex] = [edge.toVertex, edge.fromVertex];
      }),
    ).toContain("reversed");
    expect(
      check((c) => {
        requirement(c).vertex.objectType = "CORE_DOCUMENT";
      }),
    ).toEqual(["wrong-type"]);
    expect(
      check((c) => {
        c.edges.splice(c.edges.indexOf(requirement(c).edge), 1);
      }),
    ).toEqual(["missing-relation", "duplicate-placement"]);
    expect(
      check((c) => {
        requirement(c).vertex.y = 900;
      }),
    ).toEqual(["wrong-side"]);
    expect(
      check((c) => {
        requirement(c).edge.hideArrow = true;
      }),
    ).toEqual(["hidden-arrow"]);
  });
});
