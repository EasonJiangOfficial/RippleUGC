import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { buildSwelloBillingAllocation } from "../billing-allocation";
const f = vi.hoisted(() => ({ stamp: {} as any, post: {} as any, targets: [] as any[], operations: [] as any[], refunded: 0, refund: vi.fn() }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: () => f.stamp }));
vi.mock("../remote-edit", () => ({ isSettledSwelloEdit: () => false }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({
  refundableCredits: async () => ({ chargedCredits: f.stamp.credit.charged, alreadyRefundedCredits: f.refunded, refundableCredits: f.stamp.credit.charged - f.refunded }),
  refundCreditsInTx: (...args: unknown[]) => f.refund(...args),
}));
vi.mock("../operation-journal", () => ({ canonicalSwelloRequest: JSON.stringify }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({
  $queryRaw: async () => [],
  scheduledPost: { findUnique: async () => f.post, findUniqueOrThrow: async () => f.post, update: async ({ data }: any) => Object.assign(f.post, data) },
  campaign: { findUnique: async () => ({ userId: "user" }) },
  editRequest: { findMany: async () => [] },
  creditAccount: { findUnique: async () => ({ id: "credit" }) },
  // No skipped-Facebook refunds (K14): changed totals stay drift.
  creditLedgerEntry: { findMany: async () => [] },
  postTarget: { findMany: async () => f.targets, updateMany: async ({ data }: any) => { f.targets.forEach(t => Object.assign(t, data)); }, update: async ({ where, data }: any) => Object.assign(f.targets.find(t => t.id === where.id), data), count: async () => f.targets.filter(t => t.status !== "CANCELLED").length },
  swelloOperation: { findMany: async () => f.operations, update: async ({ where, data }: any) => Object.assign(f.operations.find(t => t.id === where.id), data), create: async ({ data }: any) => { const row = { id: `n${f.operations.length}`, firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, ...data }; f.operations.push(row); return row; } },
  swelloAccountMapping: { findUnique: async ({ where }: any) => { const t = f.stamp.source.targets.find((t: any) => t.accountMappingId === where.id); return { creatorMappingId: "creator", remoteAccountId: t.remoteAccountId, platform: t.platform, connectedAccountId: t.connectedAccountId, creatorMapping: { creatorUserId: "user", campaignId: "campaign" }, connectedAccount: { userId: "user", campaignId: "campaign", platform: t.platform, provider: "PARTNER", providerAccountId: String(t.remoteAccountId) } }; } },
}) } }));
import { cancelPristineSwelloPost, finalizeRemoteSwelloCancellation } from "../remote-cancellation";
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
beforeEach(() => {
  f.post = { id: "post", userId: "user", campaignId: "campaign", publishTransport: "SWELLO", status: "SCHEDULED" };
  f.refunded = 0; f.operations = [];
  const targets = ["INSTAGRAM", "TIKTOK", "YOUTUBE"].map((platform, i) => ({ targetId: String(i), connectedAccountId: String(i), accountMappingId: String(i), remoteAccountId: i + 1, platform, ...(i === 0 ? { facebookCrosspost: true } : {}) }));
  f.targets = targets.map(t => ({ id: t.targetId, connectedAccountId: t.connectedAccountId, status: "SCHEDULED" }));
  f.stamp = { source: { userId: "user", scheduledPostId: "post", campaignId: "campaign", targets }, expectedOperationCount: 3, operationIds: ["s0", "s1", "s2"], operationHashes: {}, revision: 1, credit: { accountId: "credit", required: 2, charged: 2, refunded: 0, billing: buildSwelloBillingAllocation(targets) } };
  targets.forEach((t, i) => {
    const body = { accounts: [t.remoteAccountId] };
    const schedule = { id: `s${i}`, action: "SCHEDULE", accountMappingId: t.accountMappingId, remoteAccountId: t.remoteAccountId, revision: 1, state: "RECEIPT_CONFIRMED", remoteContentId: i + 1, remotePostId: `remote${i}`, firstAttemptAt: new Date(), attemptToken: "token", receiptConfirmedAt: new Date(), requestBody: body, requestHash: hash(body), authorizationSnapshot: f.stamp };
    f.stamp.operationHashes[schedule.id] = schedule.requestHash;
    const cancelBody = { scheduleOperationId: schedule.id, remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, platform: t.platform.toLowerCase() };
    f.operations.push(schedule, { id: `c${i}`, action: "CANCEL", accountMappingId: t.accountMappingId, remoteAccountId: t.remoteAccountId, revision: 1, state: "CANCEL_OBSERVED", remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, requestBody: cancelBody, requestHash: hash(cancelBody), authorizationSnapshot: { kind: "swello-cancel-proof-v1", outcome: "CANCELLED", remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, remoteStatus: "cancelled" } });
  });
  f.refund.mockReset().mockImplementation(async (_tx, input) => { f.refunded += input.credits; return { ok: true, refundedCredits: input.credits }; });
});
const cancel = (id: string) => finalizeRemoteSwelloCancellation({ userId: "user", scheduledPostId: "post" }, id);
it("refunds IG+Facebook together, only proven siblings, with idempotent replay", async () => {
  await cancel("c0"); expect(f.refunded).toBe(1);
  await cancel("c0"); expect(f.refund).toHaveBeenCalledOnce();
  expect(f.post.status).toBe("SCHEDULED");
  await cancel("c2"); expect(f.refunded).toBe(1.5);
  await cancel("c1"); expect(f.refunded).toBe(2); expect(f.post.status).toBe("CANCELLED");
});
it("keeps historical equal half-credit refunds despite saved Facebook consent", async () => {
  f.stamp.credit = { accountId: "credit", required: 1.5, charged: 1.5, refunded: 0 };
  await cancel("c0"); expect(f.refunded).toBe(0.5);
  await cancel("c1"); await cancel("c2"); expect(f.refunded).toBe(1.5);
});
it("does not refund a locked provider result or pretend other targets cancelled", async () => {
  f.operations.find(op => op.id === "c0").authorizationSnapshot.outcome = "LOCKED";
  await cancel("c0"); expect(f.refund).not.toHaveBeenCalled();
  await cancel("c1"); expect(f.refunded).toBe(0.5); expect(f.post.status).toBe("SCHEDULED");
});
it("refuses changed ledger totals before refunding", async () => {
  f.refunded = 0.5;
  await expect(cancel("c0")).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
  expect(f.refund).not.toHaveBeenCalled();
});
it.each([true, false])("pristine cancellation returns exactly the stamped total, new billing=%s", async newBilling => {
  if (!newBilling) f.stamp.credit = { accountId: "credit", required: 1.5, charged: 1.5, refunded: 0 };
  f.operations = f.operations.filter(op => op.action === "SCHEDULE");
  for (const op of f.operations) {
    op.state = "INTENT";
    for (const key of ["firstAttemptAt", "attemptToken", "leaseExpiresAt", "remoteContentId", "remotePostId", "remoteScheduledFor", "remoteStatus", "remoteUrl", "remotePostedAt", "remoteObservedAt", "receiptObservedAt", "receiptConfirmedAt", "refusalCode"]) op[key] = null;
  }
  const result = await cancelPristineSwelloPost({ userId: "user", scheduledPostId: "post" });
  expect(result.refundedCredits).toBe(newBilling ? 2 : 1.5);
  expect(f.refunded).toBe(f.stamp.credit.required);
  expect(f.post.status).toBe("CANCELLED");
  // K13: the intents are retired with it (REFUSED, one NOT_LIVE row each), so the group is dead.
  expect(f.operations.filter(op => op.action === "SCHEDULE").map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "CANCELLED_BEFORE_SEND"], ["REFUSED", "CANCELLED_BEFORE_SEND"], ["REFUSED", "CANCELLED_BEFORE_SEND"]]);
  expect(f.operations.filter(op => op.action === "CANCEL").map(op => [op.state, op.refusalCode])).toEqual([["CANCEL_CONFIRMED", "NOT_LIVE"], ["CANCEL_CONFIRMED", "NOT_LIVE"], ["CANCEL_CONFIRMED", "NOT_LIVE"]]);
});
