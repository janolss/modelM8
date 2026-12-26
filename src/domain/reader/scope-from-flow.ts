import type { FlowStep } from "../../api/types.js";
import {
  ACTIVITY_TYPES,
  BUSINESS_OBJECT_TYPES,
  DECISION_TYPES,
  isFlowBusinessObject,
  PROCESS_OBJECT_TYPES,
} from "../../util/model-type-sets.js";
import { normType } from "./vertex-utils.js";

/** A business object of the scope. `titles` holds its name in every language. */
export type ScopeObject = { title: string; titles?: string[]; symbolId?: string };

export type DetailProcessScopeCore = {
  modelId: string;
  processTitle: string;
  processSymbolId?: string;
  inputs: ScopeObject[];
  outputs: ScopeObject[];
  secondaryOutputs: ScopeObject[];
  /** Made by an activity and used further on inside the flow. */
  passedOn: ScopeObject[];
};

/** Derive process I/O scope from a flow (no narrative / no extra overview fetch). */
export function scopeFromFlow(
  modelId: string,
  flow: {
    steps: FlowStep[];
    modelTitle?: string;
  },
): DetailProcessScopeCore {
  const steps = flow.steps;
  const businessObjects = steps.filter((s) => isFlowBusinessObject(s));
  const continuesFlow = (o: { objectType?: string }) => {
    const t = normType(o.objectType);
    return (
      ACTIVITY_TYPES.has(t) ||
      DECISION_TYPES.has(t) ||
      BUSINESS_OBJECT_TYPES.has(t) ||
      PROCESS_OBJECT_TYPES.has(t)
    );
  };
  const processInputs = businessObjects.filter(
    (bo) => !(bo.inputs ?? []).some((i) => ACTIVITY_TYPES.has(normType(i.objectType))),
  );
  const terminalOutputs = businessObjects.filter((bo) => {
    const fromActivity = (bo.inputs ?? []).some((i) => ACTIVITY_TYPES.has(normType(i.objectType)));
    const noFurther = !(bo.outputs ?? []).some((o) => continuesFlow(o));
    return fromActivity && noFurther;
  });
  const sortedTerminals = terminalOutputs
    .slice()
    .sort((a, b) => (b.x ?? 0) - (a.x ?? 0) || (a.y ?? 0) - (b.y ?? 0));
  const primaryX = sortedTerminals[0]?.x ?? 0;
  const processOutputs = sortedTerminals.filter((bo) => Math.abs((bo.x ?? 0) - primaryX) < 40);
  const secondaryOutputs = sortedTerminals.filter((bo) => Math.abs((bo.x ?? 0) - primaryX) >= 40);
  // A model that holds processes and no activities is an overview: its boxes are the processes
  // inside it, and none of them stands for the model itself. Taking one as the model's own
  // symbol would turn the breakdown tree upside down.
  const overview =
    !steps.some((s) => ACTIVITY_TYPES.has(normType(s.objectType))) &&
    steps.some((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)));
  const processChevron = overview
    ? undefined
    : steps.find((s) => PROCESS_OBJECT_TYPES.has(normType(s.objectType)) && (s.x ?? 999) < 100);
  const processTitle = processChevron?.title ?? flow.modelTitle ?? "Okänd process";
  // Not where the flow ends, but it can still be handed to another process.
  const passedOn = businessObjects.filter(
    (bo) =>
      !terminalOutputs.includes(bo) &&
      (bo.inputs ?? []).some((i) => ACTIVITY_TYPES.has(normType(i.objectType))),
  );
  return {
    modelId,
    processTitle,
    processSymbolId: processChevron?.symbolId,
    inputs: processInputs
      .filter((i): i is FlowStep & { title: string } => Boolean(i.title))
      .map((i) => ({ title: i.title, titles: i.titles, symbolId: i.symbolId })),
    outputs: processOutputs
      .filter((o): o is FlowStep & { title: string } => Boolean(o.title))
      .map((o) => ({ title: o.title, titles: o.titles, symbolId: o.symbolId })),
    secondaryOutputs: secondaryOutputs
      .filter((o): o is FlowStep & { title: string } => Boolean(o.title))
      .map((o) => ({ title: o.title, titles: o.titles, symbolId: o.symbolId })),
    passedOn: passedOn
      .filter((o): o is FlowStep & { title: string } => Boolean(o.title))
      .map((o) => ({ title: o.title, titles: o.titles, symbolId: o.symbolId })),
  };
}
