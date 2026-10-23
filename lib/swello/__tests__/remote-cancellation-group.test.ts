import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { buildSwelloBillingAllocation } from "../billing-allocation";
const f = vi.hoisted(() => ({ stamp: {} as any, post: {} as any, targets: [] as any[], operations: [] as any[], ledger: new Map<string, number>(), charged: 1.5, refund: vi.fn(), cancel: vi.fn(), dispatch: true, seq: 0 }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: (value: unknown) => value && typeof value === "object" && "kind" in (value as object) ? null : f.stamp, NO_SWELLO_FUNDING: { chargedCredits: 0, alreadyRefundedCredits: 0, refundableCredits: 0 } }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => f.dispatch ? { apiKey: "synthetic" } : null }));
vi.mock("../client", () => ({ SwelloClient: class { cancel = f.cancel; } }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
const refunded = () => [...f.ledger.values()].reduce((a, b) => a + b, 0);
vi.mock("@/lib/credits/refund", () => ({
  refundableCredits: async () => ({ chargedCredits: f.charged, alreadyRefundedCredits: refunded(), refundableCredits: f.charged - refunded() }),
  refundCreditsInTx: (...args: unknown[]) => f.refund(...args),
}));
const tx = {
  $queryRaw: async () => [],
  scheduledPost: { findUnique: async () => f.post, findUniqueOrThrow: async () => f.post, update: async ({ data }: any) => Object.assign(f.post, data) },
  campaign: { findUnique: async () => ({ userId: "user" }) },
  editRequest: { findMany: async () => [], findUnique: async () => null },
  postEditAsset: { count: async () => 0 },
  creditAccount: { findUnique: async () => ({ id: "credit" }) },
  creditLedgerEntry: { findUnique: async ({ where }: any) => f.ledger.has(where.idempotencyKey) ? { id: where.idempotencyKey } : null, findMany: async ({ where }: any) => where.idempotencyKey.in.filter((key: string) => f.ledger.has(key)).map((key: string) => ({ idempotencyKey: key })) },
  postTarget: { findMany: async () => f.targets, updateMany: async ({ data }: any) => { f.targets.forEach(t => Object.assign(t, data)); }, update: async ({ where, data }: any) => Object.assign(f.targets.find(t => t.id === where.id), data), count: async ({ where }: any) => f.targets.filter(t => t.status !== where.status.not).length },
  swelloOperation: {
    findMany: async () => f.operations.map(op => ({ ...op })),
    update: async ({ where, data }: any) => Object.assign(f.operations.find(op => op.id === where.id), data, data.version ? { version: (f.operations.find(op => op.id === where.id).version ?? 0) + 1 } : {}),
    create: async ({ data }: any) => { const row = { id: `c${++f.seq}`, version: 0, firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, ...data }; f.operations.push(row); return row; },
  },
  swelloAccountMapping: { findUnique: async ({ where }: any) => { const t = f.stamp.source.targets.find((t: any) => t.accountMappingId === where.id); return { creatorMappingId: "creator", remoteAccountId: t.remoteAccountId, platform: t.platform, connectedAccountId: t.connectedAccountId, creatorMapping: { creatorUserId: "user", campaignId: "campaign" }, connectedAccount: { userId: "user", campaignId: "campaign", platform: t.platform, provider: "PARTNER", providerAccountId: String(t.remoteAccountId), username: `fixture_${t.platform.toLowerCase()}` } }; } },
  postLog: { create: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ prisma: {
  $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
  swelloOperation: { findMany: async () => f.operations.map(op => ({ ...op })), updateMany: async ({ where, data }: any) => { const op = f.operations.find(row => row.id === where.id && row.state === where.state); if (op) Object.assign(op, data, { version: op.version + 1 }); return { count: op ? 1 : 0 }; } },
  scheduledPost: { findUnique: async () => f.post },
  creditAccount: { findUnique: async () => ({ id: "credit" }) },
  creditLedgerEntry: { findMany: async ({ where }: any) => where.idempotencyKey.in.filter((key: string) => f.ledger.has(key)).map((key: string) => ({ amountCredits: { toNumber: () => f.ledger.get(key)! } })) },
} }));
import { canonicalSwelloRequest } from "../operation-journal";
import { cancelRemoteSwelloPost, cancelSwelloGroupAndRefund, refundUnpostedSwelloGroupInTx, retireDeadSwelloGroupInTx } from "../remote-cancellation";
const hash = (v: unknown) => createHash("sha256").update(canonicalSwelloRequest(v)).digest("hex");
const scope = { userId: "user", scheduledPostId: "post" };
const ids = (i: number) => ({ remoteContentId: 100 + i, remotePostId: `remote${i}` });
function setup(states: Array<Record<string, unknown>>) {
  f.post = { id: "post", userId: "user", campaignId: "campaign", publishTransport: "SWELLO", status: "SCHEDULED", videoId: "video" };
  f.ledger = new Map(); f.charged = 1.5; f.seq = 0; f.dispatch = true;
  const targets = [{ targetId: "t0", connectedAccountId: "a0", accountMappingId: "m0", remoteAccountId: 1, platform: "INSTAGRAM", facebookCrosspost: true }, { targetId: "t1", connectedAccountId: "a1", accountMappingId: "m1", remoteAccountId: 2, platform: "TIKTOK" }];
  f.targets = targets.map(t => ({ id: t.targetId, connectedAccountId: t.connectedAccountId, status: "SCHEDULED" }));
  f.stamp = { source: { userId: "user", scheduledPostId: "post", campaignId: "campaign", targets }, expectedOperationCount: 2, operationIds: ["s0", "s1"], operationHashes: {}, revision: 1, credit: { accountId: "credit", required: 1.5, charged: 1.5, refunded: 0, billing: buildSwelloBillingAllocation(targets) } };
  f.operations = targets.map((t, i) => {
    const body = { accounts: [t.remoteAccountId] };
    f.stamp.operationHashes[`s${i}`] = hash(body);
    return { id: `s${i}`, action: "SCHEDULE", accountMappingId: t.accountMappingId, remoteAccountId: t.remoteAccountId, revision: 1, version: 1, state: "RECEIPT_CONFIRMED", ...ids(i), firstAttemptAt: new Date(), attemptToken: "token", leaseExpiresAt: null, receiptObservedAt: new Date(), receiptConfirmedAt: new Date(), remoteScheduledFor: null, refusalCode: null, requestBody: body, requestHash: hash(body), authorizationSnapshot: f.stamp, ...states[i] };
  });
}
const REFUSED = { state: "REFUSED", refusalCode: "VIDEO_UNREACHABLE", remoteContentId: null, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null };
beforeEach(() => {
  vi.clearAllMocks();
  f.refund.mockImplementation(async (_tx, input) => { f.ledger.set(input.idempotencyKey, input.credits); return { ok: true, duplicate: false, refundedCredits: input.credits }; });
  f.cancel.mockImplementation(async (contentId: number) => { const op = f.operations.find(row => row.remoteContentId === contentId && row.action === "SCHEDULE"); return { data: { object: "cancellation", content_id: contentId, changed: [{ id: op.remotePostId, platform: op.accountMappingId === "m0" ? "instagram" : "tiktok", status: "cancelled" }], unchanged: [], warnings: [] } }; });
});

describe("B2: cancellation treats refused siblings as already not live", () => {
  it("an all-refused group cancels locally: no DELETE, every share refunded once, post CANCELLED, one CANCEL_CONFIRMED per schedule", async () => {
    setup([REFUSED, REFUSED]);
    expect(await cancelRemoteSwelloPost(scope)).toEqual({ status: "RESULTS", results: [] });
    expect(f.cancel).not.toHaveBeenCalled();
    expect([...f.ledger.entries()]).toEqual([["swello:share:s0", 1], ["swello:share:s1", 0.5]]);
    expect(f.targets.map(t => t.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(f.post.status).toBe("CANCELLED"); expect(f.post.publishTransport).toBe("SWELLO");
    const cancels = f.operations.filter(op => op.action === "CANCEL");
    expect(cancels.map(op => [op.state, op.refusalCode, op.revision])).toEqual([["CANCEL_CONFIRMED", "NOT_LIVE", 1], ["CANCEL_CONFIRMED", "NOT_LIVE", 1]]);
    // A repeat is a no-op: nothing refunded twice, no new rows.
    await cancelRemoteSwelloPost(scope);
    expect(f.refund).toHaveBeenCalledTimes(2); expect(f.operations.filter(op => op.action === "CANCEL")).toHaveLength(2);
  });
  it("a mixed [REFUSED, RECEIPT_CONFIRMED] group retires the refused one and DELETEs only the live one; both shares come back", async () => {
    setup([REFUSED, {}]);
    const result = await cancelRemoteSwelloPost(scope);
    expect(f.cancel).toHaveBeenCalledTimes(1); expect(f.cancel).toHaveBeenCalledWith(101);
    expect(result.results).toEqual([expect.objectContaining({ status: "CANCEL_CONFIRMED" })]);
    expect(refunded()).toBe(1.5);
    expect(f.ledger.get("swello:share:s0")).toBe(1);
    expect(f.post.status).toBe("CANCELLED");
  });
  it("an unclaimed intent sibling is made REFUSED (CANCELLED_BEFORE_SEND) so it can never send, and refunded", async () => {
    setup([{ state: "INTENT", remoteContentId: null, remotePostId: null, firstAttemptAt: null, attemptToken: null, receiptObservedAt: null, receiptConfirmedAt: null }, {}]);
    await cancelRemoteSwelloPost(scope);
    expect(f.operations.find(op => op.id === "s0")).toMatchObject({ state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND" });
    expect(f.ledger.get("swello:share:s0")).toBe(1);
  });
  it("a share already returned by the unposted-group refund is never refunded again", async () => {
    setup([REFUSED, REFUSED]);
    f.ledger.set("swello:share:s0", 1); f.ledger.set("swello:share:s1", 0.5);
    await cancelRemoteSwelloPost(scope);
    expect(f.refund).not.toHaveBeenCalled(); expect(f.post.status).toBe("CANCELLED");
  });
  it("refuses FUNDING_CHANGED instead of guessing when the ledger drifted from the stamp", async () => {
    setup([REFUSED, {}]); f.charged = 2;
    await expect(cancelRemoteSwelloPost(scope)).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(f.refund).not.toHaveBeenCalled();
  });
  it("a group that is only in flight is still GROUP_NOT_CONFIRMED", async () => {
    setup([{ state: "UNKNOWN", remoteContentId: null, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null }, { state: "UNKNOWN", remoteContentId: null, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null }]);
    await expect(cancelRemoteSwelloPost(scope)).rejects.toMatchObject({ reason: "GROUP_NOT_CONFIRMED" });
  });
});

describe("B4: a validated POST receipt is cancellable at once", () => {
  it("RECEIPT_PENDING with remote IDs gets its DELETE and refund", async () => {
    setup([{ state: "RECEIPT_PENDING", receiptConfirmedAt: null }, { state: "RECEIPT_PENDING", receiptConfirmedAt: null }]);
    const result = await cancelRemoteSwelloPost(scope);
    expect(f.cancel).toHaveBeenCalledTimes(2);
    expect(result.results.map(r => r.status)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(refunded()).toBe(1.5); expect(f.post.status).toBe("CANCELLED");
  });
  it("a held (PENDING_APPROVAL) post at Swello is cancellable for the approval deadline", async () => {
    setup([{}, {}]); f.post.status = "PENDING_APPROVAL"; f.targets.forEach(t => { t.status = "PENDING_APPROVAL"; });
    await cancelRemoteSwelloPost(scope);
    expect(f.post.status).toBe("CANCELLED"); expect(refunded()).toBe(1.5);
  });
});

describe("refund of an unposted group", () => {
  it("refunds every refused share once nothing of the group can post", async () => {
    setup([REFUSED, REFUSED]);
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(1.5);
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(0);
    expect(f.refund).toHaveBeenCalledTimes(2);
    expect(f.post.publishTransport).toBe("SWELLO");
  });
  it("finding (2): refunds a refused account's share AT ITS REFUSAL while a sibling stays live, names the account, never twice", async () => {
    setup([REFUSED, {}]);
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(1);
    expect(f.refund).toHaveBeenCalledTimes(1);
    expect(f.refund.mock.calls[0][1]).toMatchObject({ refType: "SCHEDULED_POST", refId: "post", credits: 1, idempotencyKey: "swello:share:s0", memo: "Boosted post: @fixture_instagram on Instagram was not scheduled" });
    expect(tx.postLog.create).toHaveBeenCalledWith({ data: { scheduledPostId: "post", level: "INFO", message: "Boosted posting: 1 credits returned for @fixture_instagram on Instagram, which was not scheduled." } });
    // The live sibling keeps its share; the transport marker is restored.
    expect([...f.ledger.entries()]).toEqual([["swello:share:s0", 1]]);
    expect(f.post.publishTransport).toBe("SWELLO");
    // A second sweep (or a retry) finds the key: nothing again.
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(0);
    expect(f.refund).toHaveBeenCalledTimes(1);
  });
  it("finding (2): refused, refunded at refusal, then the group is cancelled: DELETE only the live one, exact total, no second share refund", async () => {
    setup([REFUSED, {}]);
    await refundUnpostedSwelloGroupInTx(tx as never, "post");
    const result = await cancelRemoteSwelloPost(scope);
    expect(f.cancel).toHaveBeenCalledTimes(1); expect(f.cancel).toHaveBeenCalledWith(101);
    expect(result.results).toEqual([expect.objectContaining({ status: "CANCEL_CONFIRMED" })]);
    expect([...f.ledger.entries()]).toEqual([["swello:share:s0", 1], ["swello:remote-cancel:c1", 0.5]]);
    expect(f.refund.mock.calls.map(call => call[1].memo)).toEqual(["Boosted post: @fixture_instagram on Instagram was not scheduled", "Boosted post: @fixture_tiktok on TikTok cancelled with the posting partner"]);
    expect(refunded()).toBe(1.5); expect(f.post.status).toBe("CANCELLED");
  });
  it("finding (2): a refusal that refunds its share WHILE a cancel is in flight never wedges the cancel (FUNDING_CHANGED)", async () => {
    const UNKNOWN = { state: "UNKNOWN", remoteContentId: null, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null };
    setup([{}, UNKNOWN]);
    const deleteOnce = f.cancel.getMockImplementation()!;
    f.cancel.mockImplementationOnce(async (contentId: number) => {
      // The unknown-schedule sweep settles s1 NOT_RECEIVED between the cancel's
      // first transaction and its finalize: REFUSED, share back at once.
      Object.assign(f.operations.find(op => op.id === "s1"), { state: "REFUSED", refusalCode: "NOT_RECEIVED" });
      expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(0.5);
      return deleteOnce(contentId);
    });
    const result = await cancelRemoteSwelloPost(scope);
    expect(result.results).toEqual([expect.objectContaining({ status: "CANCEL_CONFIRMED" })]);
    expect([...f.ledger.entries()]).toEqual([["swello:share:s1", 0.5], ["swello:remote-cancel:c1", 1]]);
    expect(refunded()).toBe(1.5);
    // A later cancel retires the refused sibling locally and refunds nothing more.
    await cancelRemoteSwelloPost(scope);
    expect(refunded()).toBe(1.5); expect(f.refund).toHaveBeenCalledTimes(2);
    expect(f.post.status).toBe("CANCELLED");
  });
  it("finding (2): refunded at refusal, then the dead group is retired for a reschedule: nothing refunded twice", async () => {
    setup([REFUSED, REFUSED]);
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(1.5);
    expect(await retireDeadSwelloGroupInTx(tx as never, scope)).toEqual({ retired: 2, refundedCredits: 0 });
    expect(f.refund).toHaveBeenCalledTimes(2); expect(refunded()).toBe(1.5);
  });
  it("logs instead of refunding (and never throws) when the ledger drifted", async () => {
    setup([REFUSED, REFUSED]); f.charged = 3;
    expect(await refundUnpostedSwelloGroupInTx(tx as never, "post")).toBe(0);
    expect(tx.postLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ level: "WARN" }) });
  });
});

describe("approval-model helpers", () => {
  it("retireDeadSwelloGroupInTx retires and refunds a dead group but leaves targets to the caller", async () => {
    setup([REFUSED, REFUSED]);
    expect(await retireDeadSwelloGroupInTx(tx as never, scope)).toEqual({ retired: 2, refundedCredits: 1.5 });
    expect(f.targets.map(t => t.status)).toEqual(["SCHEDULED", "SCHEDULED"]);
  });
  it("retireDeadSwelloGroupInTx refuses a group with anything live", async () => {
    setup([REFUSED, {}]);
    await expect(retireDeadSwelloGroupInTx(tx as never, scope)).rejects.toMatchObject({ reason: "INVALID_GROUP" });
  });
  it("cancelSwelloGroupAndRefund cancels a live group at Swello and reports the refund", async () => {
    setup([{}, {}]);
    expect(await cancelSwelloGroupAndRefund(scope)).toEqual({ status: "CANCELLED", refundedCredits: 1.5 });
    expect(f.cancel).toHaveBeenCalledTimes(2);
  });
  it("cancelSwelloGroupAndRefund reports PENDING while a DELETE is unproven, DISABLED with dispatch off", async () => {
    setup([{}, {}]); f.cancel.mockRejectedValue(new Error("timeout"));
    expect(await cancelSwelloGroupAndRefund(scope)).toMatchObject({ status: "PENDING" });
    setup([{}, {}]); f.dispatch = false;
    expect(await cancelSwelloGroupAndRefund(scope)).toEqual({ status: "DISABLED" });
  });
});
