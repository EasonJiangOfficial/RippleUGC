import { expect, it } from "vitest";
import { evaluateCronObservation, type CronObservationSnapshot } from "../cron-observations";
import { CRON_REGISTRY } from "../cron-registry";
const name = "escrow-disburse";
const now = 1_800_000_000_000;
const gap = CRON_REGISTRY[name].maxGapMs;
const snapshot = (value: CronObservationSnapshot["jobs"][typeof name]): CronObservationSnapshot => ({ firstObserved: now - 2 * gap, jobs: { [name]: value } });
it("distinguishes unregistered jobs, never-executed jobs and initial cadence grace", () => {
  expect(evaluateCronObservation(name, snapshot({}), now)).toBe("missing-registration");
  expect(evaluateCronObservation(name, snapshot({ registered: now - 2 * gap }), now)).toBe("missing-execution");
  expect(evaluateCronObservation(name, snapshot({ registered: now }), now)).toBe("pending");
});
it("a fresh lock skip never refreshes stale completion", () => {
  expect(evaluateCronObservation(name, snapshot({ registered: now - 3 * gap, attempt: now, returned: now - 2 * gap, "lock-held": now }), now)).toBe("stale-completion");
});
it("returned callback is execution evidence, and a later failure remains visible", () => {
  expect(evaluateCronObservation(name, snapshot({ registered: now - gap, attempt: now, returned: now }), now)).toBe("returned");
  expect(evaluateCronObservation(name, snapshot({ registered: now - gap, attempt: now, returned: now - 1, threw: now }), now)).toBe("threw");
  expect(evaluateCronObservation(name, snapshot({ registered: now - gap, attempt: now, returned: now - 1, "lock-error": now }), now)).toBe("lock-error");
});
it("an explicit disabled writer is distinct from outage, and re-enable starts fresh grace", () => {
  expect(evaluateCronObservation(name, snapshot({ disabled: now }), now)).toBe("disabled");
  expect(evaluateCronObservation(name, snapshot({ registered: now - 3 * gap, disabled: now - gap, enabled: now, threw: now - 2 * gap }), now)).toBe("pending");
});
it("does not hide a failure that shares a millisecond with another replica's completion", () => {
  expect(evaluateCronObservation(name, snapshot({ registered: now - gap, attempt: now, returned: now, threw: now }), now)).toBe("threw");
});

 it("does not call a valid four-hour refresh stale, but still flags a missing completion after bounded grace", () => {
  const job = "auto-refresh-views";
  const started = now - 4 * 60 * 60 * 1000;
  const value = { firstObserved: started, jobs: { [job]: { registered: started, attempt: started, started } } };
  expect(evaluateCronObservation(job, value, now)).toBe("running");
  expect(evaluateCronObservation(job, value, started + CRON_REGISTRY[job].maxGapMs + 1)).toBe("stale-completion");
 });
