import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/confirmation.mp4") }));
import { prisma as appDb } from "@/lib/prisma";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import * as claims from "@/lib/swello/authorized-claim";
import { confirmSwelloWarnings } from "@/lib/swello/confirmation-service";
import { recordSwelloAttempt, confirmSwelloScheduleReceipt } from "@/lib/swello/operation-journal";
import { assertCreditInvariant, postCreditEntryInTx } from "@/lib/credits/ledger";

const db = makeTestPrisma();
const uid = "swello-confirm-owner", admin = "swello-confirm-admin", cid = "swello-confirm-campaign";
const pid = "swello-confirm-post", vid = "swello-confirm-video", mid = "swello-confirm-mapping", aid = "swello-confirm-account";
async function clear() {
  await db.swelloConfirmationAttempt.deleteMany({ where: { operation: { scheduledPostId: pid } } });
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: pid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: mid } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: mid } });
  await db.connectedAccount.deleteMany({ where: { id: aid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Confirmation fixture", fulfilment: "BOOSTED" } });
  await db.swelloCreatorMapping.create({ data: { id: mid, creatorUserId: uid, campaignId: cid, remoteCreatorId: 9981, verifiedByUserId: admin } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "fixtures/confirmation.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, campaignId: cid, videoId: vid, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  await db.connectedAccount.create({ data: { id: aid, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: "partner:swello:9982", username: "fixture", provider: "PARTNER", accessToken: "", providerAccountId: "9982" } });
  await db.swelloAccountMapping.create({ data: { id: `${aid}-map`, creatorMappingId: mid, connectedAccountId: aid, remoteAccountId: 9982, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: aid } });
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function warning() {
  const authorized = await authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
  const original = await claims.claimAuthorizedSwelloSchedule(authorized.operationIds[0], uid);
  expect(original).toBeTruthy();
  const operation = await recordSwelloAttempt({ operationId: original!.id, attemptToken: original!.attemptToken!, outcome: "CONFIRMATION_REQUIRED", warningCodes: ["duplicate_video"], expectedRequestHash: original!.requestHash, expectedVersion: original!.version });
  return { original: original!, operation, input: { userId: uid, scheduledPostId: pid, operationId: operation.id, expectedVersion: operation.version } };
}
function receipt(init?: RequestInit) {
  const body = JSON.parse(String(init?.body));
  return Response.json({ data: { object: "schedule", content_id: 9983, video: { url: body.video_url, bytes: 1000, source_url: null }, posts: [{ id: "instagram_forced", platform: "instagram", account: "synthetic", account_id: body.accounts[0], status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }], warnings: [] } });
}
async function oneDebit() {
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
  expect(Number(account.balanceCredits)).toBe(9.5);
  await assertCreditInvariant(account.id);
}

describe("one-shot warning confirmation, real disposable PostgreSQL", () => {
  it("concurrent acknowledgements commit one unique attempt, one forced HTTP request and no second debit", async () => {
    const { operation, input } = await warning();
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(await db.swelloConfirmationAttempt.count({ where: { operationId: operation.id } })).toBe(1);
      expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).toMatchObject({ state: "ATTEMPTING" });
      expect(JSON.parse(String(init?.body))).toEqual({ ...(operation.requestBody as object), client_reference: operation.clientReference, force: true });
      return receipt(init);
    });
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => confirmSwelloWarnings(input, { fetch: fetcher })));
    expect(outcomes.every(result => ["IN_PROGRESS", "RECEIPT_PENDING"].includes(result.status))).toBe(true);
    expect(await confirmSwelloWarnings(input, { fetch: fetcher })).toEqual({ status: "RECEIPT_PENDING" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const attempt = await db.swelloConfirmationAttempt.findUniqueOrThrow({ where: { operationId: operation.id } });
    expect(attempt).toMatchObject({ state: "RECEIPT_PENDING", originalVersion: operation.version, requestHash: operation.requestHash });
    // Exercise the real database uniqueness constraint independently of the service locks.
    await expect(db.swelloConfirmationAttempt.create({ data: { operationId: operation.id, userId: uid, originalVersion: operation.version, requestHash: operation.requestHash, warningEvidence: {}, attemptToken: "duplicate-token", idempotencyKey: "duplicate-key" } })).rejects.toMatchObject({ code: "P2002" });
    await oneDebit();
  });

  it("a failed claim CAS rolls back the inserted attempt before HTTP and leaves consent usable", async () => {
    const { operation, input } = await warning();
    const validate = claims.validateSwelloScheduleClaimInTx;
    // Fault only the CAS result after the real proof and attempt INSERT. PostgreSQL
    // must roll back that INSERT when the service throws inside its transaction.
    vi.spyOn(claims, "validateSwelloScheduleClaimInTx").mockImplementationOnce(async (...args) => {
      const proof = await validate(...args);
      vi.spyOn(args[0].swelloOperation, "updateMany").mockResolvedValueOnce({ count: 0 });
      return proof;
    });
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => receipt(init));
    try { await expect(confirmSwelloWarnings(input, { fetch: fetcher })).rejects.toMatchObject({ reason: "STALE_CONFIRMATION" }); }
    finally { vi.restoreAllMocks(); }
    expect(fetcher).not.toHaveBeenCalled();
    expect(await db.swelloConfirmationAttempt.count({ where: { operationId: operation.id } })).toBe(0);
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).toMatchObject({ state: "CONFIRMATION_REQUIRED", version: operation.version, attemptToken: operation.attemptToken });
    expect(await confirmSwelloWarnings(input, { fetch: fetcher })).toEqual({ status: "RECEIPT_PENDING" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await oneDebit();
  });

  it("a late original response cannot replace the forced outcome after the token rotates", async () => {
    const { original, input } = await warning();
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => receipt(init));
    await confirmSwelloWarnings(input, { fetch: fetcher });
    await expect(recordSwelloAttempt({ operationId: original.id, attemptToken: original.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 9999, remotePostId: "instagram_late" })).rejects.toMatchObject({ reason: "STALE_ATTEMPT" });
    // B4 (1ac9da9bf): a validated forced receipt is confirmed at once.
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({ state: "RECEIPT_CONFIRMED", remoteContentId: 9983, remotePostId: "instagram_forced", receiptConfirmedAt: expect.any(Date) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await oneDebit();
  });

  it.each(["UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED"])("concurrent %s receipt evidence wins over a conflicting forced response", async state => {
    const { operation, input } = await warning();
    const scheduled = new Date(String((operation.requestBody as Record<string, unknown>).scheduled_for));
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const current = await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } });
      await recordSwelloAttempt({ operationId: current.id, attemptToken: current.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 9984, remotePostId: "instagram_reconciled", remoteScheduledFor: scheduled });
      if (state === "RECEIPT_CONFIRMED") await confirmSwelloScheduleReceipt({ operationId: current.id, clientReference: current.clientReference, remoteAccountId: current.remoteAccountId, remoteContentId: 9984, remotePostId: "instagram_reconciled" });
      if (state === "UNKNOWN") await db.swelloOperation.update({ where: { id: current.id }, data: { state: "UNKNOWN" } });
      return receipt(init);
    });
    expect(await confirmSwelloWarnings(input, { fetch: fetcher })).toEqual({ status: "RECEIPT_PENDING" });
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).toMatchObject({ state, remoteContentId: 9984, remotePostId: "instagram_reconciled", remoteScheduledFor: scheduled, receiptObservedAt: expect.any(Date) });
    expect(await db.swelloConfirmationAttempt.findUniqueOrThrow({ where: { operationId: operation.id } })).toMatchObject({ state: "RECEIPT_PENDING", completedAt: expect.any(Date) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await oneDebit();
  });
});
