import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ get: vi.fn(), eval: vi.fn(), connect: vi.fn(), lock: vi.fn(), recover: vi.fn(), config: vi.fn(), retry: vi.fn(), edits: vi.fn(), expire: vi.fn() }));
vi.mock("ioredis", () => ({ default: class { constructor() { m.connect(); } get = m.get; eval = m.eval; } }));
vi.mock("@/lib/cron-lock", () => ({ withCronLock: m.lock }));
vi.mock("@/lib/redis-connection", () => ({ getRedisConnection: () => ({ host: "127.0.0.1" }) }));
vi.mock("@/lib/redis-namespace", () => ({ getKeyPrefix: () => "test:" }));
vi.mock("@/lib/swello/config", () => ({ swelloScheduleDispatchConfig: m.config }));
vi.mock("@/lib/swello/recover-intents", () => ({ recoverSwelloIntents: m.recover, retryParkedSwelloSchedules: m.retry, retryParkedSwelloEdits: m.edits, settleUnconfirmableSwelloWarnings: m.expire }));
import { runSwelloIntentRecovery } from "../swello-intent-recovery";
beforeEach(() => {
  vi.clearAllMocks(); m.config.mockReturnValue({ apiKey: "synthetic" }); m.get.mockResolvedValue(null); m.eval.mockResolvedValue(1);
  m.lock.mockImplementation(async (_name, _ttl, fn) => ({ ran: true, result: await fn() }));
  m.recover.mockResolvedValue({ results: [], nextAfterId: null });
  m.retry.mockResolvedValue({ results: [] }); m.edits.mockResolvedValue({ results: [] }); m.expire.mockResolvedValue({ settled: [] });
});
it("B3/B11: the same leased tick runs the parked-retry and unconfirmable-warning passes; a failing pass never blocks the cursor", async () => {
  m.retry.mockResolvedValue({ results: [{}, {}] }); m.expire.mockRejectedValue(new Error("db"));
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "ADVANCED", retried: 2, expiredConfirmations: 0 } });
  expect(m.retry).toHaveBeenCalledWith({ limit: 5 }); expect(m.expire).toHaveBeenCalledWith({ limit: 25 });
  expect(m.eval).toHaveBeenCalledTimes(1);
  m.config.mockReturnValue(null); vi.clearAllMocks(); await runSwelloIntentRecovery();
  expect(m.retry).not.toHaveBeenCalled(); expect(m.expire).not.toHaveBeenCalled();
});
it("disabled or missing key makes zero lock, Redis, DB or provider calls", async () => {
  m.config.mockReturnValue(null); expect(await runSwelloIntentRecovery()).toEqual({ ran: false });
  expect(m.lock).not.toHaveBeenCalled(); expect(m.get).not.toHaveBeenCalled(); expect(m.recover).not.toHaveBeenCalled();
});
it("does not work without lease ownership", async () => {
  m.lock.mockResolvedValue({ ran: false }); await runSwelloIntentRecovery();
  expect(m.get).not.toHaveBeenCalled(); expect(m.recover).not.toHaveBeenCalled();
});
it("resumes durable cursor, advances bounded page with generation CAS", async () => {
  const prior = JSON.stringify({ afterId: "old", generation: "prior-owner" }); m.get.mockResolvedValue(prior);
  m.recover.mockResolvedValue({ results: [{}, {}], nextAfterId: "next" });
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "ADVANCED", examined: 2 } });
  expect(m.recover).toHaveBeenCalledWith({ limit: 5, afterId: "old" });
  expect(m.eval.mock.calls[0].slice(1, 4)).toEqual([1, "test:swello:intent-recovery:cursor:v1", prior]);
  expect(JSON.parse(m.eval.mock.calls[0][4])).toEqual({ afterId: "next", generation: expect.any(String) });
});
it("wraps after a short page without ABA generation reuse", async () => {
  await runSwelloIntentRecovery(); await runSwelloIntentRecovery();
  const first = JSON.parse(m.eval.mock.calls[0][4]), second = JSON.parse(m.eval.mock.calls[1][4]);
  expect(first.afterId).toBeNull(); expect(second.afterId).toBeNull(); expect(first.generation).not.toBe(second.generation);
});
it("stale owner cannot replace a newer cursor", async () => {
  m.eval.mockResolvedValue(0);
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "CURSOR_CHANGED" } });
  expect(m.eval).toHaveBeenCalledTimes(1);
});
it("crash or malformed cursor never saves progress", async () => {
  m.recover.mockRejectedValueOnce(new Error("crash")); await expect(runSwelloIntentRecovery()).rejects.toThrow("crash");
  expect(m.eval).not.toHaveBeenCalled();
  m.get.mockResolvedValue('{"afterId":45}'); await expect(runSwelloIntentRecovery()).rejects.toThrow("cursor");
  expect(m.eval).not.toHaveBeenCalled();
});

it("Defect B: the same tick resends parked Change Times; every failing pass is logged, never swallowed, and the tick goes on", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  m.retry.mockRejectedValue(new Error("schedules db")); m.edits.mockResolvedValue({ results: [{}, {}, {}] }); m.expire.mockRejectedValue(new Error("warnings db"));
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "ADVANCED", retried: 0, retriedEdits: 3, expiredConfirmations: 0 } });
  expect(m.edits).toHaveBeenCalledWith({ limit: 5 });
  expect(errors.mock.calls.map(call => String(call[0]))).toEqual([
    "[swello.intent_recovery] parked schedule retry failed; the tick continues",
    "[swello.intent_recovery] unconfirmable warning settle failed; the tick continues",
  ]);
  expect(errors.mock.calls.map(call => (call[1] as Error).message)).toEqual(["schedules db", "warnings db"]);
  m.edits.mockRejectedValue(new Error("edits db")); errors.mockClear(); m.retry.mockResolvedValue({ results: [] }); m.expire.mockResolvedValue({ settled: [] });
  expect(await runSwelloIntentRecovery()).toMatchObject({ result: { status: "ADVANCED", retriedEdits: 0 } });
  expect(errors).toHaveBeenCalledWith("[swello.intent_recovery] parked edit retry failed; the tick continues", expect.objectContaining({ message: "edits db" }));
  errors.mockRestore();
});
