import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ posts: vi.fn(), transaction: vi.fn(), candidates: vi.fn(), current: vi.fn(), lock: vi.fn(), confirm: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
vi.mock("../client", () => ({ SwelloClient: class { posts = f.posts; } }));
// The real module with only the writers stubbed: the remote-status vocabulary
// this reconciler now reads must be the journal's one, never a mock's copy.
vi.mock("../operation-journal", async original => ({ ...await original<typeof import("../operation-journal")>(), lockSwelloOperationScopeInTx: f.lock, confirmSwelloScheduleReceiptInTx: f.confirm }));
import { reconcileObservedSwelloReceipts } from "../receipt-reconciliation";
const op = { id: "op", version: 1, state: "RECEIPT_PENDING", scheduledPostId: "local", accountMappingId: "mapping", clientReference: "local-ref", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3", scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
const post = { id: "instagram_3", content_id: 2, platform: "instagram", status: "queued" };
const page = (posts: unknown[], has_more = false, next_cursor: string | null = null) => ({ data: { posts, has_more, next_cursor } });
const run = (maxRequests = 6) => reconcileObservedSwelloReceipts({ apiKey: "synthetic" }, { maxOperations: 1, maxRequests, maxDurationMs: 1000 });
beforeEach(() => {
  vi.clearAllMocks(); f.candidates.mockResolvedValue([op]); f.current.mockResolvedValue(op); f.lock.mockResolvedValue({ platform: "INSTAGRAM" }); f.posts.mockResolvedValue(page([post])); f.confirm.mockResolvedValue({ state: "RECEIPT_CONFIRMED" });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
});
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
it("confirms documented stable identities without account_id or reference filtering", async () => {
  expect(await run()).toMatchObject({ confirmed: 1 });
  expect(f.posts).toHaveBeenCalledWith({ status: "all", limit: 500 });
  expect(f.confirm).toHaveBeenCalledTimes(1);
});
it("finds a known ID after unrelated rows across bounded pages", async () => {
  f.posts.mockResolvedValueOnce(page([{ ...post, id: "instagram_other" }], true, "next")).mockResolvedValueOnce(page([post]));
  expect(await run()).toMatchObject({ confirmed: 1, requests: 2 });
});
it("confirms an exact globally unique ID without scanning thousands of later posts", async () => {
  f.posts.mockResolvedValue({ data: { ...page([post], true, "next").data, total: 4000 } });
  expect(await run(1)).toMatchObject({ confirmed: 1, requests: 1, capped: false });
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
