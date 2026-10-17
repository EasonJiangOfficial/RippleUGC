import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/final?signature=synthetic") }));
import { prisma as appDb } from "@/lib/prisma";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { fillSwelloYouTubeLinks } from "@/lib/swello/youtube-link-fallback";
import { loadSwelloTargetDetails } from "@/lib/swello/target-schedule";

// Swello reports a YouTube post as posted with url null (measured 2026-10-17,
// post ...tc00ty). The real status-sync path stores the observation; the
// fallback then links the stored PlatformPost upload, so every surface that
// reads loadSwelloTargetDetails shows "View post".
const db = makeTestPrisma();
const uid = "swello-ytlink-user", admin = "swello-ytlink-admin", cid = "swello-ytlink-campaign", pid = "swello-ytlink-post", vid = "swello-ytlink-video", cmid = "swello-ytlink-creator";
const aid = "swello-ytlink-account", remote = 8201;
const posted = new Date(Date.now() - 3_600_000);
async function clear() {
  await db.emailOutbox.deleteMany({ where: { costOwnerUserId: uid } });
  await db.platformPost.deleteMany({ where: { connectedAccountId: aid } });
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: pid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: cmid } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: cmid } });
  await db.connectedAccount.deleteMany({ where: { id: aid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "ytlink fixture", fulfilment: "BOOSTED" } });
  await db.swelloCreatorMapping.create({ data: { id: cmid, creatorUserId: uid, campaignId: cid, remoteCreatorId: 8200, verifiedByUserId: admin } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "fixtures/ytlink.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, campaignId: cid, videoId: vid, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  await db.connectedAccount.create({ data: { id: aid, userId: uid, campaignId: cid, platform: "YOUTUBE", platformUserId: `partner:swello:${remote}`, username: "fixture", provider: "PARTNER", providerAccountId: String(remote), accessToken: "" } });
  await db.swelloAccountMapping.create({ data: { id: `${aid}-map`, creatorMappingId: cmid, connectedAccountId: aid, remoteAccountId: remote, platform: "YOUTUBE", schedulable: true, observedAt: new Date() } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: aid } });
  const { postCreditEntryInTx } = await import("@/lib/credits/ledger");
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}-grant` }));
  await authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) {
    await db.swelloOperation.update({ where: { id: op.id }, data: { state: "RECEIPT_CONFIRMED", firstAttemptAt: new Date(), attemptToken: "synthetic", remoteContentId: op.remoteAccountId + 100, remotePostId: `youtube_${op.remoteAccountId}`, receiptConfirmedAt: new Date() } });
  }
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });

/** Swello's GET /v1/posts feed, row keys as measured on production. */
function swello(url: string | null) {
  return vi.fn<typeof fetch>().mockImplementation(async () => {
    const rows = (await db.swelloOperation.findMany({ where: { scheduledPostId: pid, action: "SCHEDULE" } })).map(op => ({
      object: "post", id: op.remotePostId, platform: "youtube", account: "fixture", account_id: op.remoteAccountId, account_external_ref: null, content_id: op.remoteContentId,
      url, caption: "fixture", title: "fixture", posted_at: posted.toISOString(), posted_at_source: "platform", status: "posted", failure_reason: null, late: false, scheduled_for: null, updated_at: posted.toISOString(), stats: null,
    }));
    return new Response(JSON.stringify({ data: { object: "list", total: rows.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: rows } }));
  });
}
const permalink = async () => {
  const post = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
  return (await loadSwelloTargetDetails([post])).get(pid)?.get(aid)?.providerPermalink ?? null;
};
const fill = () => fillSwelloYouTubeLinks({ deadline: Date.now() + 5000, shouldContinue: () => true, scraper: () => { throw new Error("no YouTube call expected"); } });

it("a posted YouTube row with url null gets the stored upload's link, through the real status path", async () => {
  expect((await syncSwelloPostStatuses({ fetch: swello(null) })).applied).toBe(1);
  expect(await permalink()).toBeNull(); // the owner's report, reproduced
  const target = await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: pid } });
  expect(target).toMatchObject({ status: "PUBLISHED", providerPostId: `youtube_${remote}` });
  // The Boosted feed refresh stored the upload 147s after Swello's posted_at.
  await db.platformPost.create({ data: { connectedAccountId: aid, platform: "YOUTUBE", platformPostId: "PGzxs3YpV3Q", permalinkUrl: "https://www.youtube.com/watch?v=PGzxs3YpV3Q", postedAt: new Date(posted.getTime() + 147_000) } });
  expect(await fill()).toEqual({ checked: 1, linked: 1, apiReads: 0 });
  expect(await permalink()).toBe("https://www.youtube.com/shorts/PGzxs3YpV3Q");
  expect(await db.platformPost.findFirstOrThrow({ where: { connectedAccountId: aid } })).toMatchObject({ scheduledPostTargetId: target.id });
  expect(await fill()).toEqual({ checked: 0, linked: 0, apiReads: 0 }); // done, never re-picked
});

it("two uploads in the window store nothing", async () => {
  await syncSwelloPostStatuses({ fetch: swello(null) });
  for (const [id, offset] of [["PGzxs3YpV3Q", 20_000], ["th-8G_EbiiY", -60_000]] as const)
    await db.platformPost.create({ data: { connectedAccountId: aid, platform: "YOUTUBE", platformPostId: id, postedAt: new Date(posted.getTime() + offset) } });
  expect((await fill()).linked).toBe(0);
  expect(await permalink()).toBeNull();
});

it("a URL Swello supplies wins, and the fallback has nothing to do", async () => {
  await syncSwelloPostStatuses({ fetch: swello("https://www.youtube.com/shorts/SwelloOwn01") });
  await db.platformPost.create({ data: { connectedAccountId: aid, platform: "YOUTUBE", platformPostId: "PGzxs3YpV3Q", postedAt: posted } });
  expect((await fill()).checked).toBe(0);
  expect(await permalink()).toBe("https://www.youtube.com/shorts/SwelloOwn01");
});
