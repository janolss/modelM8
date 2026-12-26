import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadMethodologyPack } from "../methodology/loader.js";
import { ImsDrawer } from "./ims-draw.js";
import { type LayoutMetrics, layoutIms, overlaps } from "./ims-layout.js";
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
    if (r.path.endsWith("/models")) return { uuid: id() };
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
    if (r.path.endsWith("/symbols/{symbolId}")) return symbols.get(r.pathParams?.symbolId ?? "");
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
  return { drawer: new ImsDrawer(client, pack), canvas, symbols, writes };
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
});

describe("drawing", () => {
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
    more.objects.push({ ...end, id: "kept", title: "Arkiverat ärende", titles: undefined });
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
