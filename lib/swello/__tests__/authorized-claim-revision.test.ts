import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ source: null as any }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: async () => f.source, SwelloScheduleRefusal: class extends Error {} }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: async () => ({ chargedCredits: 0.5, alreadyRefundedCredits: 0 }) }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "POST" }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
import { validateSwelloScheduleClaimInTx } from "../authorized-claim";
import { canonicalSwelloRequest } from "../operation-journal";
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const now = new Date("2026-09-10T12:00:00Z");
function fixture(older: Array<Record<string, unknown>>, videoUrl = "https://example.invalid/video") {
  const body = { accounts: [287], video_url: videoUrl, caption: "caption", scheduled_for: "2026-09-11T12:00:00Z" };
  const stamp = { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 2, source: { ...f.source, caption: "caption" }, sourceHash: hash({ ...f.source, caption: "caption" }), expectedOperationCount: 1, operationIds: ["op2"], operationHashes: { op2: hash(body) }, media: { issuedAt: now.toISOString(), expiresAt: new Date(+now + 3_600_000).toISOString(), sourceHash: hash(f.source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } };
  const op = { id: "op2", scheduledPostId: "post", accountMappingId: "mapping", action: "SCHEDULE", revision: 2, state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, version: 0, remoteAccountId: 287, remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, requestBody: body, requestHash: hash(body), clientReference: "reference", authorizationSnapshot: stamp };
  const all = [...older, op];
  const tx = { $queryRaw: vi.fn(), swelloOperation: { findUnique: async () => ({ scheduledPostId: "post" }), findMany: async () => all }, scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: "SWELLO" }) }, campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) }, creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ status: "ACTIVE" }) } };
  return { all, read: (id = "op2") => validateSwelloScheduleClaimInTx(tx as never, id, "owner", () => now) };
}
const old = (over: Record<string, unknown> = {}) => ({ id: "op1", action: "SCHEDULE", revision: 1, state: "REFUSED", accountMappingId: "mapping", remoteContentId: null, remotePostId: null, requestBody: {}, ...over });
beforeEach(() => {
  f.source = { kind: "ripple-swello-source-v2", userId: "owner", scheduledPostId: "post", campaignId: "campaign", description: "caption", hashtags: "", scheduledAt: "2026-09-11T12:00:00Z", video: { id: "video" }, targets: [{ targetId: "target", connectedAccountId: "account", accountMappingId: "mapping", remoteAccountId: 287, platform: "INSTAGRAM" }] };
});
it("B2: a new revision claims over a dead older revision; the older rows are not part of its group", async () => {
  const test = fixture([old(), { id: "c1", action: "CANCEL", revision: 1, state: "CANCEL_CONFIRMED", accountMappingId: "mapping", requestBody: { scheduleOperationId: "op1" } }]);
  expect((await test.read())?.current.id).toBe("op2");
});
it("a legacy row whose stored body holds a presigned URL still claims (the send re-signs it)", async () => {
  const legacy = fixture([], "https://example.invalid/video?X-Amz-Expires=3600&X-Amz-Signature=expired");
  expect((await legacy.read())?.current.id).toBe("op2");
});
it("B2: a live older revision blocks the new one", async () => {
  await expect(fixture([old({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p" })]).read()).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
  await expect(fixture([old({ state: "UNKNOWN" })]).read()).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
});
it("an older revision's operation can never be claimed again", async () => {
  await expect(fixture([old({ state: "INTENT" })]).read("op1")).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
});
it("a cancel of the live group still stops every sibling", async () => {
  await expect(fixture([{ id: "c2", action: "CANCEL", revision: 2, state: "INTENT", accountMappingId: "mapping", requestBody: { scheduleOperationId: "op2" } }]).read()).rejects.toMatchObject({ reason: "CANCELLATION_REQUESTED" });
});
