import type { CanvasDto, VertexView } from "../../api/types.js";
import { pickTitle } from "../../util/titles.js";
import { objectTypeOf, symbolIdOf, titleOf } from "./vertex-utils.js";

export interface ModelSymbol {
  /** What the connections call this placement; unique within the model. */
  name: string;
  objectType?: string;
  symbolId?: string;
  /** The box drawn around it, such as an environment or an organisation unit. */
  inside?: string;
  layer?: string;
  documents?: Array<{ id: string; title?: string }>;
}

export interface ModelConnection {
  from: string;
  to: string;
  relation?: string;
  label?: string;
}

type Box = { x: number; y: number; width: number; height: number };

function boxOf(v: VertexView): Box | undefined {
  const { x, y, width, height } = v;
  return x === undefined || y === undefined || !width || !height
    ? undefined
    : { x, y, width, height };
}

/** The smallest other vertex that is drawn all around this one. */
function containerOf(vertex: VertexView, vertices: VertexView[]): VertexView | undefined {
  const own = boxOf(vertex);
  if (!own) return undefined;
  let found: VertexView | undefined;
  let area = Number.POSITIVE_INFINITY;
  for (const other of vertices) {
    const box = boxOf(other);
    if (other === vertex || !box || !titleOf(other)) continue;
    const size = box.width * box.height;
    const around =
      size > own.width * own.height &&
      own.x >= box.x &&
      own.y >= box.y &&
      own.x + own.width <= box.x + box.width &&
      own.y + own.height <= box.y + box.height;
    if (around && size < area) {
      found = other;
      area = size;
    }
  }
  return found;
}

/**
 * Names every placement so that two with the same title can be told apart: by the box
 * they are in, and by a number when that is not enough.
 */
function namesOf(
  vertices: VertexView[],
  containers: Map<VertexView, VertexView>,
): Map<VertexView, string> {
  const plain = (v: VertexView) =>
    titleOf(v)?.trim() || `(untitled ${objectTypeOf(v) ?? "object"})`;
  const repeats = (names: string[]) => {
    const count = new Map<string, number>();
    for (const name of names) count.set(name, (count.get(name) ?? 0) + 1);
    return count;
  };
  const titles = repeats(vertices.map(plain));
  const placed = vertices.map((v) => {
    const box = containers.get(v);
    return (titles.get(plain(v)) ?? 0) > 1 && box ? `${plain(v)} (${plain(box)})` : plain(v);
  });
  const still = repeats(placed);
  const used = new Map<string, number>();
  // A number is not given if a title already reads that way.
  const taken = new Set(placed);
  return new Map(
    vertices.map((v, at) => {
      const name = placed[at] as string;
      if ((still.get(name) ?? 0) < 2) return [v, name];
      let number = (used.get(name) ?? 0) + 1;
      while (taken.has(`${name} #${number}`)) number += 1;
      used.set(name, number);
      return [v, `${name} #${number}`];
    }),
  );
}

/** What is drawn in a model of any type: its symbols and the connections between them. */
export function describeCanvas(
  canvas: CanvasDto,
  layerNames: Map<string, string>,
): { symbols: ModelSymbol[]; connections: ModelConnection[] } {
  // Top to bottom, then left to right, as a reader meets them.
  const vertices = [...(canvas.vertices ?? [])].sort(
    (a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0),
  );
  const containers = new Map<VertexView, VertexView>();
  for (const vertex of vertices) {
    const container = containerOf(vertex, vertices);
    if (container) containers.set(vertex, container);
  }
  const names = namesOf(vertices, containers);
  const byId = new Map(vertices.map((v) => [v.uuid, names.get(v) as string]));

  const symbols = vertices.map((v) => {
    const container = containers.get(v);
    return {
      name: names.get(v) as string,
      objectType: objectTypeOf(v),
      symbolId: symbolIdOf(v),
      inside: container ? names.get(container) : undefined,
      layer: v.layer ? layerNames.get(v.layer) : undefined,
    };
  });
  const connections = (canvas.edges ?? []).map((edge) => ({
    from: byId.get(edge.fromVertex) ?? "(unknown)",
    to: byId.get(edge.toVertex) ?? "(unknown)",
    relation: edge.edgeType,
    label: pickTitle(edge.labels) || undefined,
  }));
  return { symbols, connections };
}
