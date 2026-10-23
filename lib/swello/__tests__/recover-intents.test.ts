import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), dispatch: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { swelloOperation: { findMany: mocks.findMany } } }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: mocks.config }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: mocks.dispatch }));
import { recoverSwelloIntents } from "../recover-intents";
beforeEach(() => { vi.resetAllMocks(); mocks.config.mockReturnValue({ apiKey: "synthetic" }); mocks.findMany.mockResolvedValue([]); mocks.dispatch.mockResolvedValue({ status: "RECEIPT_PENDING" }); });
it("does not scan or send while disabled", async () => {
  mocks.config.mockReturnValue(null);
  expect(await recoverSwelloIntents()).toEqual({ results: [], nextAfterId: null });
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
  mocks.findMany.mockResolvedValue([{ id: "a", scheduledPost: { userId: "owner" } }, { id: "b", scheduledPost: { userId: "owner" } }]);
  mocks.dispatch.mockRejectedValueOnce(new Error("secret provider body"));
  const result = await recoverSwelloIntents({ limit: 2 });
  expect(result).toEqual({ results: [{ operationId: "a", result: { status: "ERROR" } }, { operationId: "b", result: { status: "RECEIPT_PENDING" } }], nextAfterId: "b" });
  expect(mocks.dispatch).toHaveBeenNthCalledWith(2, { operationId: "b", userId: "owner" }, {});
});
