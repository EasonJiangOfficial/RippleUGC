import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ write: vi.fn(), schedule: vi.fn(() => ({ stop: vi.fn() })) }));
vi.mock("../cron-observations", () => ({ writeCronObservation: mocks.write }));
vi.mock("node-cron", () => ({ default: { schedule: mocks.schedule } }));
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.resetModules(); vi.clearAllMocks(); });
it("recovers registration after Redis returns without restarting or inventing execution", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T00:00:00Z"));
  mocks.write.mockRejectedValueOnce(new Error("Redis unavailable")).mockResolvedValue(undefined);
  const { monitoredCron } = await import("../monitored-cron");
  const callback = vi.fn();
  monitoredCron.schedule("*/5 * * * *", callback, { name: "escrow-disburse" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(mocks.write.mock.calls).toEqual([
    ["escrow-disburse", "registered", Date.parse("2026-09-07T00:00:00Z")],
    ["escrow-disburse", "registered", Date.parse("2026-09-07T00:00:00Z")],
  ]);
  expect(callback).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(mocks.write).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
