import { randomUUID } from "node:crypto";

/**
 * Identity of this modelM8 process, created once when the module loads and
 * never changed. A client can compare instanceId across calls to notice that
 * modelM8 was restarted, perhaps with other settings.
 */
export const PROCESS_INSTANCE: Readonly<{ instanceId: string; startedAt: string }> = Object.freeze({
  instanceId: randomUUID(),
  startedAt: new Date().toISOString(),
});
