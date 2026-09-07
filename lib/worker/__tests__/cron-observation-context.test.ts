import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ set: vi.fn(), write: vi.fn() }));
vi.mock("ioredis", () => ({ default: class {
  on() { return this; } async connect() {} async eval() { return 1; }
  set = mocks.set;
} }));
vi.mock("../cron-observations", () => ({ writeCronObservation: mocks.write }));
import { withCronLock } from "@/lib/cron-lock";
import { runObservedCron } from "../monitored-cron";
import { cronObservationContext } from "../cron-observation-context";
const job = "escrow-disburse";
const events = () => mocks.write.mock.calls.map(call => call[1]);
beforeEach(() => { vi.clearAllMocks(); mocks.set.mockResolvedValue("OK"); mocks.write.mockResolvedValue(undefined); });

it("observes an executed no-op once without claiming any business work", async () => {
  const body = vi.fn(async () => undefined);
  expect(await runObservedCron(job, () => withCronLock("test", 5_000, body))).toEqual({ ran: true, result: undefined });
  expect(body).toHaveBeenCalledTimes(1);
  expect(events()).toEqual(["attempt", "started", "returned"]);
});
it("keeps lock contention and Redis failure separate and never executes either body", async () => {
  const body = vi.fn();
  mocks.set.mockResolvedValueOnce(null);
  expect(await runObservedCron(job, () => withCronLock("held", 5_000, body))).toEqual({ ran: false });
  expect(events()).toEqual(["attempt", "lock-held"]);
  mocks.write.mockClear(); mocks.set.mockRejectedValueOnce(new Error("offline"));
  expect(await runObservedCron(job, () => withCronLock("error", 5_000, body))).toEqual({ ran: false });
  expect(events()).toEqual(["attempt", "lock-error"]);
  expect(body).not.toHaveBeenCalled();
});
it("does not mark a fire-and-forget tick complete while its body is pending", async () => {
  let finish!: () => void;
  const body = new Promise<void>(resolve => { finish = resolve; });
  let pending!: Promise<unknown>;
  runObservedCron(job, () => { pending = withCronLock("slow", 5_000, () => body); });
  await Promise.resolve();
  expect(events()).toEqual(["attempt", "started"]);
  finish(); await pending;
  expect(events()).toEqual(["attempt", "started", "returned"]);
});
it("preserves the original thrown error and only the outer lock completion", async () => {
  const error = new Error("business failure");
  await expect(runObservedCron(job, () => withCronLock("outer", 5_000, async () => {
    await withCronLock("inner", 5_000, async () => {}); throw error;
  }))).rejects.toBe(error);
  expect(events()).toEqual(["attempt", "started", "threw"]);
});
it("a broken telemetry sink cannot repeat or prevent the callback", async () => {
  const body = vi.fn(async () => "paid once");
  const result = await cronObservationContext.run({ primaryLockClaimed: false, report() { throw new Error("sink broken"); } }, () => withCronLock("safe", 5_000, body));
  expect(result).toEqual({ ran: true, result: "paid once" });
  expect(body).toHaveBeenCalledTimes(1);
});
