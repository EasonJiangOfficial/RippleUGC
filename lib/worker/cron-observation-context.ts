import { AsyncLocalStorage } from "node:async_hooks";

export type CronEvent = "registered" | "enabled" | "disabled" | "attempt" | "started" | "returned" | "threw" | "lock-held" | "lock-error";
export interface CronObservationContext {
  primaryLockClaimed: boolean;
  report(event: CronEvent): void;
}
export const cronObservationContext = new AsyncLocalStorage<CronObservationContext>();

/** First (outer) lock owns the scheduled invocation; nested locks do not close it. */
export function observePrimaryCronLock(): (event: CronEvent) => void {
  const context = cronObservationContext.getStore();
  if (!context || context.primaryLockClaimed) return () => {};
  context.primaryLockClaimed = true;
  return (event) => {
    // Telemetry must never reject, delay or repeat a money-bearing callback.
    try { context.report(event); } catch { /* observation is best effort */ }
  };
}
