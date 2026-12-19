import { expect, it, vi } from "vitest";
import { loadMethodologyPack } from "../../methodology/loader.js";
import { proposeModelFromText } from "../proposals.js";
import { ProcessWriter } from "./process-writer.js";

type Canvas = { vertices: Array<Record<string, unknown>>; edges: unknown[] };

function writerOn(canvas: Canvas) {
  const pack = loadMethodologyPack();
  const writer = new ProcessWriter(
    {
      // Reads find nothing; writes succeed.
      request: vi.fn(async (o: { method?: string }) =>
        (o.method ?? "GET") === "GET" ? { data: [], total: 0 } : { data: { uuid: "created" } },
      ),
    } as never,
    pack,
  );
  const spy = writer as unknown as Record<string, (...args: never[]) => unknown>;
  vi.spyOn(spy, "getRepoConfig").mockResolvedValue({} as never);
  vi.spyOn(spy, "getCanvas").mockResolvedValue(canvas as never);
  vi.spyOn(spy, "resolveOrCreateSymbol").mockImplementation(
    (async (a: { title: string }) => `symbol-${a.title}`) as never,
  );
  const placeVertex = vi
    .spyOn(spy, "placeVertex")
    .mockImplementation((async (a: { title: string }) => ({ uuid: `vertex-${a.title}` })) as never);
  const proposal = proposeModelFromText(
    pack,
    "Process: Sale\nInput: Order\nActivity: Deliver goods\nOutput: Delivery",
    "process",
  );
  return { writer, placeVertex, proposal };
}

const placedProcesses = (placeVertex: ReturnType<typeof writerOn>["placeVertex"]) =>
  placeVertex.mock.calls.filter(([a]) => (a as { objectType?: string }).objectType === "process");

it("keeps the process symbol already in the top-left corner when it adds to a model", async () => {
  const { writer, placeVertex, proposal } = writerOn({
    vertices: [{ uuid: "corner", objectType: "process", symbol: "own", x: 20, y: 20 }],
    edges: [],
  });
  const result = await writer.applyProposal({
    repositoryId: "r",
    languageId: "sv",
    proposal,
    modelId: "m",
  });
  expect(placedProcesses(placeVertex)).toEqual([]);
  expect(result.data.placed).toContainEqual(
    expect.objectContaining({ kind: "process", symbolId: "own", vertexId: "corner", reused: true }),
  );
});

it("finds the process symbol by its symbol when the canvas does not give the type", async () => {
  const { writer, placeVertex, proposal } = writerOn({
    vertices: [{ uuid: "corner", symbol: { uuid: "symbol-Sale" }, x: 20, y: 20 }],
    edges: [],
  });
  await writer
    .applyProposal({ repositoryId: "r", languageId: "sv", proposal, modelId: "m" })
    .catch(() => undefined);
  expect(placedProcesses(placeVertex)).toEqual([]);
});

it("places the process symbol in the corner of a model that has none", async () => {
  const { writer, placeVertex, proposal } = writerOn({ vertices: [], edges: [] });
  await writer
    .applyProposal({ repositoryId: "r", languageId: "sv", proposal, modelId: "m" })
    .catch(() => undefined);
  const placed = placedProcesses(placeVertex);
  expect(placed).toHaveLength(1);
  expect(placed[0]?.[0]).toMatchObject({ x: 20, y: 20 });
});

it("never names the kept process symbol among the orphans of a failed apply", async () => {
  const { writer, placeVertex, proposal } = writerOn({
    vertices: [{ uuid: "corner", objectType: "process", symbol: "own", x: 20, y: 20 }],
    edges: [],
  });
  placeVertex.mockRejectedValue(new Error("write refused"));
  const error = await writer
    .applyProposal({ repositoryId: "r", languageId: "sv", proposal, modelId: "m" })
    .catch((e: unknown) => e as Error);
  expect(error.message).toContain("no vertices were recorded as placed");
});
