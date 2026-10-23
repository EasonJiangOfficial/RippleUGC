import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ source: null as any, charged: 0.5, frozen: false }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: async () => f.source, SwelloScheduleRefusal: class extends Error {} }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: async () => ({ chargedCredits: f.charged, alreadyRefundedCredits: 0 }) }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "POST" }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
import { validateSwelloScheduleClaimInTx } from "../authorized-claim";
import { canonicalSwelloRequest } from "../operation-journal";
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const now = new Date("2026-09-10T12:00:00Z");
function fixture() {
  const body = { accounts: [287], video_url: "https://example.invalid/video", caption: "caption", scheduled_for: "2026-09-11T12:00:00Z" };
  const stamp = { kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source: { ...f.source, caption: "caption" }, sourceHash: hash({ ...f.source, caption: "caption" }), expectedOperationCount: 1, operationIds: ["op"], operationHashes: { op: hash(body) }, media: { issuedAt: now.toISOString(), expiresAt: new Date(+now + 3_600_000).toISOString(), sourceHash: hash(f.source.video) }, credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 } };
  const op = { id: "op", scheduledPostId: "post", accountMappingId: "mapping", action: "SCHEDULE", revision: 1, state: "CONFIRMATION_REQUIRED", firstAttemptAt: now, attemptToken: "original", version: 2, remoteAccountId: 287, remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: "NEEDS_CONFIRMATION", requestBody: body, requestHash: hash(body), clientReference: "reference", authorizationSnapshot: stamp, confirmationWarningEvidence: { codes: ["duplicate_video"], attemptToken: "original", requestHash: hash(body), version: 2 } };
  const group = [op];
  const tx = { $queryRaw: vi.fn(), swelloOperation: { findUnique: async () => ({ scheduledPostId: "post" }), findMany: async () => group }, scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: "SWELLO" }) }, campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) }, creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ status: f.frozen ? "FROZEN" : "ACTIVE" }) } };
  return { op, group, read: (allow = true, clock = () => now) => validateSwelloScheduleClaimInTx(tx as never, "op", "owner", clock, allow) };
}
beforeEach(() => {
  f.charged = 0.5; f.frozen = false;
  f.source = { kind: "ripple-swello-source-v2", userId: "owner", scheduledPostId: "post", campaignId: "campaign", description: "caption", hashtags: "", scheduledAt: "2026-09-11T12:00:00Z", video: { id: "video" }, targets: [{ targetId: "target", connectedAccountId: "account", accountMappingId: "mapping", remoteAccountId: 287, platform: "INSTAGRAM" }] };
});
it("generic validation still refuses warnings; explicit path validates exact bound evidence", async () => {
  const f = fixture(); await expect(f.read(false)).rejects.toMatchObject({ reason: "INVALID_AUTHORIZATION" });
  expect((await f.read())?.current.id).toBe("op");
});
it.each(["evidence", "source", "funding", "frozen", "cancel", "body"])("confirmation refuses changed %s", async change => {
  const test = fixture();
  if (change === "evidence") test.op.confirmationWarningEvidence.version = 1;
  if (change === "source") f.source = { ...f.source, description: "changed" };
  if (change === "funding") f.charged = 0;
  if (change === "frozen") f.frozen = true;
  if (change === "cancel") test.group.push({ ...test.op, action: "CANCEL" });
  if (change === "body") test.op.requestBody.caption = "changed";
  await expect(test.read()).rejects.toThrow();
});
it("B11: an aged media signature no longer blocks an explicit confirmation (the sender re-signs); a dispatch claim still refuses it", async () => {
  const later = () => new Date(+now + 3_600_000);
  expect((await fixture().read(true, later))?.current.id).toBe("op");
  const intent = fixture();
  Object.assign(intent.op, { state: "INTENT", firstAttemptAt: null, attemptToken: null, refusalCode: null, confirmationWarningEvidence: null });
  await expect(intent.read(false, later)).rejects.toMatchObject({ reason: "MEDIA_EXPIRED" });
});
