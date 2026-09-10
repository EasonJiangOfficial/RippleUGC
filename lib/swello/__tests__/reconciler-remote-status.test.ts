import { beforeEach, expect, it, vi } from "vitest";
/**
 * ⛳ IDENTITY IS NOT ACCEPTANCE.
 *
 * Both reconcilers mint the SAME terminal receipt — the one state the rest of
 * this system treats as "the provider has our schedule" — and neither of them
 * read the one field on the feed row where the provider says whether it does:
 * `status`, a REQUIRED field on every row (types.ts:48). A row reading `failed`
 * or `cancelled` matched on id/content/platform/reference exactly as well as a
 * live one, so it minted RECEIPT_CONFIRMED. The creator had paid, nothing was
 * going out, and the journal said everything was fine — the exact stranding
 * this reconciliation work exists to end, re-created by the thing meant to end
 * it.
 *
 * Against the pre-fix file every `failed`/`cancelled` case below confirms.
 *
 * The second subject here is what a reconciled receipt does NOT carry, which is
 * now a stated rule rather than an accident: no `remoteScheduledFor` (the feed
 * row does not promise `scheduled_for` at all — types.ts:41-67 — so there is
 * nothing honest to write) and no `receiptObservedAt` (that column means a live
 * acceptance envelope was seen at POST time). Because two nulls are a weak
 * thing to query, the provenance is recorded POSITIVELY instead:
 * `observationPath` stamps the diagnostic `syncReason`.
 *
 * ⛔ NO REFUND IS WIRED HERE AND NONE IS AUTHORIZED. A contradicted row keeps
 * its state and gains the observation as evidence; which provider outcomes
 * constitute confirmed total refusal is an owner ruling that has not been given.
 */
