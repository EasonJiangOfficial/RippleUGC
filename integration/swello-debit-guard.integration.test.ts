/**
 * Real local PostgreSQL; no provider requests. The canonical promotion seam
 * was tested BEFORE the guard and already charged once through its shared key.
 * The confirmed defect was a distinct new debit key waiting behind committed
 * Swello authorization. That case failed before the guard and passes after it.
 *
 * Production SCHEDULED_POST writes use debitCreditsInTx: create inserts first;
 * promotion/reconciliation reference an existing post. No active direct ledger
 * DEBIT bypass was found. Authorization owns Post -> CreditAccount; this guard
 * takes only CreditAccount and reads Post at READ COMMITTED, never reversing
 * that row-lock order. Missing legacy references and non-post debits retain
 * their existing contracts. These tests do not authorize transport activation.
 */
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
import { debitCreditsInTx } from "@/lib/credits/debit";
import { recordScheduledPostPublishable, scheduledPostChargeKey } from "@/lib/scheduling/hooks";
import { acquireCreditAccountLock } from "@/lib/credits/tx";
import * as journal from "@/lib/swello/operation-journal";
const db = makeTestPrisma();
const uid = "swello-debit-creator", admin = "swello-debit-admin", cid = "swello-debit-campaign", postId = "swello-debit-post", videoId = "swello-debit-video", creatorMapId = "swello-debit-creator-map";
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
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 8877, verifiedByUserId: admin } });
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-debit.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-debit-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); vi.unstubAllEnvs(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
const debit = (units = 2) => db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: units, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));

function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }

import * as debits from "@/lib/credits/debit";
describe("Scheduled-post debit ownership", () => {
  it("canonical promotion paused before debit replays authorization instead of charging twice", async () => {
    const reached = barrier(), resume = barrier();
    const original = debits.debitCredits;
    vi.spyOn(debits, "debitCredits").mockImplementation(async input => { reached.release(); await resume.promise; return original(input); });
    const legacy = recordScheduledPostPublishable({ userId: uid, origin: "CREATOR_API", hasVideo: true, hasTargets: true, willPublish: true, plan: "PRO", targetCount: 2 }, postId, "EXTERNAL_SHEET");
    await reached.promise; await prepare(); resume.release(); await legacy;
    expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  });
  it("new legacy debit key waiting behind authorization must not create a second charge", async () => {
    const reached = barrier(), resume = barrier();
    const original = journal.prepareSwelloOperationInTx;
    let held = false;
    vi.spyOn(journal, "prepareSwelloOperationInTx").mockImplementation(async (...args) => {
      const operation = await original(...args);
      if (!held) { held = true; reached.release(); await resume.promise; }
      return operation;
    });
    const auth = prepare(); await reached.promise;
    const pending = db.$transaction(tx => debits.debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: "new-legacy-adjustment" }))
      .then(value => ({ value }), error => ({ error }));
    await new Promise(r => setTimeout(r, 100)); resume.release(); await auth;
    expect(await pending).toMatchObject({ error: { name: "ScheduledPostDebitRefusal", reason: "TRANSPORT_OWNED" } });
    expect(await balance()).toBe(9);
  });
  it.each(["SWELLO", "UNKNOWN"])("rejects %s before insufficient/frozen/kill-switch decisions", async publishTransport => {
    await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport } });
    await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    await db.creditKillSwitch.update({ where: { id: "default" }, data: { engaged: true } });
    await expect(debit()).rejects.toMatchObject({ name: "ScheduledPostDebitRefusal", reason: "TRANSPORT_OWNED" });
    expect(await balance()).toBe(10);
  });
  it("refuses a different owner but keeps missing legacy reference behavior", async () => {
    await db.scheduledPost.update({ where: { id: postId }, data: { userId: admin } });
    await expect(debit()).rejects.toMatchObject({ reason: "OWNER_MISMATCH" });
    await db.scheduledPost.delete({ where: { id: postId } });
    expect(await debit()).toMatchObject({ ok: true, duplicate: false }); expect(await balance()).toBe(9);
  });
  it("same successful key replays after transfer, frozen state and kill switch; changed body does not", async () => {
    await debit(); await prepare();
    await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    await db.creditKillSwitch.update({ where: { id: "default" }, data: { engaged: true } });
    expect(await debit()).toMatchObject({ ok: true, duplicate: true });
    await expect(debit(1)).rejects.toMatchObject({ name: "IdempotencyPayloadMismatchError" });
    expect(await balance()).toBe(9);
  });

});
