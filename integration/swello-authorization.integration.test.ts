import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
// #1754 enforces Swello's live 08:00-02:00 ET posting window on every write and
// send path. These fixtures post at "now + N days", so for six hours a night they
// fell outside it and failed with BOOSTED_OUTSIDE_POSTING_WINDOW. An open window
// keeps this suite about authorization; the window rule is covered by
// boosted-slot-guard.test.ts. It also stops the capabilities read reaching the network.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import * as journal from "@/lib/swello/operation-journal";
import { dispatchSwelloSchedule } from "@/lib/swello/dispatcher";
const db = makeTestPrisma();
const uid = "swello-atomic-creator", admin = "swello-atomic-admin", cid = "swello-atomic-campaign", postId = "swello-atomic-post", videoId = "swello-atomic-video", creatorMapId = "swello-atomic-creator-map";
const input = () => ({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" as const });
const prepare = () => authorizeSwelloSchedule(input());
async function clear() {
  await db.editRequest.deleteMany({ where: { creatorUserId: uid } });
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
  // The kill switch is a GLOBAL singleton row in the shared test database. Tests
  // here engage it; leaving it engaged after afterAll halts credit spend for every
  // later integration file (financial-retry-guards failed only in the full run).
  await db.creditKillSwitch.updateMany({ where: { id: "default" }, data: { engaged: false } });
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
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-atomic.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-atomic-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});

describe("authorized dispatcher claims, real disposable PostgreSQL", () => {
  const dispatch = (operationId: string, fetcher: typeof fetch) => dispatchSwelloSchedule({ operationId, userId: uid }, { fetch: fetcher });
  function provider() {
    return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ data: { object: "schedule", content_id: 10001, video: { url: body.video_url, bytes: 1000, source_url: null }, posts: [{ id: `instagram_${body.accounts[0]}`, platform: "instagram", account: "synthetic", account_id: body.accounts[0], status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }], warnings: [] } }), { status: 200 });
    });
  }
  it("an unstamped generic journal INTENT cannot dispatch", async () => {
    const scheduled = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    const op = await journal.prepareSwelloOperation({ userId: uid, scheduledPostId: postId, accountMappingId: "swello-atomic-8878-map", action: "SCHEDULE", revision: 1, requestBody: { accounts: [8878], caption: "fixture", video_url: "https://storage.example.invalid/owned", scheduled_for: scheduled.scheduledAt.toISOString() } });
    const fetcher = provider(); expect((await dispatch(op.id, fetcher)).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled(); expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: op.id } })).state).toBe("INTENT");
  });
});
afterAll(async () => { await clear(); vi.unstubAllEnvs(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
async function untouched() {
  expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  expect(await balance()).toBe(10);
}
/**
 * BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "turn off boosted
 * posting across the board for everyone, swello is disconinuiign services").
 * `authorizeSwelloSchedule` is the ONLY producer of a funded Swello operation,
 * and it now refuses DISABLED before any read, write or debit, whatever the
 * SWELLO_* env says. Every scenario this file used to hold (atomic target
 * sets, PREMIUM_POST debits and refunds, claim leases, media expiry, trial
 * boundaries) ran downstream of a successful authorization, so it is
 * unreachable and was deleted. The fence below is what replaces them.
 */
describe("Atomic Swello authorization, real disposable PostgreSQL", () => {
  it("is retired: a fully eligible post with dispatch switched ON is refused DISABLED with no signing, writes or debit", async () => {
    vi.mocked(createSignedDownloadUrl).mockClear();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => prepare()));
    for (const r of results) expect(r).toMatchObject({ status: "rejected", reason: { reason: "DISABLED" } });
    expect(createSignedDownloadUrl).not.toHaveBeenCalled();
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: { not: "GRANT" } } })).toBe(0);
    await untouched();
  });
  it("disabled preparation has no signing, writes, or legacy fallback", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.mocked(createSignedDownloadUrl).mockClear();
    await expect(prepare()).rejects.toMatchObject({ reason: "DISABLED" }); expect(createSignedDownloadUrl).not.toHaveBeenCalled(); await untouched();
  });
  it.each(["FACEBOOK", "PFM", "FREE"])("%s cannot become authorized through this IG-only service", async mode => {
    if (mode === "FACEBOOK") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { platform: "FACEBOOK" } });
    if (mode === "PFM") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { provider: "POST_FOR_ME", accessToken: "synthetic" } });
    if (mode === "FREE") await db.user.update({ where: { id: uid }, data: { plan: "FREE" } });
    await expect(prepare()).rejects.toThrow(); await untouched();
  });
});
