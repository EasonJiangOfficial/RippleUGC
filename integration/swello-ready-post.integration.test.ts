import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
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
  vi.restoreAllMocks(); vi.unstubAllEnvs();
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
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });
describe("ready-post coordinator with actual authorization, ledger and dispatcher", () => {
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
    expect(operations).toHaveLength(2); expect(operations.every(op => op.state === "RECEIPT_PENDING")).toBe(true);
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
