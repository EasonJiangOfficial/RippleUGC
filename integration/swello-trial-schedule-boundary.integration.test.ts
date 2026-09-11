import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
/**
 * ⛳ MOVED TO THE NEW RULING (2026-09-11). The Swello gate is ONE admin kill
 * switch, `SiteSettings.swelloEnabled`, not the five `SWELLO_*_ENABLED` env
 * flags this file used to stub. Owner: *"have a kill switch on admin dashboard
 * not set as an env"*. `importOriginal` is spread so every other site-settings
 * reader in this graph stays real. `SWELLO_API_KEY` is untouched: a credential
 * stays in the environment and is still exercised separately from the switch.
 */
vi.mock("@/lib/site-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/site-settings")>()),
  getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled),
}));

import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
const db = makeTestPrisma();
const uid = "swello-trial-creator", admin = "swello-trial-admin", cid = "swello-trial-campaign", postId = "swello-trial-post", videoId = "swello-trial-video", creatorMapId = "swello-trial-creator-map";
const input = () => ({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" as const });
const prepare = () => authorizeSwelloSchedule(input());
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
  swelloSwitch.enabled = true; vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
  vi.mocked(createSignedDownloadUrl).mockResolvedValue("https://storage.example.invalid/owned-video?signature=synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Atomic fixture", fulfilment: "BOOSTED", defaultHashtags: "#campaign" } });
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 9977, verifiedByUserId: admin } });
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-trial.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [9978, 9979]) {
    const id = `swello-trial-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});


import { TRIAL_DURATION_MS } from "@/lib/trial-duration";
import { unpaidTrialOverAt } from "@/lib/trial-gate";
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
afterAll(async () => { await clear(); vi.unstubAllEnvs(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
async function acceptedTrial(endsAt: Date) {
  await db.user.update({ where: { id: uid }, data: { plan: "FREE", trialDecisionMade: false, stripeSubscriptionId: null, creatorTrialAcceptedAt: new Date(endsAt.getTime() - TRIAL_DURATION_MS), creatorTrialCompletedAt: null, trialEndsAt: endsAt } });
}
async function noAuthorization() {
  expect(await balance()).toBe(10);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBeNull();
}
describe("Swello schedules obey the existing unpaid-trial boundary", () => {
  it.each([0, 1])("refuses scheduledAt at trial end plus %i ms before any debit/intent", async delta => {
    const endsAt = new Date(Date.now() + 12 * 3600000);
    await acceptedTrial(endsAt);
    const scheduledAt = new Date(endsAt.getTime() + delta);
    await db.scheduledPost.update({ where: { id: postId }, data: { scheduledAt } });
    expect(unpaidTrialOverAt(await db.user.findUniqueOrThrow({ where: { id: uid } }), scheduledAt)).toBe(true);
    await expect(prepare()).rejects.toMatchObject({ reason: "BOOSTED_BEYOND_TRIAL" }); await noAuthorization();
  });
  it("retains accepted-rollout expiry despite a historical Stripe subscription reference", async () => {
    await acceptedTrial(new Date(Date.now() + 12 * 3600000));
    await db.user.update({ where: { id: uid }, data: { stripeSubscriptionId: "sub_existing_before_trial" } });
    await expect(prepare()).rejects.toMatchObject({ reason: "BOOSTED_BEYOND_TRIAL" }); await noAuthorization();
  });
  it("permits one millisecond before trial end and claims the paid group", async () => {
    const endsAt = new Date(Date.now() + 12 * 3600000);
    await acceptedTrial(endsAt);
    await db.scheduledPost.update({ where: { id: postId }, data: { scheduledAt: new Date(endsAt.getTime() - 1) } });
    const group = await prepare();
    expect(await balance()).toBe(9);
    expect(await claimAuthorizedSwelloSchedule(group.operationIds[0], uid)).not.toBeNull();
  });
  it.each(["paid-native", "completed-rollout"])("preserves %s exemption with historical trial end", async mode => {
    const ended = new Date(Date.now() - 3600000);
    await db.user.update({ where: { id: uid }, data: { plan: "PRO", stripeSubscriptionId: "sub_synthetic_trial_boundary", trialDecisionMade: true, trialEndsAt: ended, ...(mode === "completed-rollout" ? { creatorTrialAcceptedAt: new Date(Date.now() - 86400000), creatorTrialCompletedAt: new Date() } : {}) } });
    const row = await db.user.findUniqueOrThrow({ where: { id: uid } });
    const scheduledAt = (await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).scheduledAt;
    expect(unpaidTrialOverAt(row, scheduledAt)).toBe(false);
    const group = await prepare(); expect(await claimAuthorizedSwelloSchedule(group.operationIds[0], uid)).not.toBeNull();
  });
  it("ADMIN remains exempt from trial expiry without gaining a new paid-transport entitlement", async () => {
    await db.user.update({ where: { id: uid }, data: { plan: "ADMIN", trialEndsAt: new Date(Date.now() - 3600000), creatorTrialAcceptedAt: new Date(Date.now() - 86400000) } });
    const row = await db.user.findUniqueOrThrow({ where: { id: uid } });
    expect(unpaidTrialOverAt(row, new Date(Date.now() + 86400000))).toBe(false);
    await expect(prepare()).rejects.toMatchObject({ reason: "PLAN_INELIGIBLE" }); await noAuthorization();
  });
  it("shortened native trial after authorization prevents a later send claim", async () => {
    await db.user.update({ where: { id: uid }, data: { plan: "MAX", trialDecisionMade: false, stripeSubscriptionId: null, creatorTrialAcceptedAt: null, trialEndsAt: new Date(Date.now() + 48 * 3600000) } });
    const group = await prepare();
    await db.user.update({ where: { id: uid }, data: { trialEndsAt: new Date(Date.now() + 12 * 3600000) } });
    await expect(claimAuthorizedSwelloSchedule(group.operationIds[0], uid)).rejects.toMatchObject({ reason: "SOURCE_CHANGED" });
    const rows = await db.swelloOperation.findMany({ where: { scheduledPostId: postId } });
    expect(rows.every(row => row.state === "INTENT" && row.firstAttemptAt === null)).toBe(true);
    expect(await balance()).toBe(9);
  });
  it("legacy billing date cannot shorten an accepted rollout's canonical seven days", async () => {
    await acceptedTrial(new Date(Date.now() + 48 * 3600000));
    const group = await prepare();
    await db.user.update({ where: { id: uid }, data: { trialEndsAt: new Date(Date.now() + 12 * 3600000) } });
    expect(await claimAuthorizedSwelloSchedule(group.operationIds[0], uid)).not.toBeNull();
    expect(await balance()).toBe(9);
  });

});
