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
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic"), headObject: vi.fn(async () => ({ contentType: "video/mp4", contentLength: 1000 })) }));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
const db = makeTestPrisma();
const uid = "swello-editor-fence-creator", admin = "swello-editor-fence-admin", cid = "swello-editor-fence-campaign", postId = "swello-editor-fence-post", videoId = "swello-editor-fence-video", creatorMapId = "swello-editor-fence-creator-map";
const input = () => ({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" as const });
const prepare = () => authorizeSwelloSchedule(input());
async function clear() {
  await db.editorEarning.deleteMany({ where: { request: { creatorUserId: uid } } });
  await db.editRequest.deleteMany({ where: { creatorUserId: uid } });
  await db.editorProfile.deleteMany({ where: { userId: admin } });
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: postId } });
  await db.scheduledPost.deleteMany({ where: { id: postId } });
  await db.video.deleteMany({ where: { userId: uid } });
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
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 9877, verifiedByUserId: admin } });
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-editor-fence.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [9878, 9879]) {
    const id = `swello-editor-fence-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  await db.editorProfile.create({ data: { userId: admin, active: true, globalScope: true, approvedAt: new Date() } });
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});

import { createEditRequest, deliverEditRequest, requestEditRevision, editDeliveryPrefix } from "@/lib/editor/requests";
import { acquireCreditAccountLock } from "@/lib/credits/tx";
vi.mock("@/lib/editor/notifications", () => ({ notifyEditorsRequestAvailable: vi.fn(async () => ({})), notifyCreatorRequestDelivered: vi.fn(async () => true), notifyEditorRevisionRequested: vi.fn(async () => true) }));
const intake = (linked = true) => createEditRequest({ creatorUserId: uid, plan: "PRO", referenceVideoId: "fixture-ref", ...(linked ? { scheduledPostId: postId } : {}) });
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
afterAll(async () => { await clear(); vi.unstubAllEnvs(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
async function seedRequest(status: "CLAIMED" | "DELIVERED", linked = true) {
  return db.editRequest.create({ data: { id: "swello-editor-fence-request", creatorUserId: uid, editorUserId: admin, scheduledPostId: linked ? postId : null, referenceVideoId: "fixture-ref", status, claimDeadlineAt: new Date(Date.now()+86400000), creditsCharged: 0, deliveredAssetPath: status === "DELIVERED" ? "prior-cut.mp4" : null } });
}
describe("linked legacy editor mutations respect publishing ownership", () => {
  it.each(["delivery", "revision"])("%s waits for ownership and refuses before request or media writes", async action => {
    const row = await seedRequest(action === "delivery" ? "CLAIMED" : "DELIVERED");
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const held = new Promise<void>(resolve => { entered = resolve; });
    const writer = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
      await tx.scheduledPost.update({ where: { id: postId }, data: { publishTransport: "SWELLO" } });
      entered();
      await gate;
    });
    await held;
    const result = action === "delivery"
      ? deliverEditRequest(row.id, admin, null, { assetPath: `${editDeliveryPrefix(row.id)}cut.mp4` })
      : requestEditRevision(row.id, uid, "Tighten the intro");
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%ScheduledPost%' AND query LIKE '%FOR UPDATE%'`;
      if (Number(rows[0].n) > 0) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    release();
    await writer;
    expect(await result).toMatchObject({ ok: false, status: 409 });
    expect(waiting).toBe(true);
    expect(await db.editRequest.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: row.status, deliveredAssetPath: row.deliveredAssetPath });
    expect(await db.editRequestRevision.count({ where: { editRequestId: row.id } })).toBe(0);
    expect(await db.video.count({ where: { userId: uid } })).toBe(1);
    expect(await balance()).toBe(10);
  });
  it.each(["SWELLO", "UNRECOGNIZED"])("%s intake refuses with no charge/job", async publishTransport => {
    await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport } });
    expect(await intake()).toMatchObject({ ok: false, status: 409, reason: "PUBLISHING_TRANSPORT_OWNED" });
    expect(await balance()).toBe(10);
    expect(await db.editRequest.count({ where: { creatorUserId: uid } })).toBe(0);
  });
  it("legacy linked and standalone intake still charge once and create a job", async () => {
    expect(await intake()).toMatchObject({ ok: true, creditsCharged: 4 });
    expect(await intake(false)).toMatchObject({ ok: true, creditsCharged: 4 });
    expect(await balance()).toBe(2);
  });
  it("authorization owns Post while waiting for credit: concurrent intake waits then refuses without its debit", async () => {
    let release!: () => void, held!: () => void;
    const ready = new Promise<void>(r => held = r), barrier = new Promise<void>(r => release = r);
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const blocker = db.$transaction(async tx => { await acquireCreditAccountLock(tx, account.id); held(); await barrier; }, { timeout: 15000 });
    await ready;
    const authorization = prepare();
    // Wait for the real authorization transaction to block on the credit lock.
    let waiting = false;
    for (let i=0; i<100; i++) {
      const rows = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock%'`;
      if (Number(rows[0].n)>0) { waiting=true; break; }
      await new Promise(r => setTimeout(r, 10));
    }
    if (!waiting) { release(); await blocker; throw new Error("authorization never reached held credit lock"); }
    let settled = false;
    const request = intake().then(r => { settled=true; return r; });
    await new Promise(r => setTimeout(r, 50));
    const blocked = !settled;
    release(); await blocker; await authorization;
    expect(blocked).toBe(true);
    expect(await request).toMatchObject({ ok: false, status: 409 });
    expect(await balance()).toBe(9);
    expect(await db.editRequest.count({ where: { creatorUserId: uid } })).toBe(0);
  });
  it.each(["SWELLO", "UNRECOGNIZED"])("%s delivery cannot flip request or attach video", async publishTransport => {
    const row = await seedRequest("CLAIMED");
    await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(await deliverEditRequest(row.id, admin, null, { assetPath: `${editDeliveryPrefix(row.id)}cut.mp4` })).toMatchObject({ ok: false, status: 409 });
    expect(await db.editRequest.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "CLAIMED", deliveredAssetPath: null });
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toEqual(before);
    expect(await db.video.count({ where: { userId: uid } })).toBe(1);
    expect(await db.editorEarning.count({ where: { editRequestId: row.id } })).toBe(0);
  });
  it.each([true, false])("legacy delivery and revision remain valid (linked=%s)", async linked => {
    const row = await seedRequest("CLAIMED", linked);
    const delivered = await deliverEditRequest(row.id, admin, null, { assetPath: `${editDeliveryPrefix(row.id)}cut.mp4` });
    expect(delivered).toMatchObject({ ok: true });
    expect((await db.editRequest.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("DELIVERED");
    expect(await requestEditRevision(row.id, uid, "Please tighten the intro")).toMatchObject({ ok: true });
    expect((await db.editRequest.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("CLAIMED");
    expect(await db.editRequestRevision.count({ where: { editRequestId: row.id } })).toBe(1);
  });
  it.each(["SWELLO", "UNRECOGNIZED"])("%s revision cannot insert feedback or detach cut", async publishTransport => {
    const row = await seedRequest("DELIVERED");
    await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport } });
    const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(await requestEditRevision(row.id, uid, "Please change the cut")).toMatchObject({ ok: false, status: 409 });
    expect((await db.editRequest.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("DELIVERED");
    expect(await db.editRequestRevision.count({ where: { editRequestId: row.id } })).toBe(0);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toEqual(before);
  });
});
