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
import { cancelPendingSwelloPost } from "@/lib/swello/cancel-pending";
import { selectSwelloTransportInTx, SWELLO_PENDING_TRANSPORT } from "@/lib/swello/transport-selection";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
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
  it("an ordinary-rail account set is not selected by the Swello rollout", async () => {
    await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: creatorMapId } });
    await db.scheduledPost.update({ where: { id: postId }, data: { premiumRail: false } });
    expect(await select()).toBe(false);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  });
  // BOOSTED POSTING HAS ENDED (#1834). Every funded send this file used to
  // prove (one debit per group, one POST per target, receipts, lost
  // responses, refunds on cancel) ran through authorizeSwelloSchedule, which
  // now refuses DISABLED whatever SWELLO_* says. With dispatch switched ON a
  // selected post still sends nothing, debits nothing and writes no journal.
  it("retired: with dispatch ON, concurrent sends of a selected post debit nothing, write no journal and never reach Swello", async () => {
    await select();
    const fetcher = provider();
    const results = await Promise.all([send(fetcher), send(fetcher), send(fetcher)]);
    for (const r of results) expect(r).toEqual({ status: "BLOCKED", reason: "DISABLED" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await balance()).toBe(10);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: { not: "GRANT" } } })).toBe(0);
    expect(legacy.queue).not.toHaveBeenCalled(); expect(legacy.sheet).not.toHaveBeenCalled();
  });
  it("disabled leaves balance, transport and journal untouched", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const fetcher = provider(); expect(await send(fetcher)).toEqual({ status: "DISABLED" });
    expect(await balance()).toBe(10); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
