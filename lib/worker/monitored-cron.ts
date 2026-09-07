import cron from "node-cron";
import { CRON_REGISTRY, type CronJobName } from "./cron-registry";
import { cronObservationContext, type CronEvent } from "./cron-observation-context";
import { writeCronObservation } from "./cron-observations";

// Only accepted registrations are queued. The finite registry bounds memory;
// retrying the original timestamp cannot fabricate a run or reset stale age.
const pendingRegistrations = new Map<CronJobName, number>();
let registrationRetry: ReturnType<typeof setTimeout> | undefined;
let flushingRegistrations = false;
async function flushRegistrations(): Promise<void> {
  if (flushingRegistrations) return;
  flushingRegistrations = true;
  try {
    await Promise.all([...pendingRegistrations].map(async ([job, at]) => {
      try {
        await writeCronObservation(job, "registered", at);
        if (pendingRegistrations.get(job) === at) pendingRegistrations.delete(job);
      } catch { /* Keep the accepted registration until Redis recovers. */ }
    }));
  } finally {
    flushingRegistrations = false;
    if (pendingRegistrations.size && !registrationRetry) {
      registrationRetry = setTimeout(() => {
        registrationRetry = undefined;
        void flushRegistrations();
      }, 60_000);
      registrationRetry.unref?.();
    }
  }
}
function registerObservedCron(job: CronJobName): void {
  if (!pendingRegistrations.has(job)) pendingRegistrations.set(job, Date.now());
  void flushRegistrations();
}

export function runObservedCron<T>(job: CronJobName, callback: () => T): T {
  const report = (event: CronEvent) => {
    void writeCronObservation(job, event).catch(() => {});
  };
  report("attempt");
  const context = { primaryLockClaimed: false, report };
  return cronObservationContext.run(context, () => {
    try {
      const result = callback();
      // For fire-and-forget lock calls the primary lock reports its eventual
      // terminal state. Returning from the outer tick proves nothing about it.
      if (result && typeof (result as unknown as PromiseLike<unknown>).then === "function") {
        void Promise.resolve(result).then(
          () => { if (!context.primaryLockClaimed) report("returned"); },
          () => { if (!context.primaryLockClaimed) report("threw"); },
        );
      } else if (!context.primaryLockClaimed) report("returned");
      return result;
    } catch (error) {
      if (!context.primaryLockClaimed) report("threw");
      throw error;
    }
  });
}

export const monitoredCron = {
  schedule: ((expression, callback, options) => {
    const name = options?.name as CronJobName | undefined;
    if (!name || !(name in CRON_REGISTRY)) throw new Error("Scheduled cron must have a registered name");
    if (CRON_REGISTRY[name].schedule !== expression) throw new Error(`Cron schedule differs from registry: ${name}`);
    if (typeof callback !== "function") throw new Error("Observed cron callback must be a function");
    const invoke: typeof callback = (context) => runObservedCron(name, () => callback(context));
    const { name: _name, ...scheduleOptions } = options!;
    const task = Object.keys(scheduleOptions).length
      ? cron.schedule(expression, invoke, scheduleOptions)
      : cron.schedule(expression, invoke);
    // Write only after node-cron accepted the registration.
    registerObservedCron(name);
    return task;
  }) satisfies typeof cron.schedule,
};

export function markCronsDisabled(jobs: readonly CronJobName[]): void {
  for (const job of jobs) void writeCronObservation(job, "disabled").catch(() => {});
}