const f = vi.hoisted(() => ({ posts: vi.fn(), transaction: vi.fn(), candidates: vi.fn(), current: vi.fn(), lock: vi.fn(), confirm: vi.fn(), update: vi.fn(), expire: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
vi.mock("../client", () => ({ SwelloClient: class { posts = f.posts; } }));
// The real module, with only the writers stubbed: the status vocabulary under
// test must be the ONE the journal exports, never a copy living in a mock.
vi.mock("../operation-journal", async original => ({
  ...await original<typeof import("../operation-journal")>(),
  lockSwelloOperationScopeInTx: f.lock,
  confirmSwelloScheduleReceiptInTx: f.confirm,
  expireSwelloOperationLeases: f.expire,
}));
import { reconcileObservedSwelloReceipts, reconcileUnknownSwelloOperations } from "../receipt-reconciliation";

const known = { id: "op", version: 1, state: "RECEIPT_PENDING", scheduledPostId: "local", accountMappingId: "mapping", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3", scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
const unknown = { id: "op", version: 1, state: "UNKNOWN", scheduledPostId: "local", accountMappingId: "mapping", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: null, remotePostId: null, scheduledPost: { userId: "owner" }, accountMapping: { platform: "INSTAGRAM" } };
const row = (status: string) => ({ id: "instagram_3", platform: "instagram", account_id: 1, content_id: 2, status, client_reference: "ripple-abc" });
const page = (posts: unknown[]) => ({ data: { posts, has_more: false, next_cursor: null } });
const budget = { maxOperations: 1, maxRequests: 6, maxDurationMs: 1000 };
const runKnown = () => reconcileObservedSwelloReceipts({ apiKey: "synthetic" }, budget);
const runUnknown = () => reconcileUnknownSwelloOperations({ apiKey: "synthetic" }, budget);

const arrange = (candidate: Record<string, unknown>, status: string) => {
  f.candidates.mockResolvedValue([candidate]);
  f.current.mockResolvedValue(candidate);
  f.posts.mockResolvedValue(page([row(status)]));
};
beforeEach(() => {
  vi.clearAllMocks();
  f.expire.mockResolvedValue({ scanned: 0, expired: 0 });
  f.lock.mockResolvedValue({ platform: "INSTAGRAM", remoteAccountId: 1 });
  f.confirm.mockResolvedValue({ state: "RECEIPT_CONFIRMED" });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
});

it.each(["failed", "cancelled"])("known-ID: a matching row the provider says is %s is NOT a receipt", async status => {
  arrange(known, status);
  expect(await runKnown()).toMatchObject({ checked: 1, confirmed: 0, contradicted: 1, pending: 0 });
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each(["failed", "cancelled"])("known-ID: %s is recorded as an observation, and moves no state and no money", async status => {
  arrange(known, status);
  await runKnown();
  expect(f.update).toHaveBeenCalledWith({ where: { id: "op" }, data: { remoteStatus: status, remoteObservedAt: expect.any(Date), updatedAt: expect.any(Date), version: { increment: 1 } } });
  // Not a state change, not a refusal, not a refund, not a resend.
  expect(JSON.stringify(f.update.mock.calls)).not.toMatch(/state|refusalCode|REFUSED|receiptConfirmedAt|refund/i);
});

it.each(["scheduled", "queued", "assigned", "in progress", "posted"])("known-ID: %s is acceptance and still confirms", async status => {
  arrange(known, status);
  expect(await runKnown()).toMatchObject({ confirmed: 1, contradicted: 0 });
  expect(f.confirm).toHaveBeenCalledTimes(1);
});

it.each(["failed", "cancelled"])("reference: our own reference on a row the provider says is %s is NOT a receipt", async status => {
  arrange(unknown, status);
  expect(await runUnknown()).toMatchObject({ checked: 1, confirmed: 0, contradicted: 1, unresolved: 0 });
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.update).toHaveBeenCalledWith({ where: { id: "op" }, data: { remoteStatus: status, remoteObservedAt: expect.any(Date), updatedAt: expect.any(Date), version: { increment: 1 } } });
  expect(JSON.stringify(f.update.mock.calls)).not.toMatch(/state|refusalCode|REFUSED|remotePostId|remoteContentId/);
});

it.each(["scheduled", "queued", "assigned", "in progress", "posted"])("reference: %s is acceptance and still confirms", async status => {
  arrange(unknown, status);
  expect(await runUnknown()).toMatchObject({ confirmed: 1, contradicted: 0 });
});

it("an unmodelled status resolves nothing in either direction", async () => {
  arrange(known, "invented");
  expect(await runKnown()).toMatchObject({ confirmed: 0, contradicted: 0, pending: 1 });
  vi.clearAllMocks();
  f.expire.mockResolvedValue({ scanned: 0, expired: 0 });
  f.lock.mockResolvedValue({ platform: "INSTAGRAM", remoteAccountId: 1 });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
  arrange(unknown, "invented");
  expect(await runUnknown()).toMatchObject({ confirmed: 0, contradicted: 0, unresolved: 1 });
  expect(f.confirm).not.toHaveBeenCalled();
});

it("a contradicted row is not confirmed even when the account scope is intact", async () => {
  arrange(known, "failed");
  f.lock.mockResolvedValue({ platform: "INSTAGRAM", remoteAccountId: 1 });
  expect(await runKnown()).toMatchObject({ contradicted: 1, confirmed: 0 });
});

it("a reconciled receipt names its observation path and invents neither time column", async () => {
  arrange(known, "queued");
  await runKnown();
  expect(f.confirm).toHaveBeenCalledWith(expect.anything(), { operationId: "op", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3", observationPath: "RECEIPT_RECONCILED_KNOWN_ID" }, expect.any(Date), expect.any(Function));
  vi.clearAllMocks();
  f.expire.mockResolvedValue({ scanned: 0, expired: 0 });
  f.lock.mockResolvedValue({ platform: "INSTAGRAM", remoteAccountId: 1 });
  f.confirm.mockResolvedValue({ state: "RECEIPT_CONFIRMED" });
  f.transaction.mockImplementation(fn => fn({ swelloOperation: { findMany: f.candidates, findUnique: f.current, update: f.update }, $queryRaw: vi.fn() }));
  arrange(unknown, "queued");
  await runUnknown();
  expect(f.confirm).toHaveBeenCalledWith(expect.anything(), { operationId: "op", clientReference: "ripple-abc", remoteAccountId: 1, remoteContentId: 2, remotePostId: "instagram_3", observationPath: "RECEIPT_RECONCILED_REFERENCE" }, expect.any(Date), expect.any(Function));
  // The two columns whose ABSENCE is now the rule are never passed by either path.
  expect(JSON.stringify(f.confirm.mock.calls)).not.toMatch(/remoteScheduledFor|receiptObservedAt/);
});
