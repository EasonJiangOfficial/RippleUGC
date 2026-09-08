import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
const legacy = vi.hoisted(() => ({ queue: vi.fn(), sheet: vi.fn(), reminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: legacy.queue }, enqueuePostReminder: legacy.reminder }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: legacy.sheet }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/email/approval-decision", () => ({ sendApprovalDecisionEmail: vi.fn() }));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
const db = makeTestPrisma();
const uid = "swello-remote-cancel-creator", admin = "swello-remote-cancel-admin", cid = "swello-remote-cancel-campaign", postId = "swello-remote-cancel-post", videoId = "swello-remote-cancel-video", creatorMapId = "swello-remote-cancel-creator-map";
async function clear() {
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: postId } });
  await db.scheduledPost.deleteMany({ where: { id: postId } });
  await db.video.deleteMany({ where: { id: videoId } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: creatorMapId } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: creatorMapId } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
  vi.mocked(createSignedDownloadUrl).mockResolvedValue("https://storage.example.invalid/owned-video?signature=synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Atomic fixture", fulfilment: "BOOSTED", defaultHashtags: "#campaign" } });
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 8877, verifiedByUserId: admin } });
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-remote-cancel.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-remote-cancel-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});


import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { cancelRemoteSwelloPost, finalizeRemoteSwelloCancellation } from "@/lib/swello/remote-cancellation";
import * as refunds from "@/lib/credits/refund";
async function accepted() {
  await authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
  const operations = await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } });
  for (const [index, op] of operations.entries()) await db.swelloOperation.update({ where: { id: op.id }, data: { state: "RECEIPT_CONFIRMED", remoteContentId: 9100 + index, remotePostId: `instagram_${9100 + index}`, firstAttemptAt: new Date(), attemptToken: `synthetic-${index}`, receiptConfirmedAt: new Date() } });
}
function response(contentId: number, outcome = "cancelled") {
  const row = { id: `instagram_${contentId}`, platform: "instagram", status: outcome };
  return new Response(JSON.stringify({ data: { object: "cancellation", content_id: contentId, changed: outcome === "cancelled" ? [row] : [], unchanged: outcome === "cancelled" ? [] : [{ ...row, reason: "synthetic unchanged" }], warnings: [] } }), { status: 200 });
}
function provider(outcome: (id: number) => string = () => "cancelled") {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    expect(init?.method).toBe("DELETE");
    const id = Number(String(url).split("/").at(-1));
    return response(id, outcome(id));
  });
}
const cancel = (fetcher: typeof fetch, userId = uid) => cancelRemoteSwelloPost({ userId, scheduledPostId: postId }, { fetch: fetcher });
async function balance() { return (await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber(); }
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });
describe("remote cancellation with real journal and bounded refunds", () => {
  it("switch off after first response finalizes proof but never claims or sends sibling", async () => {
    await accepted();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
      return response(Number(String(url).split("/").at(-1)));
    });
    expect((await cancel(fetcher)).status).toBe("DISABLED");
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(1);
  });
  it("migration preserves schedule states but rejects cross-action cancellation states", async () => {
    await accepted();
    const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId } });
    await expect(db.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_CONFIRMED" } })).rejects.toThrow();
    await expect(db.swelloOperation.update({ where: { id: op.id }, data: { action: "BOGUS" } })).rejects.toThrow();
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: op.id } })).state).toBe("RECEIPT_CONFIRMED");
  });
  it("wrong remote identity is unknown, never a local cancellation", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response(9999));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(0);
  });
  it("stale local publication blocks refund even after a valid remote cancellation", async () => {
    await accepted();
    const target = await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: postId } });
    await db.postTarget.update({ where: { id: target.id }, data: { publishedAt: new Date() } });
    await expect(cancel(provider())).rejects.toMatchObject({ reason: "TARGET_CHANGED" });
    expect(await balance()).toBe(9);
  });
  it("unrelated ledger changes prevent refund and keep durable proof for repair", async () => {
    await accepted();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "REFUND", amountCredits: 0.5, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: "synthetic-old-refund" }));
    await expect(cancel(provider())).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(await balance()).toBe(9.5);
  });
  it("requires a fully confirmed original group and the correct tenant", async () => {
    const fetcher = provider();
    await authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
    await expect(cancel(fetcher)).rejects.toMatchObject({ reason: "GROUP_NOT_CONFIRMED" });
    await expect(cancel(fetcher, admin)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
  });
  it("concurrent cancellation sends each DELETE once and refunds exactly once", async () => {
    await accepted(); const fetcher = provider();
    await Promise.all([cancel(fetcher), cancel(fetcher)]);
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(2);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO" });
  });
  it.each(["posted", "in progress"])("preserves unchanged %s target and refunds only its cancelled sibling", async status => {
    await accepted(); const fetcher = provider(id => id === 9100 ? "cancelled" : status);
    await cancel(fetcher);
    expect(await balance()).toBe(9.5);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(1);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
  });
  it("allows cancellation after campaign and account deactivation", async () => {
    await accepted();
    await db.campaign.update({ where: { id: cid }, data: { archivedAt: new Date(), fulfilment: "NORMAL" } });
    await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: creatorMapId }, data: { schedulable: false } });
    await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } });
    await db.connectedAccount.updateMany({ where: { userId: uid }, data: { disconnectedAt: new Date() } });
    await cancel(provider()); expect(await balance()).toBe(10);
  });
  it.each(["campaign", "account", "mapping"])("refuses fresh %s tenant rebinding before HTTP", async kind => {
    await accepted(); const fetcher = provider();
    if (kind === "campaign") await db.campaign.update({ where: { id: cid }, data: { userId: admin } });
    if (kind === "account") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { userId: admin } });
    if (kind === "mapping") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { creatorUserId: admin } });
    await expect(cancel(fetcher)).rejects.toThrow(); expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
    // Restore ownership solely for fixture cleanup.
    if (kind === "account") await db.connectedAccount.updateMany({ where: { campaignId: cid }, data: { userId: uid } });
  });
  it("423 locked is a known rejection without refund or retry", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ error: { code: "locked", message: "synthetic" } }), { status: 423 }));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_LOCKED" } })).toBe(2);
  });
  it("timeout stays unknown and never retries or refunds", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic lost response"));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_UNKNOWN" } })).toBe(2);
  });
  it("durable proof survives refund failure and retries local finalization only", async () => {
    await accepted(); const fetcher = provider();
    const original = refunds.refundCreditsInTx;
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementationOnce(async () => {
      expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe("SWELLO");
      throw new Error("synthetic refund persistence failure");
    }).mockImplementation(original);
    await expect(cancel(fetcher)).rejects.toThrow("synthetic refund persistence failure");
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_OBSERVED" } })).toBe(1);
    expect(await balance()).toBe(9);
    const proof = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, state: "CANCEL_OBSERVED" } });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", "");
    await expect(finalizeRemoteSwelloCancellation({ userId: admin, scheduledPostId: postId }, proof.id)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, "wrong-operation")).rejects.toMatchObject({ reason: "INVALID_GROUP" });
    await finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, proof.id);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
  });
});
