import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ source: null as any, funding: { chargedCredits: 1, alreadyRefundedCredits: 0 }, ledger: [] as Array<{ idempotencyKey: string; amountCredits: { toNumber: () => number } }> }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: async () => f.source, SwelloScheduleRefusal: class extends Error {} }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: async () => f.funding }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "POST" }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
import { validateSwelloScheduleClaimInTx } from "../authorized-claim";
import { buildAuthorizedSwelloScheduleBody } from "../authorization";
import { buildSwelloBillingAllocation } from "../billing-allocation";
import { canonicalSwelloRequest } from "../operation-journal";
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const now = new Date("2026-09-10T12:00:00Z");
const VIDEO = "https://example.invalid/video";

/** IG trial reel (refused: by Swello, or locally) + TikTok intent, one paid group. */
function fixture(ig: { refusalCode: string; attempted: boolean; refusedLocally?: boolean }) {
  const igTarget = { targetId: "t-ig", connectedAccountId: "a-ig", accountMappingId: "m-ig", remoteAccountId: 749, platform: "INSTAGRAM", trialReel: true, ...(ig.refusedLocally ? { trialReelRefused: true } : {}) };
  const ttTarget = { targetId: "t-tt", connectedAccountId: "a-tt", accountMappingId: "m-tt", remoteAccountId: 750, platform: "TIKTOK", swelloUseAccountDefaults: true };
  f.source = { kind: "ripple-swello-source-v2", userId: "owner", scheduledPostId: "post", campaignId: "campaign", description: "caption", hashtags: "", scheduledAt: "2026-09-11T12:00:00Z", video: { id: "video" }, targets: [igTarget, ttTarget] };
  const full = { ...f.source, caption: "caption" };
  const billing = buildSwelloBillingAllocation(f.source.targets);
  const required = Object.values(billing.targetCredits).reduce((a, b) => a + b, 0);
  const bodies = { ig: buildAuthorizedSwelloScheduleBody(full, igTarget as never, VIDEO), tt: buildAuthorizedSwelloScheduleBody(full, ttTarget as never, VIDEO) };
  const stamp = { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source: full, sourceHash: hash(full), expectedOperationCount: 2, operationIds: ["op-ig", "op-tt"], operationHashes: { "op-ig": hash(bodies.ig), "op-tt": hash(bodies.tt) }, media: { issuedAt: now.toISOString(), expiresAt: new Date(+now + 3_600_000).toISOString(), sourceHash: hash(f.source.video) }, credit: { accountId: "credit", required, charged: required, refunded: 0, billing } };
  const op = (id: string, mapping: string, remote: number, body: unknown, over: Record<string, unknown>) => ({ id, scheduledPostId: "post", accountMappingId: mapping, action: "SCHEDULE", revision: 1, state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, version: 0, remoteAccountId: remote, remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, requestBody: body, requestHash: hash(body), clientReference: `ref-${id}`, authorizationSnapshot: stamp, ...over });
  const all = [
    op("op-ig", "m-ig", 749, bodies.ig, { state: "REFUSED", refusalCode: ig.refusalCode, ...(ig.attempted ? { firstAttemptAt: now, attemptToken: "lease" } : {}) }),
    op("op-tt", "m-tt", 750, bodies.tt, {}),
  ];
  f.funding = { chargedCredits: required, alreadyRefundedCredits: 0 };
  f.ledger = [];
  const tx = {
    $queryRaw: vi.fn(),
    swelloOperation: { findUnique: async () => ({ scheduledPostId: "post" }), findMany: async () => all },
    scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: "SWELLO" }) },
    campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) },
    creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ status: "ACTIVE" }) },
    creditLedgerEntry: { findMany: async ({ where }: { where: { idempotencyKey: { in: string[] } } }) => f.ledger.filter(row => where.idempotencyKey.in.includes(row.idempotencyKey)) },
  };
  /** The refused share came back (refuseSwelloScheduleInTx), under `key`. */
  const refund = (credits: number, key = "swello:share:op-ig") => { f.funding = { ...f.funding, alreadyRefundedCredits: credits }; f.ledger.push({ idempotencyKey: key, amountCredits: { toNumber: () => credits } }); };
  return { refund, read: (id = "op-tt") => validateSwelloScheduleClaimInTx(tx as never, id, "owner", () => now) };
}
beforeEach(() => vi.clearAllMocks());

it.each(["TRIAL_REEL_DAILY_CAP", "TRIAL_REEL_NOT_ELIGIBLE"])("D6: after Swello refused the trial reel (%s) and its share came back, TikTok still claims", async refusalCode => {
  const t = fixture({ refusalCode, attempted: true });
  t.refund(0.5);
  expect((await t.read())?.current.id).toBe("op-tt");
});
it("D5: a trial reel refused before the send (never attempted, priced 0) never blocks TikTok", async () => {
  const t = fixture({ refusalCode: "TRIAL_REEL_NOT_ELIGIBLE", attempted: false, refusedLocally: true });
  expect((await t.read())?.current.id).toBe("op-tt");
});
it("the refused trial reel itself can never be claimed", async () => {
  await expect(fixture({ refusalCode: "TRIAL_REEL_DAILY_CAP", attempted: true }).read("op-ig")).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
});
it("any other refusal still strands the sibling (unchanged)", async () => {
  const t = fixture({ refusalCode: "BOOSTED_POSTS_TOO_CLOSE", attempted: true });
  t.refund(0.5);
  await expect(t.read()).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
});
it("a refund that is not the refused share is still drift", async () => {
  const t = fixture({ refusalCode: "TRIAL_REEL_DAILY_CAP", attempted: true });
  t.refund(0.5, "some-other-refund");
  await expect(t.read()).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
});
