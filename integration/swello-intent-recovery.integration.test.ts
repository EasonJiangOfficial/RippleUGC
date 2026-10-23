import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/recovery.mp4") }));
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
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
import { recordSwelloAttempt } from "@/lib/swello/operation-journal";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { recoverSwelloIntents } from "@/lib/swello/recover-intents";
const db = makeTestPrisma();
const uid = "swello-recovery-owner", admin = "swello-recovery-admin", cid = "swello-recovery-campaign", pid = "swello-recovery-post", vid = "swello-recovery-video", mid = "swello-recovery-map";
async function clear() {
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: pid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: mid } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: mid } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.clearAllMocks(); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Recovery fixture", fulfilment: "BOOSTED" } });
  await db.swelloCreatorMapping.create({ data: { id: mid, creatorUserId: uid, campaignId: cid, remoteCreatorId: 9911, verifiedByUserId: admin } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "fixtures/recovery.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, campaignId: cid, videoId: vid, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [9912, 9913]) {
    const id = `swello-recovery-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: mid, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); await db.$disconnect(); await appDb.$disconnect(); vi.unstubAllEnvs(); });
const prepare = () => authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
function provider() {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ data: { object: "schedule", content_id: 10001, video: { url: body.video_url, bytes: 1000, source_url: null }, posts: [{ id: `instagram_${body.accounts[0]}`, platform: "instagram", account: "synthetic", account_id: body.accounts[0], status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }], warnings: [] } }), { status: 200 });
  });
}
it.each(["UNKNOWN", "ATTEMPTING"])("recovers untouched sibling after crash with %s sibling, without new debit or media", async state => {
  const prepared = await prepare();
  const claimed = await claimAuthorizedSwelloSchedule(prepared.operationIds[0], uid);
  if (state === "UNKNOWN") await recordSwelloAttempt({ operationId: claimed!.id, attemptToken: claimed!.attemptToken!, outcome: "UNKNOWN" });
  const before = await db.creditLedgerEntry.count({ where: { userId: uid } });
  vi.mocked(createSignedDownloadUrl).mockClear();
  const fetcher = provider();
  const result = await recoverSwelloIntents({ userId: uid }, { fetch: fetcher });
  expect(result.results).toEqual([{ operationId: prepared.operationIds[1], result: { status: "RECEIPT_PENDING" } }]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: claimed!.id } })).state).toBe(state);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(before);
  expect(createSignedDownloadUrl).not.toHaveBeenCalled();
});
it("concurrent recovery sends each sibling once, then sends nothing on replay", async () => {
  await prepare(); const fetcher = provider();
  await Promise.all([recoverSwelloIntents({ userId: uid }, { fetch: fetcher }), recoverSwelloIntents({ userId: uid }, { fetch: fetcher })]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect((await recoverSwelloIntents({ userId: uid }, { fetch: fetcher })).results).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it.each(["tenant", "transport", "owner changed", "disconnected"])("refuses %s without sending", async mode => {
  await prepare();
  if (mode === "transport") await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: null } });
  if (mode === "owner changed") await db.scheduledPost.update({ where: { id: pid }, data: { userId: admin } });
  if (mode === "disconnected") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { disconnectedAt: new Date() } });
  const fetcher = provider();
  const result = await recoverSwelloIntents({ userId: mode === "tenant" || mode === "owner changed" ? admin : uid }, { fetch: fetcher });
  expect(result.results.every(row => row.result.status === "SKIPPED")).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, state: "INTENT" } })).toBe(2);
});
