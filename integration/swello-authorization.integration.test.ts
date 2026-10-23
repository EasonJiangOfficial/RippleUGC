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
import { debitCreditsInTx } from "@/lib/credits/debit";
import { refundCreditsInTx } from "@/lib/credits/refund";
import { scheduledPostChargeKey, reconcilePremiumPostCharge } from "@/lib/scheduling/hooks";
import { acquireCreditAccountLock } from "@/lib/credits/tx";
import { syncVerifiedSwelloAccounts } from "@/lib/swello/account-mapping";
import * as journal from "@/lib/swello/operation-journal";
import { dispatchSwelloSchedule } from "@/lib/swello/dispatcher";
import { syncReviewLinkForPost } from "@/lib/review-link/auto-mint";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
import { BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
const db = makeTestPrisma();
const uid = "swello-atomic-creator", admin = "swello-atomic-admin", cid = "swello-atomic-campaign", postId = "swello-atomic-post", videoId = "swello-atomic-video", creatorMapId = "swello-atomic-creator-map";
const input = () => ({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" as const });
const prepare = () => authorizeSwelloSchedule(input());
it.each(["consent", "linked", "mapping"])("Facebook crosspost authorization blocks a stale %s before claim", async changed => {
  const accountId = "swello-atomic-8878";
  await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { facebookLinked: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { igFacebookCrosspost: true, igTrialReelType: "manual" } });
  const authorized = await prepare();
  const operation = await db.swelloOperation.findFirstOrThrow({ where: { id: { in: authorized.operationIds }, accountMappingId: `${accountId}-map` } });
  expect(operation.requestBody).toMatchObject({ facebook_crosspost: true, accounts: [8878] });
  const other = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, id: { not: operation.id } } });
  // The other target was NULL: it followed the deal (ON) at authorization, but its Page is not linked.
  expect(other.requestBody).toMatchObject({ facebook_crosspost: false });
  if (changed === "consent") await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { igFacebookCrosspost: false } });
  else if (changed === "linked") await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { facebookLinked: false } });
  else await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } });
  await expect(claimAuthorizedSwelloSchedule(operation.id, uid)).rejects.toBeTruthy();
  expect(await db.swelloOperation.findUnique({ where: { id: operation.id } })).toMatchObject({ state: "INTENT", firstAttemptAt: null });
});
it("a NULL Instagram target follows the deal: stamped at authorization, billed as sent, and a later deal toggle leaves the claim valid", async () => {
  const linked = "swello-atomic-8878", unlinked = "swello-atomic-8879";
  await db.campaign.update({ where: { id: cid }, data: { boostedFacebookCrosspost: true } });
  await db.swelloAccountMapping.update({ where: { id: `${linked}-map` }, data: { facebookLinked: true } });
  expect(await db.postTarget.count({ where: { scheduledPostId: postId, igFacebookCrosspost: { not: null } } })).toBe(0);
  const authorized = await prepare();
  const crosspost = async (connectedAccountId: string) => (await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: postId, connectedAccountId } })).igFacebookCrosspost;
  expect(await crosspost(linked)).toBe(true);
  expect(await crosspost(unlinked)).toBe(false);
  const operation = await db.swelloOperation.findFirstOrThrow({ where: { id: { in: authorized.operationIds }, accountMappingId: `${linked}-map` } });
  expect(operation.requestBody).toMatchObject({ accounts: [8878], facebook_crosspost: true });
  // Instagram + Facebook (2 platforms) + Instagram only (1 platform) = 1.5 credits.
  expect(await balance()).toBe(8.5);
  // The deal flips after the money moved: the stamped boolean is the post's, so nothing re-reads the deal.
  await db.campaign.update({ where: { id: cid }, data: { boostedFacebookCrosspost: false } });
  expect((await prepare()).replayed).toBe(true);
  expect(await claimAuthorizedSwelloSchedule(operation.id, uid)).toBeTruthy();
  expect(await crosspost(linked)).toBe(true);
  expect(await balance()).toBe(8.5);
});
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
  it.each([null, "https://www.tiktok.com/music/changed-9876543210"])("changed TikTok sound %s refuses the old paid claim", async changed => {
    const accountId = "swello-atomic-8878";
    const sound = "https://www.tiktok.com/music/synthetic-1234567890";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "TIKTOK" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "TIKTOK" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: true, tiktokSoundUrl: sound } });
    const result = await prepare();
    const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, accountMappingId: `${accountId}-map` } });
    expect(op.requestBody).toMatchObject({ sound_url: sound });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { tiktokSoundUrl: changed } });
    await expect(claimAuthorizedSwelloSchedule(result.operationIds[0], uid)).rejects.toMatchObject({ reason: "SOURCE_CHANGED" });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "INTENT" } })).toBe(2);
    expect(await balance()).toBe(9);
  });
  it("TikTok explicit account defaults authorize one racing send lease", async () => {
    const accountId = "swello-atomic-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "TIKTOK" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "TIKTOK" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: true, tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: false, tiktokAllowDuet: true } });
    const result = await prepare();
    const op = await db.swelloOperation.findFirstOrThrow({ where: { id: { in: result.operationIds }, accountMappingId: `${accountId}-map` } });
    expect(JSON.stringify(op.authorizationSnapshot)).toContain('"swelloUseAccountDefaults":true');
    expect(op.requestBody).not.toHaveProperty("swelloUseAccountDefaults");
    expect(op.requestBody).not.toHaveProperty("tiktokAllowComment");
    const claims = await Promise.all([claimAuthorizedSwelloSchedule(op.id, uid), claimAuthorizedSwelloSchedule(op.id, uid)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(await balance());
    expect(await balance()).toBe(9);
  });
  it.each([false, null])("TikTok consent revoked to %s prevents a lease", async revoked => {
    const accountId = "swello-atomic-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "TIKTOK" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "TIKTOK" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: true } });
    const result = await prepare();
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: revoked } });
    await expect(claimAuthorizedSwelloSchedule(result.operationIds[0], uid)).rejects.toMatchObject({ reason: "SOURCE_CHANGED" });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "INTENT" } })).toBe(2);
    expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(await balance());
  });
  it.each(["consent", "title", "mapping"])("explicit YouTube authorization refuses stale %s at claim", async changed => {
    const accountId = "swello-atomic-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "YOUTUBE" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "YOUTUBE" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { swelloUseAccountDefaults: true, youtubeTitle: "Explicit title", youtubePrivacy: "private", youtubeCategoryId: "22", youtubeMadeForKids: false } });
    const result = await prepare();
    if (changed === "mapping") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } });
    else await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: changed === "consent" ? { swelloUseAccountDefaults: false } : { youtubeTitle: "Changed title" } });
    await expect(claimAuthorizedSwelloSchedule(result.operationIds[0], uid)).rejects.toBeTruthy();
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "INTENT" } })).toBe(2);
    expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(await balance());
  });
  it("a YouTube title survives authorization and two racing claims grant one lease", async () => {
    const accountId = "swello-atomic-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "YOUTUBE" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "YOUTUBE" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { youtubeTitle: "Chosen title", youtubePrivacy: "public", youtubeMadeForKids: false } });
    const result = await prepare();
    const operations = await db.swelloOperation.findMany({ where: { id: { in: result.operationIds } } });
    const youtube = operations.find(op => op.accountMappingId === `${accountId}-map`)!;
    expect(youtube.requestBody).toMatchObject({ title: "Chosen title", accounts: [8878] });
    expect(operations.find(op => op.id !== youtube.id)!.requestBody).not.toHaveProperty("title");
    const claims = await Promise.all([claimAuthorizedSwelloSchedule(youtube.id, uid), claimAuthorizedSwelloSchedule(youtube.id, uid)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)).toMatchObject({ state: "ATTEMPTING", requestBody: { title: "Chosen title" } });
    expect(await balance()).toBe(9);
    expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(await balance());
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(2);
  });
  it("a YouTube title changed after authorization prevents a send lease", async () => {
    const accountId = "swello-atomic-8878";
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "YOUTUBE" } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { platform: "YOUTUBE" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { youtubeTitle: "Original" } });
    const result = await prepare();
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { youtubeTitle: "Changed" } });
    await expect(claimAuthorizedSwelloSchedule(result.operationIds[0], uid)).rejects.toMatchObject({ reason: "SOURCE_CHANGED" });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "INTENT" } })).toBe(2);
    expect(await balance()).toBe(9);
    expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(await balance());
  });
  const dispatch = (operationId: string, fetcher: typeof fetch) => dispatchSwelloSchedule({ operationId, userId: uid }, { fetch: fetcher });
  function provider() {
    return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ data: { object: "schedule", content_id: 10001, video: { url: body.video_url, bytes: 1000, source_url: null }, posts: [{ id: `instagram_${body.accounts[0]}`, platform: "instagram", account: "synthetic", account_id: body.accounts[0], status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }], warnings: [] } }), { status: 200 });
    });
  }
  it.each([false,true])("dispatches explicit Facebook=%s through exactly one authorized Instagram operation", async facebookCrosspost => {
    const accountId = "swello-atomic-8878";
    await db.postTarget.deleteMany({ where: { scheduledPostId: postId, connectedAccountId: { not: accountId } } });
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { facebookLinked: true } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { igFacebookCrosspost: facebookCrosspost, igTrialReelType: "manual" } });
    const result = await prepare(); const fetcher = provider();
    expect(result.operationIds).toHaveLength(1);
    const outcomes = await Promise.all([dispatch(result.operationIds[0], fetcher), dispatch(result.operationIds[0], fetcher)]);
    expect(outcomes.map(o => o.status).sort()).toEqual(["RECEIPT_PENDING", "SKIPPED"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ accounts: [8878], facebook_crosspost: facebookCrosspost });
    expect(await balance()).toBe(facebookCrosspost ? 9 : 9.5);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  });
  it("review-link mint changes metadata without invalidating the publishing authorization", async () => {
    const result = await prepare();
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    const minted = await syncReviewLinkForPost(postId);
    expect(minted.outcome).toBe("MINTED");
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(after.reviewPublicId).toBeTruthy();
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect((await prepare()).replayed).toBe(true);
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("RECEIPT_PENDING");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(9);
  });
  // Owner, 2026-10-13 (#1779): the Editing column is a label like any other, so
  // a drag into Editing must not revoke the paid intent either.
  it.each(["FEEDBACK", "EDITING"] as const)("review-link rotation, planner order and a %s board move preserve authority", async creativePhase => {
    const result = await prepare();
    const first = await syncReviewLinkForPost(postId);
    await db.scheduledPost.update({ where: { id: postId }, data: {
      reviewLinkExpiresAt: new Date(Date.now() - 1_000), sortOrder: 42,
      creativePhase, script: "display-only planning notes",
    } });
    const rotated = await syncReviewLinkForPost(postId);
    expect(rotated.outcome).toBe("ROTATED");
    expect(rotated.token).not.toBe(first.token);
    expect((await prepare()).replayed).toBe(true);
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("RECEIPT_PENDING");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  // Spec §2.2/§2.8 (2203c385a): approval facts left the canonical source.
  // Approving, denying or toggling "Require approval" must never revoke a paid
  // intent, so these two now DISPATCH the authorized schedule exactly once.
  it.each(["creator approval", "reviewed cut"])("approval fact %s does not revoke the paid intent", async mode => {
    const result = await prepare();
    const original = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    if (mode === "creator approval") await db.scheduledPost.update({ where: { id: postId }, data: { creatorRequireApproval: true } });
    if (mode === "reviewed cut") await db.scheduledPost.update({ where: { id: postId }, data: { reviewDecidedVideoId: "other-cut" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { updatedAt: original.updatedAt } });
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("RECEIPT_PENDING");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  });
  it.each([
    "caption", "hashtags", "time", "media", "comment",
    "editor deadline", "open edit request",
    "campaign caption", "post owner", "video owner", "account disconnected", "mapping",
  ])("canonical source refuses %s even if the generic post clock is unchanged", async mode => {
    const result = await prepare();
    const original = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    if (mode === "caption") await db.scheduledPost.update({ where: { id: postId }, data: { description: "different content" } });
    if (mode === "hashtags") await db.scheduledPost.update({ where: { id: postId }, data: { hashtags: "#new" } });
    if (mode === "time") await db.scheduledPost.update({ where: { id: postId }, data: { scheduledAt: new Date(+original.scheduledAt + 60_000) } });
    if (mode === "media") await db.video.update({ where: { id: videoId }, data: { storagePath: "fixtures/replaced.mp4" } });
    if (mode === "comment") await db.scheduledPost.update({ where: { id: postId }, data: { firstComment: "comment" } });
    if (mode === "editor deadline") await db.scheduledPost.update({ where: { id: postId }, data: { editDeliveryDueAt: new Date() } });
    // A pool job is a real editor hold; the Editing column alone is not (#1779).
    if (mode === "open edit request") await db.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "synthetic-reference", claimDeadlineAt: new Date(Date.now() + 86_400_000), status: "AVAILABLE", creditsCharged: 4 } });
    if (mode === "campaign caption") await db.campaign.update({ where: { id: cid }, data: { defaultHashtags: "#different" } });
    if (mode === "post owner") await db.scheduledPost.update({ where: { id: postId }, data: { userId: admin } });
    if (mode === "video owner") await db.video.update({ where: { id: videoId }, data: { userId: admin } });
    if (mode === "account disconnected") await db.connectedAccount.update({ where: { id: "swello-atomic-8878" }, data: { disconnectedAt: new Date() } });
    if (mode === "mapping") await db.swelloAccountMapping.update({ where: { id: "swello-atomic-8878-map" }, data: { remoteAccountId: 8880 } });
    // Prove that the refusal comes from explicit facts/gates, not updatedAt.
    await db.scheduledPost.update({ where: { id: postId }, data: { updatedAt: original.updatedAt } });
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled();
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } })).state).toBe("INTENT");
    expect(await balance()).toBe(9);
  });
  it.each(["native Instagram settings", "cover"])("keeps ignored %s out of the Boosted payload and authorization source", async mode => {
    const result = await prepare();
    const original = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    if (mode === "cover") await db.video.update({ where: { id: videoId }, data: { coverImagePath: "fixtures/cover.jpg" } });
    else await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { igTrialReelType: "manual" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { updatedAt: original.updatedAt } });
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("RECEIPT_PENDING");
    expect(fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body).not.toHaveProperty("cover_image_url");
    expect(body).not.toHaveProperty("coverImagePath");
    expect(body).not.toHaveProperty("igTrialReelType");
    expect(body).not.toHaveProperty("trial_reel");
    expect(body).toMatchObject({ caption: "fixture\n\n#campaign" });
    expect(await balance()).toBe(9);
    if (mode === "cover") expect((await db.video.findUniqueOrThrow({ where: { id: videoId } })).coverImagePath).toBe("fixtures/cover.jpg");
    else expect(await db.postTarget.count({ where: { scheduledPostId: postId, igTrialReelType: "manual" } })).toBe(2);
  });
  it("old timestamp-source stamps cannot inherit canonical-source authority", async () => {
    const result = await prepare();
    const row = await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } });
    const stamp = JSON.parse(JSON.stringify(row.authorizationSnapshot));
    stamp.source.kind = "ripple-swello-source-v1";
    stamp.source.postUpdatedAt = new Date().toISOString();
    stamp.sourceHash = (await import("node:crypto")).createHash("sha256").update(journal.canonicalSwelloRequest(stamp.source)).digest("hex");
    await db.swelloOperation.updateMany({ where: { id: { in: result.operationIds } }, data: { authorizationSnapshot: stamp } });
    const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(prepare()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  });
  it("an unstamped generic journal INTENT cannot dispatch", async () => {
    const scheduled = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    const op = await journal.prepareSwelloOperation({ userId: uid, scheduledPostId: postId, accountMappingId: "swello-atomic-8878-map", action: "SCHEDULE", revision: 1, requestBody: { accounts: [8878], caption: "fixture", video_url: "https://storage.example.invalid/owned", scheduled_for: scheduled.scheduledAt.toISOString() } });
    const fetcher = provider(); expect((await dispatch(op.id, fetcher)).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled(); expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: op.id } })).state).toBe("INTENT");
  });
  it.each(["source", "administrative funding corruption", "plan"])("%s changed before claim cannot dispatch or refund", async mode => {
    const result = await prepare();
    if (mode === "source") await db.scheduledPost.update({ where: { id: postId }, data: { description: "changed" } });
    if (mode === "administrative funding corruption") {
      // Deliberately alter the ledger through its low-level administrative
      // fixture seam. The normal refund API now refuses owned Swello posts;
      // this is corruption defense, not a claim that the legacy guard escaped.
      const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
      await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "REFUND", amountCredits: 0.5, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: `${postId}:admin-corruption-fixture` }));
    }
    if (mode === "plan") await db.user.update({ where: { id: uid }, data: { plan: "FREE" } });
    const startingBalance = await balance(); const fetcher = provider();
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(startingBalance);
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } })).state).toBe("INTENT");
  });
  // B9 (1ac9da9bf): an intent whose signed media expired can never be sent (a
  // dispatch cannot re-sign), so it is SETTLED, not looped: REFUSED, nothing
  // sent, and exactly its own 0.5-credit share refunded once.
  async function expectMediaSettled(operationId: string, startingBalance: number, fetcher: ReturnType<typeof provider>) {
    expect(fetcher).not.toHaveBeenCalled();
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: operationId } })).toMatchObject({ state: "REFUSED", refusalCode: "MEDIA_EXPIRED", remoteContentId: null, remotePostId: null });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "INTENT" } })).toBe(1);
    expect(await balance()).toBe(startingBalance + 0.5);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(1);
    // A second dispatch of the settled intent is a no-op: no send, no refund.
    await dispatch(operationId, fetcher);
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(startingBalance + 0.5);
  }
  it("expired media changed before claim cannot dispatch and settles its own share", async () => {
    const result = await prepare();
    const op = await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } });
    const stamp = JSON.parse(JSON.stringify(op.authorizationSnapshot));
    stamp.media.issuedAt = new Date(Date.now() - 3_601_000).toISOString(); stamp.media.expiresAt = new Date(Date.now() - 1_000).toISOString();
    await db.swelloOperation.updateMany({ where: { id: { in: result.operationIds } }, data: { authorizationSnapshot: stamp } });
    const startingBalance = await balance(); const fetcher = provider();
    expect(await dispatch(result.operationIds[0], fetcher)).toMatchObject({ status: "REFUSED", reason: "MEDIA_EXPIRED" });
    await expectMediaSettled(result.operationIds[0], startingBalance, fetcher);
  });
  it("two dispatch instances competing for the same real-DB lease produce one POST", async () => {
    const result = await prepare(); const fetcher = provider();
    const outcomes = await Promise.all([dispatch(result.operationIds[0], fetcher), dispatch(result.operationIds[0], fetcher)]);
    expect(outcomes.map(o => o.status).sort()).toEqual(["RECEIPT_PENDING", "SKIPPED"]);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9);
    // B4 (1ac9da9bf): the validated POST receipt confirms the operation at once.
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } })).state).toBe("RECEIPT_CONFIRMED");
  });
  it("network runs after lock release, and a sibling ATTEMPTING target does not block the next target", async () => {
    const result = await prepare(); const respond = provider();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (...args) => {
      if (++calls === 1) {
        // An actual independent connection can lock the source while HTTP is
        // in flight. NOWAIT would fail if dispatcher held its DB transaction.
        await db.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE NOWAIT`;
          const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
          const lock = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`credit-account:${account.id}`},0)) AS acquired`;
          expect(lock[0].acquired).toBe(true);
        });
        entered(); await gate;
      }
      return respond(...args);
    });
    const first = dispatch(result.operationIds[0], fetcher); await started;
    try { expect((await dispatch(result.operationIds[1], fetcher)).status).toBe("RECEIPT_PENDING"); }
    finally { release(); }
    expect((await first).status).toBe("RECEIPT_PENDING"); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await balance()).toBe(9);
  });
  it("UNKNOWN sibling allows a distinct target but can never resend itself", async () => {
    const result = await prepare();
    const claimed = await claimAuthorizedSwelloSchedule(result.operationIds[0], uid);
    await journal.recordSwelloAttempt({ operationId: claimed!.id, attemptToken: claimed!.attemptToken!, outcome: "UNKNOWN" });
    const fetcher = provider();
    expect((await dispatch(result.operationIds[1], fetcher)).status).toBe("RECEIPT_PENDING");
    expect((await dispatch(result.operationIds[0], fetcher)).status).toBe("SKIPPED"); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("expired in-flight lease becomes UNKNOWN and does not POST again", async () => {
    const result = await prepare(); const first = await claimAuthorizedSwelloSchedule(result.operationIds[0], uid);
    const afterLease = new Date(first!.leaseExpiresAt!.getTime() + 1); const fetcher = provider();
    expect((await dispatchSwelloSchedule({ operationId: first!.id, userId: uid }, { fetch: fetcher, now: () => afterLease })).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled(); expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: first!.id } })).state).toBe("UNKNOWN");
  });
  it.each(["missing sibling", "changed hash", "malformed stamp", "foreign owner"])("%s refuses without claiming", async mode => {
    const result = await prepare(); const firstId = result.operationIds[0];
    if (mode === "missing sibling") await db.swelloOperation.delete({ where: { id: result.operationIds[1] } });
    if (mode === "changed hash") await db.swelloOperation.update({ where: { id: result.operationIds[1] }, data: { requestHash: "0".repeat(64) } });
    if (mode === "malformed stamp") await db.swelloOperation.update({ where: { id: firstId }, data: { authorizationSnapshot: { kind: "ripple-swello-authorized-v1" } } });
    const fetcher = provider();
    expect((await dispatchSwelloSchedule({ operationId: firstId, userId: mode === "foreign owner" ? admin : uid }, { fetch: fetcher })).status).toBe("SKIPPED");
    expect(fetcher).not.toHaveBeenCalled(); expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: firstId } })).state).toBe("INTENT");
  });
  it("source changed by a concurrent Post-locked writer is rechecked after waiting", async () => {
    const result = await prepare(); let held!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { held = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
    const writer = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
      held(); await gate; await tx.scheduledPost.update({ where: { id: postId }, data: { description: "new locked source" } });
    });
    await locked; const fetcher = provider(); const sending = dispatch(result.operationIds[0], fetcher);
    await new Promise(resolve => setTimeout(resolve, 30)); release(); await writer;
    expect((await sending).status).toBe("SKIPPED"); expect(fetcher).not.toHaveBeenCalled();
  });
  it("a credit-lock wait consuming media life is checked before acquiring a send lease", async () => {
    const result = await prepare(); let held!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { held = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
    const holder = db.$transaction(async tx => {
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: uid } }); await acquireCreditAccountLock(tx, account.id);
      held(); await gate;
    });
    await locked; let now = new Date(); const fetcher = provider(); const startingBalance = await balance();
    const sending = dispatchSwelloSchedule({ operationId: result.operationIds[0], userId: uid }, { fetch: fetcher, now: () => now });
    await new Promise(resolve => setTimeout(resolve, 30)); now = new Date(+now + 3_600_000); release(); await holder;
    // B9: the wait used up the media life, so the intent is settled (above).
    expect(await sending).toMatchObject({ status: "REFUSED", reason: "MEDIA_EXPIRED" });
    await expectMediaSettled(result.operationIds[0], startingBalance, fetcher);
  });
  it("a valid trial schedule expiring during a credit-lock wait is re-evaluated before lease", async () => {
    const initialNow = new Date();
    // Offsets are anchored to BOOSTED_MIN_LEAD_MS, not literal hours: this was
    // written against a 2h boosted lead (slot +2.5h, trial end +3h), and #1686
    // raised the producer's minimum to 3h, so a +2.5h slot was refused LEAD_TIME
    // at prepare() before the lock-wait scenario was ever reached. The slot sits
    // 30 min past the minimum lead and the trial ends 30 min after the slot, so
    // the schedule is valid at initialNow and stale once the clock jumps past it.
    const trialEndsAt = +initialNow + BOOSTED_MIN_LEAD_MS + 3_600_000;
    await db.user.update({ where: { id: uid }, data: { creatorTrialAcceptedAt: new Date(trialEndsAt - 7 * 86_400_000), creatorTrialCompletedAt: null } });
    await db.scheduledPost.update({ where: { id: postId }, data: { scheduledAt: new Date(+initialNow + BOOSTED_MIN_LEAD_MS + 1_800_000) } });
    const result = await prepare(); let held!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { held = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
    const holder = db.$transaction(async tx => {
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: uid } }); await acquireCreditAccountLock(tx, account.id);
      held(); await gate;
    });
    await locked; let now = initialNow; const fetcher = provider();
    const sending = dispatchSwelloSchedule({ operationId: result.operationIds[0], userId: uid }, { fetch: fetcher, now: () => now });
    await new Promise(resolve => setTimeout(resolve, 30)); now = new Date(trialEndsAt + 1); release(); await holder;
    expect((await sending).status).toBe("SKIPPED"); expect(fetcher).not.toHaveBeenCalled();
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } })).state).toBe("INTENT");
  });
  it.each(["RECEIPT_PENDING", "RECEIPT_CONFIRMED"])("a %s sibling does not prevent an independent authorized target", async state => {
    const result = await prepare(); const claimed = await claimAuthorizedSwelloSchedule(result.operationIds[0], uid);
    await journal.recordSwelloAttempt({ operationId: claimed!.id, attemptToken: claimed!.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 10002, remotePostId: "instagram_synthetic" });
    if (state === "RECEIPT_CONFIRMED") await journal.confirmSwelloScheduleReceipt({ operationId: claimed!.id, clientReference: claimed!.clientReference, remoteAccountId: claimed!.remoteAccountId, remoteContentId: 10002, remotePostId: "instagram_synthetic" });
    const fetcher = provider(); expect((await dispatch(result.operationIds[1], fetcher)).status).toBe("RECEIPT_PENDING");
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9);
  });
});
afterAll(async () => { await clear(); vi.unstubAllEnvs(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
const debit = (units = 2) => db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: units, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
const refund = (credits: number) => db.$transaction(tx => refundCreditsInTx(tx, { userId: uid, refType: "SCHEDULED_POST", refId: postId, credits, idempotencyKey: `${postId}:fixture-refund` }));
async function untouched() {
  expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  expect(await balance()).toBe(10);
}
describe("Atomic Swello authorization, real disposable PostgreSQL", () => {
  it("six concurrent requests commit exactly one complete target set and one net debit", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, prepare));
    expect(new Set(results.map(r => r.groupId)).size).toBe(1);
    expect(results.filter(r => !r.replayed)).toHaveLength(1);
    const ops = await db.swelloOperation.findMany({ where: { scheduledPostId: postId } });
    expect(ops).toHaveLength(2); expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    for (const op of ops) {
      expect(op.requestBody).toMatchObject({ caption: "fixture\n\n#campaign", accounts: [op.remoteAccountId] });
      expect(op.authorizationSnapshot).toMatchObject({ expectedOperationCount: 2, operationIds: results[0].operationIds, credit: { required: 1, charged: 1, refunded: 0 } });
    }
  });
  it("rolls back transport, debit and first intent if the second intent fails", async () => {
    const original = journal.prepareSwelloOperationInTx;
    let calls = 0;
    vi.spyOn(journal, "prepareSwelloOperationInTx").mockImplementation(async (...args) => { if (++calls === 2) throw new Error("fixture mid-set failure"); return original(...args); });
    await expect(prepare()).rejects.toThrow("fixture mid-set failure"); await untouched();
  });
  it("refuses partly refunded legacy funding without another debit or journal write", async () => {
    await debit(); await refund(0.5); expect(await balance()).toBe(9.5);
    await expect(prepare()).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    await expect(prepare()).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(await balance()).toBe(9.5);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(1);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  });
  it("full refund starts the canonical refund-aware attempt, not a replay of the old debit", async () => {
    await debit(); await refund(1); await prepare();
    expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.findUnique({ where: { idempotencyKey: `${scheduledPostChargeKey(postId)}@r1` } })).toMatchObject({ type: "DEBIT" });
  });
  it("legacy refund after preparation refuses, preserving funding and the exact replay", async () => {
    const first = await prepare();
    await expect(refund(0.5)).rejects.toMatchObject({ reason: "TRANSPORT_OWNED" });
    expect((await prepare()).groupId).toBe(first.groupId); expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(0);
  });
  it("concurrent standalone debit shares the same canonical credit lock and does not double charge", async () => {
    await Promise.all([prepare(), debit()]); expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  });
  it("media changed while signing is refused with no financial or operation writes", async () => {
    vi.mocked(createSignedDownloadUrl).mockImplementationOnce(async () => { await db.video.update({ where: { id: videoId }, data: { storagePath: "fixtures/replacement.mp4" } }); return "https://storage.example.invalid/old"; });
    await expect(prepare()).rejects.toMatchObject({ reason: "SOURCE_CHANGED" }); await untouched();
  });
  it("mapping revocation while signing fails fresh authorization", async () => {
    vi.mocked(createSignedDownloadUrl).mockImplementationOnce(async () => { await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } }); return "https://storage.example.invalid/owned"; });
    await expect(prepare()).rejects.toMatchObject({ reason: "SCOPE_CHANGED" }); await untouched();
  });
  it("immutable original signed URL survives replay; a changed campaign caption refuses", async () => {
    const first = await prepare();
    vi.mocked(createSignedDownloadUrl).mockResolvedValue("https://storage.example.invalid/new-signature");
    expect((await prepare()).groupId).toBe(first.groupId);
    const op = await db.swelloOperation.findUniqueOrThrow({ where: { id: first.operationIds[0] } });
    expect(op.requestBody).toMatchObject({ video_url: "https://storage.example.invalid/owned-video?signature=synthetic" });
    await db.campaign.update({ where: { id: cid }, data: { defaultHashtags: "#changed" } });
    await expect(prepare()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" }); expect(await balance()).toBe(9);
  });
  it("unknown attempt cannot mint another operation or recharge", async () => {
    const result = await prepare(); await db.swelloOperation.update({ where: { id: result.operationIds[0] }, data: { state: "UNKNOWN", firstAttemptAt: new Date() } });
    await expect(prepare()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" }); expect(await balance()).toBe(9);
  });
  it("disabled preparation has no signing, writes, or legacy fallback", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.mocked(createSignedDownloadUrl).mockClear();
    await expect(prepare()).rejects.toMatchObject({ reason: "DISABLED" }); expect(createSignedDownloadUrl).not.toHaveBeenCalled(); await untouched();
  });
  it.each(["empty caption", "oversize media", "http URL"])("%s refuses before charging or preparing", async mode => {
    if (mode === "empty caption") {
      await db.scheduledPost.update({ where: { id: postId }, data: { description: "  ", hashtags: null } });
      await db.campaign.update({ where: { id: cid }, data: { defaultHashtags: null } });
    }
    if (mode === "oversize media") await db.video.update({ where: { id: videoId }, data: { sizeBytes: BigInt(512 * 1024 * 1024 + 1) } });
    if (mode === "http URL") vi.mocked(createSignedDownloadUrl).mockResolvedValue("http://storage.example.invalid/owned");
    await expect(prepare()).rejects.toMatchObject({ reason: "INVALID_INPUT" }); await untouched();
  });
  it("a valid body hash changed after authorization does not inherit the original stamp", async () => {
    const result = await prepare();
    const body = { accounts: [8878], caption: "forged", scheduled_for: new Date(Date.now() + 86_400_000).toISOString(), video_url: "https://storage.example.invalid/forged" };
    const { createHash } = await import("node:crypto");
    const requestHash = createHash("sha256").update(journal.canonicalSwelloRequest(body)).digest("hex");
    await db.swelloOperation.update({ where: { id: result.operationIds[0] }, data: { requestBody: body, requestHash } });
    await expect(prepare()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" }); expect(await balance()).toBe(9);
  });
  it("malformed persisted authorization fails with a typed refusal", async () => {
    const result = await prepare();
    await db.swelloOperation.updateMany({ where: { id: { in: result.operationIds } }, data: { authorizationSnapshot: { kind: "ripple-swello-authorized-v1", operationIds: null } } });
    await expect(prepare()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" }); expect(await balance()).toBe(9);
  });
  it.each(["frozen", "halted", "empty"])("%s credits cannot authorize operations", async mode => {
    if (mode === "frozen") await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    if (mode === "halted") await db.creditKillSwitch.update({ where: { id: "default" }, data: { engaged: true } });
    if (mode === "empty") await db.creditAccount.update({ where: { userId: uid }, data: { balanceCredits: 0 } });
    await expect(prepare()).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
  });
  it("concurrent account import uses compatible owner/campaign locks", async () => {
    const accounts = [8878, 8879].map(id => ({ id, username: `renamed${id}`, platform: "instagram" as const, schedulable: true, unschedulable_reason: null, facebook_linked: false }));
    await Promise.all([prepare(), syncVerifiedSwelloAccounts({ data: { creators: [{ id: 8877, name: "fixture", status: "active", accounts }], unassigned_accounts: [] } }, new Date())]);
    expect(await balance()).toBe(9); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(2);
  });
  it("legacy Post→credit retarget can finish while authorization waits; the final target count is charged", async () => {
    await debit();
    let held!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { held = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const retarget = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
      held(); await gate;
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
      await acquireCreditAccountLock(tx, account.id);
      await tx.postTarget.deleteMany({ where: { scheduledPostId: postId, connectedAccountId: "swello-atomic-8879" } });
      await reconcilePremiumPostCharge({ tx, userId: uid, plan: "PRO", postId, targetCount: 1, onPremiumRail: true, origin: "CREATOR_API" });
    });
    await locked;
    const preparation = prepare();
    await new Promise(resolve => setTimeout(resolve, 30)); release();
    const [, result] = await Promise.all([retarget, preparation]);
    expect(result.operationIds).toHaveLength(1); expect(await balance()).toBe(9.5);
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } })).authorizationSnapshot).toMatchObject({ expectedOperationCount: 1, credit: { required: 0.5, charged: 1, refunded: 0.5 } });
  });
  it("concurrent legacy Post→credit refund either precedes authorization or refuses owned transport", async () => {
    await debit();
    const outcomes = await Promise.allSettled([prepare(), db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
      await acquireCreditAccountLock(tx, account.id);
      await refundCreditsInTx(tx, { userId: uid, refType: "SCHEDULED_POST", refId: postId, credits: 1, idempotencyKey: `${postId}:concurrent-refund` });
    })]);
    expect(outcomes[0].status).toBe("fulfilled");
    if (outcomes[1].status === "rejected") expect(outcomes[1].reason).toMatchObject({ reason: "TRANSPORT_OWNED" });
    expect(await balance()).toBe(9); expect((await prepare()).replayed).toBe(true);
  });
  it.each(["FACEBOOK", "PFM", "FREE"])("%s cannot become authorized through this IG-only service", async mode => {
    if (mode === "FACEBOOK") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { platform: "FACEBOOK" } });
    if (mode === "PFM") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { provider: "POST_FOR_ME", accessToken: "synthetic" } });
    if (mode === "FREE") await db.user.update({ where: { id: uid }, data: { plan: "FREE" } });
    await expect(prepare()).rejects.toThrow(); await untouched();
  });
  it("expired persisted media cannot be silently refreshed under the same operation", async () => {
    const result = await prepare();
    const op = await db.swelloOperation.findUniqueOrThrow({ where: { id: result.operationIds[0] } });
    const stamp = JSON.parse(JSON.stringify(op.authorizationSnapshot));
    stamp.media.issuedAt = new Date(Date.now() - 3_601_000).toISOString(); stamp.media.expiresAt = new Date(Date.now() - 1_000).toISOString();
    await db.swelloOperation.updateMany({ where: { id: { in: result.operationIds } }, data: { authorizationSnapshot: stamp } });
    await expect(prepare()).rejects.toMatchObject({ reason: "MEDIA_EXPIRED" }); expect(await balance()).toBe(9);
  });
});
