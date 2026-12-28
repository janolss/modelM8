// The condition for a handover between two processes. No imports, so tests can use it alone.
/** Whether two names differ by one letter only. Short names are told apart. */
function oneLetterApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 12 || long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at++;
  return short.slice(long.length === short.length ? at + 1 : at) === long.slice(at + 1);
}

/** The object a stated name means: in any language, or else the only one a letter away. */
function statedObject<T extends { title: string; titles?: string[] }>(
  objects: T[],
  stated: string,
): T | undefined {
  const plain = (title: string) => title.trim().toLowerCase();
  const names = (o: T) => [o.title, ...(o.titles ?? [])].map(plain);
  const exact = objects.find((o) => names(o).includes(plain(stated)));
  if (exact) return exact;
  const near = objects.filter((o) => names(o).some((n) => oneLetterApart(n, plain(stated))));
  return near.length === 1 ? near[0] : undefined;
}

type Named = { title: string; titles?: string[]; symbolId?: string };
type HandoverScope = {
  processTitle: string;
  inputs: Named[];
  outputs: Named[];
  secondaryOutputs: Named[];
  passedOn: Named[];
};

/**
 * The one condition for a handover, shared with JAIne's check of the drafts
 * (ims-handover.cases.json): the sender makes the object, also one it uses further on, the
 * receiver takes it in from outside, and both are the same symbol.
 */
export function judgeHandover(sender: HandoverScope, receiver: HandoverScope, stated: string) {
  const given = statedObject(
    [...sender.outputs, ...sender.secondaryOutputs, ...sender.passedOn],
    stated,
  );
  const taken = statedObject(receiver.inputs, stated);
  const why = !given
    ? `is not an output of "${sender.processTitle}"`
    : !taken
      ? `is not an input of "${receiver.processTitle}"`
      : given.symbolId && taken.symbolId && given.symbolId !== taken.symbolId
        ? `is one symbol in "${sender.processTitle}" and another in "${receiver.processTitle}"`
        : undefined;
  return { given, taken, why };
}
