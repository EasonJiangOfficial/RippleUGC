import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ posts: vi.fn(), transaction: vi.fn(), candidates: vi.fn(), current: vi.fn(), lock: vi.fn(), confirm: vi.fn(), update: vi.fn(), edit: vi.fn(), unknown: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
vi.mock("../client", () => ({ SwelloClient: class { postsPage = f.posts; } }));
vi.mock("../remote-edit", () => ({ reconcileRemoteSwelloEdit: f.edit }));
vi.mock("../unknown-schedule-reconciliation", async original => ({ ...await original<typeof import("../unknown-schedule-reconciliation")>(), reconcileUnknownSwelloSchedules: f.unknown }));
vi.mock("../operation-journal", () => ({ lockSwelloOperationScopeInTx: f.lock, confirmSwelloScheduleReceiptInTx: f.confirm, SwelloJournalRefusal: class extends Error {} }));
import { reconcileObservedSwelloReceipts, runSwelloReceiptReconciliation, swelloReceiptReconciliationEnabled } from "../receipt-reconciliation";
const op = { id: "op", version: 1, state: "RECEIPT_PENDING", scheduledPostId: "local", accountMappingId: "mapping", clientReference: "local-ref", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3", firstAttemptAt: new Date("2026-10-05T10:00:00Z"), scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
const post = { id: "instagram_3", content_id: 2, platform: "instagram", status: "queued" };
const page = (rows: unknown[], hasMore = false, nextCursor: string | null = null) => ({ rows, hasMore, nextCursor, skipped: 0 });
const run = (maxRequests = 6) => reconcileObservedSwelloReceipts({ apiKey: "synthetic" }, { maxOperations: 1, maxRequests, maxDurationMs: 1000 });
beforeEach(() => {
  vi.clearAllMocks(); f.candidates.mockResolvedValue([op]); f.current.mockResolvedValue(op); f.lock.mockResolvedValue({ platform: "INSTAGRAM" }); f.posts.mockResolvedValue(page([post])); f.confirm.mockResolvedValue({ state: "RECEIPT_CONFIRMED" });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update, updateMany: f.update }, $queryRaw: vi.fn() }));
});
afterEach(() => vi.unstubAllEnvs());
it.each(["http", "lock"])("does not mutate after disabled during %s", async boundary => {
  let enabled = true;
  if (boundary === "http") f.posts.mockImplementation(async () => { enabled = false; return page([post]); });
  else f.lock.mockImplementation(async () => { enabled = false; return { platform: "INSTAGRAM" }; });
  await reconcileObservedSwelloReceipts({ apiKey: "synthetic" }, undefined, { shouldContinue: () => enabled });
  expect(f.confirm).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled();
});
it("does not mutate when HTTP exhausts the deadline", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  f.posts.mockImplementation(async () => { clock.mockReturnValue(3000); return page([post]); });
  try { await run(); expect(f.confirm).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled(); }
  finally { clock.mockRestore(); }
});
it("B4: confirms documented stable identities from a since-bounded feed, without account_id or reference filtering", async () => {
  expect(await run()).toMatchObject({ confirmed: 1 });
  expect(f.posts).toHaveBeenCalledWith({ status: "all", since: "2026-10-04", limit: 500 });
  expect(JSON.stringify(f.posts.mock.calls)).not.toContain("client_reference");
  expect(f.confirm).toHaveBeenCalledTimes(1);
});
it("finds a known ID after unrelated rows across bounded pages", async () => {
  f.posts.mockResolvedValueOnce(page([{ ...post, id: "instagram_other" }], true, "next")).mockResolvedValueOnce(page([post]));
  expect(await run()).toMatchObject({ confirmed: 1, requests: 2 });
  expect(f.posts.mock.calls[1][0]).toMatchObject({ cursor: "next", since: "2026-10-04" });
});
it("confirms an exact globally unique ID without scanning thousands of later posts", async () => {
  f.posts.mockResolvedValue(page([post], true, "next"));
  expect(await run(1)).toMatchObject({ confirmed: 1, requests: 1, capped: false });
});
it("one feed serves the whole batch: two receipts confirmed from one page", async () => {
  const second = { ...op, id: "op2", remotePostId: "instagram_4", remoteContentId: 5, firstAttemptAt: new Date("2026-10-03T10:00:00Z") };
  f.candidates.mockResolvedValue([op, second]);
  f.current.mockImplementation(async ({ where }) => where.id === "op2" ? second : op);
  f.posts.mockResolvedValue(page([{ id: "tiktok_foreign", content_id: 9, platform: "tiktok", status: "queued" }, post, { ...post, id: "instagram_4", content_id: 5 }]));
  expect(await reconcileObservedSwelloReceipts({ apiKey: "synthetic" }, { maxOperations: 2, maxRequests: 6, maxDurationMs: 1000 })).toMatchObject({ confirmed: 2, requests: 1 });
  expect(f.posts).toHaveBeenCalledWith(expect.objectContaining({ since: "2026-10-02" }));
});
it.each([{ account_id: 99 }, { content_id: 99 }, { content_id: undefined }, { platform: "tiktok" }])("refuses contradictory identity %j", async patch => {
  f.posts.mockResolvedValue(page([{ ...post, ...patch }]));
  expect(await run()).toMatchObject({ confirmed: 0, pending: 1 }); expect(f.confirm).not.toHaveBeenCalled();
});
it("rejects duplicate matching IDs in an observed page", async () => {
  f.posts.mockResolvedValue(page([{ ...post, account_id: 1 }, { ...post, account_id: 1 }]));
  expect(await run()).toMatchObject({ confirmed: 0, pending: 1 });
});
it("does not confirm a missing ID at the request cap", async () => {
  f.posts.mockResolvedValue(page([], true, "next"));
  expect(await run(1)).toMatchObject({ confirmed: 0, pending: 1, capped: true });
});
it("does not overwrite a concurrently changed operation", async () => {
  f.current.mockResolvedValue({ ...op, version: 2 });
  expect(await run()).toMatchObject({ stale: 1, confirmed: 0 }); expect(f.update).not.toHaveBeenCalled();
});
it("does not confirm changed current account scope", async () => {
  f.lock.mockResolvedValue({ platform: "TIKTOK" });
  expect(await run()).toMatchObject({ confirmed: 0, pending: 1 });
});
it("selects only attempted known-ID pending receipts, never no-ID UNKNOWN commits", async () => {
  f.candidates.mockResolvedValue([]); await run();
  expect(f.candidates).toHaveBeenCalledWith(expect.objectContaining({ where: { action: "SCHEDULE", state: "RECEIPT_PENDING", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null } } }));
  expect(f.posts).not.toHaveBeenCalled(); expect(f.confirm).not.toHaveBeenCalled();
});
it("polls the next known-ID PATCH after a stuck receipt rotates, without schedule confirmation", async () => {
  const pending = ["A", "B"];
  f.candidates.mockImplementation(async ({ where }) => where.action === "SCHEDULE" ? [] : [{ id: pending[0], action: "PATCH", scheduledPostId: "local", scheduledPost: { userId: "owner" } }]);
  f.edit.mockImplementation(async (_scope, id) => { pending.push(pending.shift()!); return { operationId: id, status: id === "A" ? "UNKNOWN" : "RECEIPT_CONFIRMED" }; });
  expect(await run()).toMatchObject({ pending: 1, confirmed: 0 });
  expect(await run()).toMatchObject({ pending: 0, confirmed: 1 });
  expect(f.edit.mock.calls.map(call => call[1])).toEqual(["A", "B"]);
  expect(f.confirm).not.toHaveBeenCalled(); expect(f.posts).not.toHaveBeenCalled();
});
it("rotates an expired ATTEMPTING edit with revoked scope so the next receipt is polled", async () => {
  const queue = ["A", "B"];
  f.candidates.mockImplementation(async ({ where }) => where.action === "SCHEDULE" ? [] : [{ id: queue[0], action: "PATCH", version: 1, scheduledPostId: "local", scheduledPost: { userId: "owner" } }]);
  f.edit.mockImplementation(async (_scope, id) => { if (id === "A") throw new Error("revoked"); return { status: "RECEIPT_CONFIRMED" }; });
  f.update.mockImplementation(async ({ where }) => {
    // Model the real state predicate: A is ATTEMPTING, not UNKNOWN/PENDING.
    const expiredClaim = where.OR?.some((branch: any) => branch.state === "ATTEMPTING" && branch.leaseExpiresAt?.lte instanceof Date);
    if (expiredClaim && where.version === 1) queue.shift();
    return { count: expiredClaim ? 1 : 0 };
  });
  await run(); expect(await run()).toMatchObject({ confirmed: 1 });
  expect(f.edit.mock.calls.map(call => call[1])).toEqual(["A", "B"]);
});

