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
import { refundCreditsInTx } from "@/lib/credits/refund";
import { scheduledPostChargeKey } from "@/lib/scheduling/hooks";
import { acquireCreditAccountLock } from "@/lib/credits/tx";
import * as journal from "@/lib/swello/operation-journal";
const db = makeTestPrisma();
const uid = "swello-refund-creator", admin = "swello-refund-admin", cid = "swello-refund-campaign", postId = "swello-refund-post", videoId = "swello-refund-video", creatorMapId = "swello-refund-creator-map";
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
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-refund.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-refund-${remoteId}`;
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
const refund = (credits: number) => db.$transaction(tx => refundCreditsInTx(tx, { userId: uid, refType: "SCHEDULED_POST", refId: postId, credits, idempotencyKey: `${postId}:fixture-refund` }));

function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
const args = (key: string) => ({ userId: uid, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: key });
describe("Scheduled-post refund ownership under the credit lock", () => {
  it("distinct concurrent refund keys cannot both spend the same bound", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const blocker = db.$transaction(async tx => { await acquireCreditAccountLock(tx, account.id); locked.release(); await release.promise; }, { timeout: 10000 });
    await locked.promise;
    const requests = ["one", "two"].map(key => db.$transaction(tx => refundCreditsInTx(tx, args(key)), { timeout: 10000 }));
    await new Promise(r => setTimeout(r, 200)); release.release(); await blocker;
    const results = await Promise.all(requests);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(1);
  });
  it("already-paid authorization wins: waiting refund sees transport without a new debit/version", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const auth = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id = ${postId} FOR UPDATE`;
      await acquireCreditAccountLock(tx, account.id);
      await tx.scheduledPost.update({ where: { id: postId }, data: { publishTransport: "SWELLO" } });
      locked.release(); await release.promise;
    }, { timeout: 10000 });
    await locked.promise;
    const pending = db.$transaction(tx => refundCreditsInTx(tx, args("blocked")), { timeout: 10000 });
    const outcome = pending.then(value => ({ value }), error => ({ error }));
    await new Promise(r => setTimeout(r, 100)); release.release(); await auth;
    expect(await outcome).toMatchObject({ error: { name: "ScheduledPostRefundRefusal", reason: "TRANSPORT_OWNED" } });
    expect(await balance()).toBe(9);
    expect((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).version).toBe(account.version);
  });
  it("actual already-paid authorization blocks a refund queued before its commit", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const original = journal.prepareSwelloOperationInTx;
    let held = false;
    vi.spyOn(journal, "prepareSwelloOperationInTx").mockImplementation(async (...args) => {
      const operation = await original(...args);
      if (!held) { held = true; locked.release(); await release.promise; }
      return operation;
    });
    const auth = prepare(); await locked.promise;
    const outcome = db.$transaction(tx => refundCreditsInTx(tx, args("actual-auth-wins")))
      .then(value => ({ value }), error => ({ error }));
    await new Promise(r => setTimeout(r, 100)); release.release(); await auth;
    expect(await outcome).toMatchObject({ error: { reason: "TRANSPORT_OWNED" } });
    expect(await balance()).toBe(9);
    expect((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).version).toBe(account.version);
  });
  it("a transport refusal rolls back a caller's preceding state change", async () => {
    await debit(); await prepare();
    const prior = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    await expect(db.$transaction(async tx => {
      await tx.scheduledPost.update({ where: { id: postId }, data: { description: "must roll back" } });
      return refundCreditsInTx(tx, args("state-change"));
    })).rejects.toMatchObject({ reason: "TRANSPORT_OWNED" });
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).description).toBe(prior.description);
    expect(await balance()).toBe(9);
  });
  it("frozen legacy accounts still deny fresh refunds and acknowledge exact prior receipts", async () => {
    await debit(); await refund(0.5);
    await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    expect(await refund(0.5)).toMatchObject({ ok: true, duplicate: true });
    await expect(db.$transaction(tx => refundCreditsInTx(tx, args("frozen-fresh")))).rejects.toMatchObject({ name: "CreditAccountFrozenError" });
    expect(await balance()).toBe(9.5);
  });
  it("refund wins: actual authorization reconciles refunded prior payment before claiming transport", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const first = db.$transaction(async tx => {
      await acquireCreditAccountLock(tx, account.id); locked.release(); await release.promise;
      return refundCreditsInTx(tx, args("first"));
    }, { timeout: 10000 });
    await locked.promise;
    const auth = prepare();
    await new Promise(r => setTimeout(r, 100)); release.release();
    expect((await first).ok).toBe(true); await auth;
    expect(await balance()).toBe(9);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(2);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe("SWELLO");
  });
  it("exact old refund replay succeeds after authorization; a fresh key refuses", async () => {
    await debit(); await refund(0.5); await prepare();
    expect(await refund(0.5)).toMatchObject({ ok: true, duplicate: true, refundedCredits: 0.5 });
    await expect(db.$transaction(tx => refundCreditsInTx(tx, args("fresh")))).rejects.toMatchObject({ reason: "TRANSPORT_OWNED" });
    await expect(refund(1)).rejects.toMatchObject({ name: "IdempotencyPayloadMismatchError" });
    expect(await balance()).toBe(9);
  });
  it.each(["SWELLO", "FUTURE_PROVIDER"])("refuses new refund for %s", async transport => {
    await debit(); await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport: transport } });
    await expect(refund(1)).rejects.toMatchObject({ name: "ScheduledPostRefundRefusal", reason: "TRANSPORT_OWNED" });
    expect(await balance()).toBe(9);
  });
  it("refuses another owner's post even if caller has a debit reference", async () => {
    await debit(); await db.scheduledPost.update({ where: { id: postId }, data: { userId: admin } });
    await expect(refund(1)).rejects.toMatchObject({ reason: "OWNER_MISMATCH" }); expect(await balance()).toBe(9);
  });
  it("preserves a missing legacy post's reference-bound refund", async () => {
    await debit(); await db.scheduledPost.delete({ where: { id: postId } });
    expect(await refund(1)).toMatchObject({ ok: true, duplicate: false }); expect(await balance()).toBe(10);
  });
});
