import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FlowStep } from "../api/types.js";
import { judgeHandover } from "./handover-condition.js";
import { scopeFromFlow } from "./reader/scope-from-flow.js";

type Case = {
  name: string;
  object: string;
  sender: Array<[string, string]>;
  receiver: Array<[string, string]>;
  faults: string[];
};

/** The same file JAIne tests its drafts against. */
const cases = JSON.parse(
  readFileSync(new URL("./ims-handover.cases.json", import.meta.url), "utf8"),
) as Case[];

/** A built model of the flow: `a1`, `b2` are activities, everything else business objects. */
function scope(flow: Array<[string, string]>) {
  const typeOf = (name: string) => (/^[ab]\d$/.test(name) ? "ACTIVITY" : "BUSINESS_OBJECT");
  const ref = (name: string) => ({ title: name, objectType: typeOf(name) });
  const steps = [...new Set(flow.flat())].map((name, i) => ({
    ...ref(name),
    symbolId: name,
    x: i * 100,
    y: 0,
    inputs: flow.filter(([, to]) => to === name).map(([from]) => ref(from)),
    outputs: flow.filter(([from]) => from === name).map(([, to]) => ref(to)),
  }));
  return scopeFromFlow("m", { steps: steps as unknown as FlowStep[] });
}

describe("a handover in built models", () => {
  it.each(cases)("$name", (c) => {
    const judged = judgeHandover(scope(c.sender), scope(c.receiver), c.object);
    expect(judged.why === undefined).toBe(c.faults.length === 0);
    if (c.faults.length) {
      const sending = c.faults[0].startsWith("sender");
      expect(judged.why).toContain(sending ? "not an output" : "not an input");
    }
  });
});
