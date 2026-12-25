/**
 * Layout of a flow map drawn from stated handovers: one business object for each thing handed
 * over, FLOW out of every process that creates it and into every process that receives it.
 * Processes outside the handovers stand beside the map, without FLOW.
 */

export type Handover = { from: string; to: string; object: string };

export type LayoutProcess = { id: string; input?: string; output?: string };

export type LayoutNode = {
  key: string;
  kind: "process" | "businessObject";
  /** The process id, or the title of the business object. */
  ref: string;
  column: number;
  row: number;
};

export type HandoverLayout = {
  nodes: LayoutNode[];
  edges: Array<{ from: string; to: string }>;
  /** Process ids that take part in no handover. */
  beside: string[];
};

const processKey = (id: string) => `p:${id}`;

/** Longest path from a start, leaving out the handovers that close a circle. */
function layers(ids: string[], handovers: Handover[]): Map<string, number> {
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const h of handovers) next.get(h.from)?.push(h.to);
  const state = new Map<string, "open" | "done">();
  const order: string[] = [];
  const forward = new Map<string, string[]>(ids.map((id) => [id, []]));
  const visit = (id: string) => {
    state.set(id, "open");
    for (const to of next.get(id) ?? []) {
      if (state.get(to) === "open") continue;
      forward.get(id)?.push(to);
      if (!state.has(to)) visit(to);
    }
    state.set(id, "done");
    order.unshift(id);
  };
  const receivers = new Set(handovers.map((h) => h.to));
  for (const id of ids) if (!receivers.has(id) && !state.has(id)) visit(id);
  for (const id of ids) if (!state.has(id)) visit(id);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const id of order) {
    for (const to of forward.get(id) ?? []) {
      layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1));
    }
  }
  return layer;
}

export function layoutHandovers(processes: LayoutProcess[], handovers: Handover[]): HandoverLayout {
  const linked = new Set(handovers.flatMap((h) => [h.from, h.to]));
  const connected = processes.filter((p) => linked.has(p.id));
  const layer = layers(
    connected.map((p) => p.id),
    handovers,
  );

  const objects = new Map<string, { from: Set<string>; to: Set<string> }>();
  const object = (title: string) => {
    let found = objects.get(title);
    if (!found) {
      found = { from: new Set(), to: new Set() };
      objects.set(title, found);
    }
    return found;
  };
  // What starts a chain and what comes out of its end are drawn too.
  for (const p of connected) {
    if (p.input && !handovers.some((h) => h.to === p.id)) object(p.input).to.add(p.id);
  }
  for (const h of handovers) {
    object(h.object).from.add(h.from);
    object(h.object).to.add(h.to);
  }
  for (const p of connected) {
    if (p.output && !handovers.some((h) => h.from === p.id)) object(p.output).from.add(p.id);
  }

  const nodes: LayoutNode[] = [];
  const used = new Map<number, number>();
  const place = (key: string, kind: LayoutNode["kind"], ref: string, column: number) => {
    const row = used.get(column) ?? 0;
    used.set(column, row + 1);
    nodes.push({ key, kind, ref, column, row });
  };
  // Processes in odd columns, business objects in the even columns between them.
  for (const p of connected) {
    place(processKey(p.id), "process", p.id, (layer.get(p.id) ?? 0) * 2 + 1);
  }
  const edges: HandoverLayout["edges"] = [];
  for (const [title, ends] of objects) {
    const column = ends.from.size
      ? Math.max(...[...ends.from].map((id) => layer.get(id) ?? 0)) * 2 + 2
      : Math.min(...[...ends.to].map((id) => layer.get(id) ?? 0)) * 2;
    const key = `b:${title}`;
    place(key, "businessObject", title, column);
    for (const id of ends.from) edges.push({ from: processKey(id), to: key });
    for (const id of ends.to) edges.push({ from: key, to: processKey(id) });
  }

  const beside = processes.filter((p) => !linked.has(p.id)).map((p) => p.id);
  const under = Math.max(0, ...used.values());
  const perRow = Math.max(3, ...used.keys()) >> 1;
  beside.forEach((id, at) => {
    nodes.push({
      key: processKey(id),
      kind: "process",
      ref: id,
      column: (at % perRow) * 2 + 1,
      row: under + Math.floor(at / perRow),
    });
  });
  return { nodes, edges, beside };
}
