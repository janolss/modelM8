import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per tool call: canvases already read, so the review, coverage and duplicate code paths that
 * look at one model several times fetch it once. The scope ends with the tool call, and any
 * request that may change data empties it.
 */
const scope = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function withRequestScope<T>(action: () => Promise<T>): Promise<T> {
  return scope.run(new Map(), action);
}

export function requestScopeCache(): Map<string, Promise<unknown>> | undefined {
  return scope.getStore();
}

/** At most `limit` sections run at once; the rest wait in arrival order. */
export class RequestLimiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(readonly limit: number) {}

  async run<T>(section: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await section();
    } finally {
      const next = this.waiting.shift();
      if (next) {
        next();
      } else {
        this.active--;
      }
    }
  }

  /** Sections running now (for tests and diagnostics). */
  get running(): number {
    return this.active;
  }
}
