import { beforeEach, expect, it, vi } from "vitest";
/**
 * ⛳ THE OTHER HALF OF RECONCILIATION. `reconcileObservedSwelloReceipts` can only
 * ever look at rows that already carry remote IDs, so a schedule whose response
 * was lost stayed UNKNOWN, charged and invisible forever. These cases pin the
 * only evidence that resolves one — our own immutable reference echoed by the
 * documented posts feed — and, far more importantly, pin every shape that must
 * NOT resolve one: a missing reference field, a foreign reference, a row without
 * a content id, two rows claiming the same reference, and a feed that simply
 * does not contain the post. Absence is never refusal and never a refund.
 */
const f = vi.hoisted(() => ({ posts: vi.fn(), transaction: vi.fn(), candidates: vi.fn(), current: vi.fn(), lock: vi.fn(), confirm: vi.fn(), update: vi.fn(), expire: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
vi.mock("../client", () => ({ SwelloClient: class { posts = f.posts; } }));
// The real module with only the writers stubbed: the remote-status vocabulary
// this reconciler now reads must be the journal's one, never a mock's copy.
vi.mock("../operation-journal", async original => ({ ...await original<typeof import("../operation-journal")>(), lockSwelloOperationScopeInTx: f.lock, confirmSwelloScheduleReceiptInTx: f.confirm, expireSwelloOperationLeases: f.expire }));
import { reconcileUnknownSwelloOperations } from "../receipt-reconciliation";
const op = { id: "op", version: 1, scheduledPostId: "local", accountMappingId: "mapping", clientReference: "ripple-abc", remoteAccountId: 1, scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
const row = { ...op, state: "UNKNOWN", remoteContentId: null, remotePostId: null };
const post = { id: "instagram_9", platform: "instagram", account_id: 1, content_id: 42, status: "queued", client_reference: "ripple-abc" };
const page = (posts: unknown[], has_more = false, next_cursor: string | null = null) => ({ data: { posts, has_more, next_cursor } });
const run = (maxRequests = 6) => reconcileUnknownSwelloOperations({ apiKey: "synthetic" }, { maxOperations: 1, maxRequests, maxDurationMs: 1000 });
beforeEach(() => {
  vi.clearAllMocks();
  f.expire.mockResolvedValue({ scanned: 0, expired: 0 });
  f.candidates.mockResolvedValue([op]); f.current.mockResolvedValue(row);
  f.lock.mockResolvedValue({ platform: "INSTAGRAM", remoteAccountId: 1 });
  f.posts.mockResolvedValue(page([post])); f.confirm.mockResolvedValue({ state: "RECEIPT_CONFIRMED" });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
});

it("resolves a lost response from its own echoed reference, with no unpromised query filter", async () => {
  expect(await run()).toMatchObject({ confirmed: 1, unresolved: 0, checked: 1 });
  // Neither client_reference filtering nor updated_since is promised by the
  // supplied exports, so neither is sent: only the documented feed fields.
  expect(f.posts).toHaveBeenCalledWith({ status: "all", limit: 500 });
  // ⛳ MOVED TO THE NEW RULING (this commit). The proof this reconciler passes
  // now NAMES the path that observed it, because a receipt minted from the feed
  // carries neither `remoteScheduledFor` nor `receiptObservedAt` and its
  // provenance must be a positive fact rather than an inference from two nulls.
  // Every original field of the proof is unchanged and still asserted.
  expect(f.confirm).toHaveBeenCalledWith(expect.anything(), { operationId: "op", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 42, remotePostId: "instagram_9", observationPath: "RECEIPT_RECONCILED_REFERENCE" }, expect.any(Date), expect.any(Function));
});

it("expires abandoned leases first, then scans only attempted UNKNOWN rows that carry no remote IDs", async () => {
  f.expire.mockResolvedValue({ scanned: 3, expired: 2 });
  f.candidates.mockResolvedValue([]);
  expect(await run()).toMatchObject({ expired: 2, checked: 0, requests: 0 });
  expect(f.candidates).toHaveBeenCalledWith(expect.objectContaining({ where: { action: "SCHEDULE", state: "UNKNOWN", firstAttemptAt: { not: null }, remoteContentId: null, remotePostId: null } }));
  expect(f.posts).not.toHaveBeenCalled(); expect(f.confirm).not.toHaveBeenCalled();
});

it.each([
  ["the feed omits the unpromised reference field", { client_reference: undefined }],
  ["the reference belongs to another operation", { client_reference: "ripple-other" }],
  ["the referenced row carries no content id", { content_id: undefined }],
  ["the referenced row names another account", { account_id: 99 }],
  ["the referenced row names another platform", { platform: "tiktok" }],
])("leaves an unknown operation UNRESOLVED when %s", async (_case, patch) => {
  const observed: Record<string, unknown> = { ...post, ...patch };
  // `in` FIRST: `patch` is a union of case-specific shapes, so reading a key
  // off it before narrowing is a type error on every member that lacks it.
  if ("client_reference" in patch && patch.client_reference === undefined) delete observed.client_reference;
  if ("content_id" in patch && patch.content_id === undefined) delete observed.content_id;
  f.posts.mockResolvedValue(page([observed]));
  expect(await run()).toMatchObject({ confirmed: 0, unresolved: 1 });
  expect(f.confirm).not.toHaveBeenCalled();
  // Rotation only: never a receipt, never REFUSED, never a resend.
  expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ data: { updatedAt: expect.any(Date), version: { increment: 1 } } }));
});

it("never guesses between two rows claiming the same reference", async () => {
  f.posts.mockResolvedValue(page([post, { ...post, id: "instagram_10" }]));
  expect(await run()).toMatchObject({ confirmed: 0, unresolved: 1 });
  expect(f.confirm).not.toHaveBeenCalled();
});

it("treats a feed that does not contain the post as absence, not refusal", async () => {
  f.posts.mockResolvedValue(page([{ ...post, id: "instagram_other", client_reference: "ripple-someone-else" }]));
  expect(await run()).toMatchObject({ confirmed: 0, unresolved: 1, checked: 1 });
  expect(f.confirm).not.toHaveBeenCalled();
  expect(JSON.stringify(f.update.mock.calls)).not.toMatch(/REFUSED|refusalCode/);
});

it("finds the reference across bounded pages and stops at the request cap without resolving", async () => {
  f.posts.mockResolvedValueOnce(page([{ ...post, id: "other", client_reference: "ripple-x" }], true, "next")).mockResolvedValueOnce(page([post]));
  expect(await run()).toMatchObject({ confirmed: 1, requests: 2 });
  vi.clearAllMocks();
  f.expire.mockResolvedValue({ scanned: 0, expired: 0 }); f.candidates.mockResolvedValue([op]); f.current.mockResolvedValue(row);
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
  f.posts.mockResolvedValue(page([], true, "next"));
  expect(await run(1)).toMatchObject({ confirmed: 0, unresolved: 1, requests: 1, capped: true });
});

it("does not resolve a row another writer already moved", async () => {
  f.current.mockResolvedValue({ ...row, version: 2 });
  expect(await run()).toMatchObject({ stale: 1, confirmed: 0 });
  expect(f.confirm).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled();
});

it.each(["RECEIPT_PENDING", "REFUSED", "CONFIRMATION_REQUIRED", "RECEIPT_CONFIRMED"])("does not resolve a row that left UNKNOWN as %s", async state => {
  f.current.mockResolvedValue({ ...row, state });
  expect(await run()).toMatchObject({ stale: 1, confirmed: 0 });
  expect(f.confirm).not.toHaveBeenCalled();
});

it("does not resolve a row that gained remote IDs while the feed was read", async () => {
  f.current.mockResolvedValue({ ...row, remotePostId: "instagram_9", remoteContentId: 42 });
  expect(await run()).toMatchObject({ stale: 1, confirmed: 0 });
});

it.each([{ platform: "TIKTOK", remoteAccountId: 1 }, { platform: "INSTAGRAM", remoteAccountId: 99 }])("does not resolve into changed account scope %j", async mapping => {
  f.lock.mockResolvedValue(mapping);
  expect(await run()).toMatchObject({ confirmed: 0, unresolved: 1 });
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each(["http", "lock"])("writes nothing when stopped during %s", async boundary => {
  let enabled = true;
  if (boundary === "http") f.posts.mockImplementation(async () => { enabled = false; return page([post]); });
  else f.lock.mockImplementation(async () => { enabled = false; return { platform: "INSTAGRAM", remoteAccountId: 1 }; });
  await reconcileUnknownSwelloOperations({ apiKey: "synthetic" }, undefined, { shouldContinue: () => enabled });
  expect(f.confirm).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled();
});

it("does not read the provider at all once stopped", async () => {
  await reconcileUnknownSwelloOperations({ apiKey: "synthetic" }, undefined, { shouldContinue: () => false });
  expect(f.expire).not.toHaveBeenCalled(); expect(f.posts).not.toHaveBeenCalled();
});

it.each([{ maxOperations: 0 }, { maxRequests: 7 }, { maxDurationMs: 30_001 }])("refuses an unbounded budget %j", async patch => {
  await expect(reconcileUnknownSwelloOperations({ apiKey: "synthetic" }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 1000, ...patch })).rejects.toThrow("budget");
  expect(f.posts).not.toHaveBeenCalled();
});
