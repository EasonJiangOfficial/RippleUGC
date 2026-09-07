import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ lock: vi.fn(), monitor: vi.fn() }));
vi.mock("@/lib/cron-lock", () => ({ withCronLock: mocks.lock }));
vi.mock("@/lib/alerts/heartbeat-monitor", () => ({ runHeartbeatMonitor: mocks.monitor }));
import { GET } from "../route";
import { cronObservationContext } from "@/lib/worker/cron-observation-context";
const secret = "synthetic-cron-secret-for-tests-only";
const request = (authorization?: string) => new NextRequest("https://example.test/api/cron/worker-observer", { headers: authorization ? { authorization } : {} });
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv("CRON_SECRET", secret);
  mocks.lock.mockImplementation(async (_name, _ttl, body) => ({ ran: true, result: await body() }));
  mocks.monitor.mockResolvedValue({ staleCount: 0, erroringCount: 0, cron: { failed: 0, pending: 0, expected: 59 }, storage: { status: "ok", reason: "readable" } });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it("rejects absent, malformed and wrong secrets before any service work", async () => {
  for (const header of [undefined, "Bearer wrong", `Basic ${secret}`, "Bearer undefined"]) expect((await GET(request(header))).status).toBe(401);
  vi.stubEnv("CRON_SECRET", "");
  expect((await GET(request(`Bearer ${secret}`))).status).toBe(401);
  expect(mocks.lock).not.toHaveBeenCalled(); expect(mocks.monitor).not.toHaveBeenCalled();
});
it("uses service auth without sessions and returns aggregate completed observations", async () => {
  const response = await GET(request(`Bearer ${secret}`));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ status: "completed", cron: { expected: 59 } });
  expect(mocks.monitor).toHaveBeenCalledExactlyOnceWith("heartbeat-monitor-vercel", expect.any(AbortSignal));
});
it("does not label denied storage healthy just because the route ran", async () => {
  mocks.monitor.mockResolvedValue({ staleCount: 0, erroringCount: 0, cron: { failed: 0, pending: 0 }, storage: { status: "error", reason: "access-denied" } });
  const response = await GET(request(`Bearer ${secret}`));
  expect(response.status).toBe(503); expect((await response.json()).status).toBe("degraded");
});
it("distinguishes duplicate invocation skips from unavailable locking", async () => {
  mocks.lock.mockResolvedValueOnce({ ran: false });
  expect((await GET(request(`Bearer ${secret}`))).status).toBe(200);
  mocks.lock.mockImplementationOnce(async () => { cronObservationContext.getStore()?.report("lock-error"); return { ran: false }; });
  const response = await GET(request(`Bearer ${secret}`));
  expect(response.status).toBe(503); expect(await response.json()).toEqual({ status: "skipped", reason: "lock-unavailable" });
  expect(mocks.monitor).not.toHaveBeenCalled();
});
it("ends a stalled observer before the platform limit and aborts further work", async () => {
  vi.useFakeTimers();
  mocks.monitor.mockReturnValue(new Promise(() => {}));
  const pending = GET(request(`Bearer ${secret}`));
  await vi.advanceTimersByTimeAsync(45_000);
  const response = await pending;
  expect(response.status).toBe(503);
  expect(mocks.monitor.mock.calls[0][1].aborted).toBe(true);
  expect(await response.json()).toEqual({ status: "unavailable" });
});