it("B4: runs on its own switch or with dispatch on; false is an explicit off", () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  for (const [receipt, dispatch, expected] of [["true", undefined, true], [undefined, "true", true], ["false", "true", false], [undefined, undefined, false]] as const) {
    vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", receipt); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", dispatch);
    expect(swelloReceiptReconciliationEnabled()).toBe(expected);
  }
  vi.stubEnv("SWELLO_API_KEY", ""); vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  expect(swelloReceiptReconciliationEnabled()).toBe(false);
});
it("B4: receipts and uncertain sends run independently: one failing never skips the other", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  f.posts.mockRejectedValueOnce(new Error("receipt read failed"));
  f.unknown.mockResolvedValue({ checked: 1, notReceived: 1 });
  expect(await runSwelloReceiptReconciliation()).toMatchObject({ receipts: { failed: true }, unknownSchedules: { notReceived: 1 } });
  f.unknown.mockRejectedValueOnce(new Error("unknown pass failed"));
  expect(await runSwelloReceiptReconciliation()).toMatchObject({ receipts: { confirmed: 1 }, unknownSchedules: { failed: true } });
});
it("B4: disabled does no database or HTTP work", async () => {
  vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "false");
  expect(await runSwelloReceiptReconciliation()).toEqual({ skipped: "disabled" });
  expect(f.transaction).not.toHaveBeenCalled(); expect(f.unknown).not.toHaveBeenCalled();
});
