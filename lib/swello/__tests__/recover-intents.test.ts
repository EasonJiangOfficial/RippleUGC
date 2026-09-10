import { beforeEach, expect, it, vi } from "vitest";
/**
 * ⛳ THE MONEY OUTBOX MUST NOT REPORT PROGRESS IT DID NOT MAKE.
 *
 * Every per-row dispatch failure is caught so one dead sibling cannot strand
 * the rest of the page — deliberate, and unchanged. What was not deliberate:
 * the caller could not tell five thrown dispatches from five accepted
 * schedules. Both returned five results and a cursor that had moved past all of
 * them, and the worker's heartbeat (worker/swello-intent-recovery.ts:42, which
 * counts `results.length`) said `ADVANCED` either way. The page's own verdict
 * is now part of the return value.
 */
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), dispatch: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findMany: mocks.findMany } } }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: mocks.config }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: mocks.dispatch }));
import { recoverSwelloIntents } from "../recover-intents";
const rows = (...ids: string[]) => ids.map(id => ({ id, scheduledPost: { userId: "owner" } }));
beforeEach(() => { vi.resetAllMocks(); mocks.config.mockReturnValue({ apiKey: "synthetic" }); mocks.findMany.mockResolvedValue([]); mocks.dispatch.mockResolvedValue({ status: "RECEIPT_PENDING" }); });
it("does not scan or send while disabled", async () => {
  mocks.config.mockReturnValue(null);
  // ⛳ MOVED TO THE NEW RULING (this commit). This case used to assert the whole
  // return value was `{results, nextAfterId}`. Every original assertion is kept;
  // the page verdict is added, because a disabled sweep is IDLE, not "ok".
  expect(await recoverSwelloIntents()).toEqual({ results: [], nextAfterId: null, examined: 0, sent: 0, skipped: 0, failed: 0, status: "IDLE" });
  expect(mocks.findMany).not.toHaveBeenCalled(); expect(mocks.dispatch).not.toHaveBeenCalled();
});
it.each([0, -1, 101, 1.5, NaN])("rejects unbounded limit %s", async limit => {
  await expect(recoverSwelloIntents({ limit })).rejects.toThrow("bounds");
  expect(mocks.findMany).not.toHaveBeenCalled();
});
it("scans only untouched authorized owned intents with tenant and keyset bounds", async () => {
  await recoverSwelloIntents({ limit: 2, afterId: "previous", userId: "owner" });
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2, orderBy: { id: "asc" }, where: expect.objectContaining({ state: "INTENT", action: "SCHEDULE", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, authorizationSnapshot: expect.any(Object), id: { gt: "previous" }, scheduledPost: { publishTransport: "SWELLO", userId: "owner" } }) }));
});
it("continues siblings on an error without exposing its contents and advances past refusals", async () => {
  mocks.findMany.mockResolvedValue(rows("a", "b"));
  mocks.dispatch.mockRejectedValueOnce(new Error("secret provider body"));
  const result = await recoverSwelloIntents({ limit: 2 });
  // ⛳ MOVED TO THE NEW RULING (this commit): same two results, same cursor, and
  // now the page says one of the two never moved.
  expect(result).toEqual({
    results: [{ operationId: "a", result: { status: "ERROR" } }, { operationId: "b", result: { status: "RECEIPT_PENDING" } }],
    nextAfterId: "b", examined: 2, sent: 1, skipped: 0, failed: 1, status: "PARTIAL",
  });
  expect(JSON.stringify(result)).not.toMatch(/secret provider body/);
  expect(mocks.dispatch).toHaveBeenNthCalledWith(2, { operationId: "b", userId: "owner" }, {});
});
it("a page where every dispatch died is not indistinguishable from a page that worked", async () => {
  mocks.findMany.mockResolvedValue(rows("a", "b", "c", "d", "e"));
  mocks.dispatch.mockRejectedValue(new Error("database gone"));
  expect(await recoverSwelloIntents({ limit: 5 })).toMatchObject({ examined: 5, sent: 0, failed: 5, status: "PAGE_FAILED", nextAfterId: "e" });
});
it("a page that worked says so, and a short page still ends the sweep", async () => {
  mocks.findMany.mockResolvedValue(rows("a", "b"));
  expect(await recoverSwelloIntents({ limit: 5 })).toMatchObject({ examined: 2, sent: 2, failed: 0, status: "OK", nextAfterId: null });
});
it("a skipped row is neither progress nor a failure", async () => {
  mocks.findMany.mockResolvedValue(rows("a", "b"));
  mocks.dispatch.mockResolvedValueOnce({ status: "SKIPPED", reason: "NOT_CLAIMED" });
  expect(await recoverSwelloIntents({ limit: 2 })).toMatchObject({ examined: 2, sent: 1, skipped: 1, failed: 0, status: "OK" });
});
