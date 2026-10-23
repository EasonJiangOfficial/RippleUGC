import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
const legacy = vi.hoisted(() => ({ queue: vi.fn(), sheet: vi.fn(), reminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: legacy.queue }, enqueuePostReminder: legacy.reminder }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: legacy.sheet }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/email/approval-decision", () => ({ sendApprovalDecisionEmail: vi.fn() }));
// The dispatcher reads GET /v1/capabilities before each claim (#1754). Unmocked,
// that read goes through the stubbed fetch (one extra call) or the real network,
// and the fixture's now+24h slot falls outside the live 08:00-02:00 ET window for
// six hours a day. The window itself is covered by boosted-slot-guard.test.ts.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
const db = makeTestPrisma();
const uid = "swello-ready-creator", admin = "swello-ready-admin", cid = "swello-ready-campaign", postId = "swello-ready-post", videoId = "swello-ready-video", creatorMapId = "swello-ready-creator-map";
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
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-ready.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-ready-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});


import { submitReadySwelloPost } from "@/lib/swello/ready-post";
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { handleApprovalDecision } from "@/lib/messaging";
import { cancelPendingSwelloPost } from "@/lib/swello/cancel-pending";
import * as refunds from "@/lib/credits/refund";
import { selectSwelloTransportInTx, SWELLO_PENDING_TRANSPORT } from "@/lib/swello/transport-selection";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { debitCreditsInTx } from "@/lib/credits/debit";
import { scheduledPostChargeKey } from "@/lib/scheduling/hooks";
import * as journal from "@/lib/swello/operation-journal";
const send = (fetcher: typeof fetch, userId = uid) => submitReadySwelloPost({ userId, scheduledPostId: postId }, { fetch: fetcher });
async function balance() { return (await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber(); }
function provider() {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ data: {
      object: "schedule", content_id: 10001 + body.accounts[0],
      video: { url: body.video_url, bytes: 1000, source_url: null },
      posts: [{ id: `instagram_${body.accounts[0]}`, platform: "instagram", account: "synthetic", account_id: body.accounts[0], status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }],
      warnings: [],
    } }), { status: 200 });
  });
}
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("ready-post coordinator with actual authorization, ledger and dispatcher", () => {
  const select = () => db.$transaction(tx => selectSwelloTransportInTx(tx, { userId: uid, scheduledPostId: postId }));
  const enqueue = async () => enqueueScheduledPublish({
    postId, scheduledAt: (await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).scheduledAt,
    intent: { origin: "CREATOR_API", userId: uid, campaignId: cid, hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, plan: "PRO" },
  });
  it("cancels selected unattempted work and refunds exactly once", async () => {
    await db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
    await select();
    const cancel = () => cancelPendingSwelloPost({ userId: uid, scheduledPostId: postId });
    expect(await cancel()).toEqual({ status: "CANCELLED", duplicate: false, refundedCredits: 1 });
    expect(await cancel()).toEqual({ status: "CANCELLED", duplicate: true, refundedCredits: 0 });
    expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(1);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ status: "CANCELLED", publishTransport: SWELLO_PENDING_TRANSPORT });
  });
  it("refund failure rolls cancellation and private transport clearing back", async () => {
    await select();
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementation(async () => {
      expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ status: "SCHEDULED", publishTransport: SWELLO_PENDING_TRANSPORT });
      throw new Error("synthetic refund failure");
    });
    await expect(cancelPendingSwelloPost({ userId: uid, scheduledPostId: postId })).rejects.toThrow("synthetic refund failure");
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ status: "SCHEDULED", publishTransport: SWELLO_PENDING_TRANSPORT });
  });
  it("authorizer racing cancellation cannot produce cancelled funded operations", async () => {
    await select();
    const outcomes = await Promise.allSettled([
      authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" }),
      cancelPendingSwelloPost({ userId: uid, scheduledPostId: postId }),
    ]);
    expect(outcomes).toHaveLength(2);
    const post = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    const count = await db.swelloOperation.count({ where: { scheduledPostId: postId } });
    if (post.status === "CANCELLED") { expect(count).toBe(0); expect(await balance()).toBe(10); }
    else { expect(post.publishTransport).toBe("SWELLO"); expect(count).toBe(2); expect(await balance()).toBe(9); }
  });
  it("refuses wrong tenant and a live editor job", async () => {
    await select();
    expect(await cancelPendingSwelloPost({ userId: admin, scheduledPostId: postId })).toMatchObject({ status: "BLOCKED", reason: "NOT_FOUND" });
    await db.scheduledPost.update({ where: { id: postId }, data: { editClaimDueAt: new Date() } });
    expect(await cancelPendingSwelloPost({ userId: uid, scheduledPostId: postId })).toMatchObject({ status: "BLOCKED", reason: "EDITOR_ACTIVE" });
  });
  it.each(["dispatch off", "key absent", "mapping lost"])("explicit TikTok approval holds without debit when %s", async disabled => {
    const accountId = "swello-ready-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "TIKTOK" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "TIKTOK" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { status: "PENDING_APPROVAL" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { status: "PENDING_APPROVAL" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: true } });
    if (disabled === "mapping lost") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } });
    else vi.stubEnv(disabled === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", disabled === "dispatch off" ? "false" : "");
    const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    const result = await handleApprovalDecision(postId, null, "APPROVED", admin, "Fixture admin");
    expect(result.success).toBe(true);
    expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
    expect(fetcher).not.toHaveBeenCalled();
    for (const effect of Object.values(legacy)) expect(effect).not.toHaveBeenCalled();
  });
  it("concurrent approvals commit one funded selected group, not legacy transport", async () => {
    await db.scheduledPost.update({ where: { id: postId }, data: { status: "PENDING_APPROVAL" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { status: "PENDING_APPROVAL" } });
    const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    const approve = () => handleApprovalDecision(postId, null, "APPROVED", admin, "Fixture admin");
    const results = await Promise.all([approve(), approve()]);
    expect(results.filter(result => result.success)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    const row = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(row.publishTransport).toBe("SWELLO"); expect(row.publishJobId).toBeNull(); expect(row.publishHandoff).toBeNull();
    for (const effect of Object.values(legacy)) expect(effect).not.toHaveBeenCalled();
  });
  it.each(["legacy", "swello"])("serializes %s-first transport claims without crossover", async (first) => {
    let release!: () => void;
    let entered!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const claimed = new Promise<void>(resolve => { entered = resolve; });
    const legacyClaim = (tx: typeof db) => tx.scheduledPost.updateMany({ where: { id: postId, publishTransport: null }, data: { publishJobId: "synthetic-legacy-job" } });
    const winner = db.$transaction(async tx => {
      const result = first === "legacy"
        ? (await legacyClaim(tx as typeof db)).count === 1
        : await selectSwelloTransportInTx(tx, { userId: uid, scheduledPostId: postId });
      entered(); await barrier; return result;
    });
    await claimed;
    const loser = first === "legacy" ? select() : legacyClaim(appDb as typeof db).then(result => result.count === 1);
    release();
    expect(await winner).toBe(true);
    expect(await loser).toBe(false);
    const row = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(row.publishTransport).toBe(first === "legacy" ? null : SWELLO_PENDING_TRANSPORT);
    expect(row.publishJobId).toBe(first === "legacy" ? "synthetic-legacy-job" : null);
  });
  it("actual enqueue selects mapped targets, dispatches and never touches legacy delivery", async () => {
    const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    expect(await enqueue()).toMatchObject({ destination: "SWELLO", jobId: null, swello: { status: "RECEIPT_PENDING" } });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    for (const effect of Object.values(legacy)) expect(effect).not.toHaveBeenCalled();
  });
  it("reuses an existing creation debit without charging twice", async () => {
    await db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
    vi.stubGlobal("fetch", provider());
    expect((await enqueue()).destination).toBe("SWELLO"); expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  });
  it("failed authorization retains durable selection and disabling cannot fall back", async () => {
    expect(await select()).toBe(true);
    await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    await expect(authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" })).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    expect(await enqueue()).toMatchObject({ destination: "SWELLO", swello: { status: "DISABLED" } });
    for (const effect of Object.values(legacy)) expect(effect).not.toHaveBeenCalled();
  });
  it("an ordinary-rail account set is not selected by the Swello rollout", async () => {
    await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: creatorMapId } });
    await db.scheduledPost.update({ where: { id: postId }, data: { premiumRail: false } });
    expect(await select()).toBe(false);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  });
  it("mid-authorization failure exposes no temporary NULL or debit and rolls back to selection", async () => {
    await select();
    vi.spyOn(journal, "prepareSwelloOperationInTx").mockImplementationOnce(async () => {
      // Separate connection observes only the committed selection, never the
      // temporary NULL used by the internal credit transaction or its debit.
      expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
      expect(await balance()).toBe(10);
      throw new Error("synthetic mid-group failure");
    });
    await expect(authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" })).rejects.toThrow("synthetic mid-group");
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
    expect(await balance()).toBe(10); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  });
  it("disabled leaves balance, transport and journal untouched", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const fetcher = provider(); expect(await send(fetcher)).toEqual({ status: "DISABLED" });
    expect(await balance()).toBe(10); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("concurrent requests debit once and send each target once; replay never resends", async () => {
    const fetcher = provider();
    await Promise.all([send(fetcher), send(fetcher), send(fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await balance()).toBe(9);
    const operations = await db.swelloOperation.findMany({ where: { scheduledPostId: postId } });
    // B4 (1ac9da9bf): each validated POST receipt is confirmed at once.
    expect(operations).toHaveLength(2); expect(operations.every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
    expect(new Set(fetcher.mock.calls.map(call => new Headers(call[1]?.headers).get("Idempotency-Key"))).size).toBe(2);
    expect(await send(fetcher)).toEqual({ status: "BLOCKED", reason: "PRIOR_OPERATION" });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
  });
  it("the debit and complete intent set are committed BEFORE provider acceptance, outside locks", async () => {
    const normal = provider();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(await balance()).toBe(9);
      expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(2);
      await db.$transaction(async tx => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '500ms'");
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
      });
      return normal(url, init);
    });
    expect((await send(fetcher)).status).toBe("RECEIPT_PENDING");
  });
  it("lost HTTP responses retain one charge and immutable uncertain intents without retries", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic timeout"));
    expect((await send(fetcher)).status).toBe("PENDING_CONFIRMATION");
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    const before = await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } });
    expect(before.every(op => op.state === "UNKNOWN")).toBe(true);
    await send(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } })).toEqual(before);
  });
  it("unsupported settings and wrong tenant cannot debit or send", async () => {
    const fetcher = provider();
    expect(await send(fetcher, admin)).toEqual({ status: "BLOCKED", reason: "SOURCE_CHANGED" });
    await db.scheduledPost.update({ where: { id: postId }, data: { firstComment: "must not be silently dropped" } });
    expect(await send(fetcher)).toEqual({ status: "BLOCKED", reason: "UNSUPPORTED_SETTINGS" });
    expect(await balance()).toBe(10); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
