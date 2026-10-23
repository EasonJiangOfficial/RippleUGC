import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/owned-video?signature=synthetic") }));
const legacy = vi.hoisted(() => ({ queue: vi.fn(), sheet: vi.fn(), reminder: vi.fn() }));
const session = vi.hoisted(() => ({ userId: "swello-remote-cancel-creator" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: session.userId, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: legacy.queue }, enqueuePostReminder: legacy.reminder }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: legacy.sheet }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/email/approval-decision", () => ({ sendApprovalDecisionEmail: vi.fn() }));
import { prisma as appDb } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { debitCreditsInTx } from "@/lib/credits/debit";
import { scheduledPostChargeKey } from "@/lib/scheduling/hooks";
const db = makeTestPrisma();
const uid = "swello-remote-cancel-creator", admin = "swello-remote-cancel-admin", cid = "swello-remote-cancel-campaign", postId = "swello-remote-cancel-post", videoId = "swello-remote-cancel-video", creatorMapId = "swello-remote-cancel-creator-map";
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
}
beforeEach(async () => {
  session.userId = uid;
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
  vi.mocked(createSignedDownloadUrl).mockResolvedValue("https://storage.example.invalid/owned-video?signature=synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Atomic fixture", fulfilment: "BOOSTED", defaultHashtags: "#campaign" } });
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 8877, verifiedByUserId: admin } });
  await db.video.create({ data: { id: videoId, userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-remote-cancel.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, videoId, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [8878, 8879]) {
    const id = `swello-remote-cancel-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: creatorMapId, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});


import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { cancelPristineSwelloPost, cancelRemoteSwelloPost, finalizeRemoteSwelloCancellation } from "@/lib/swello/remote-cancellation";
import * as refunds from "@/lib/credits/refund";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
import { recordSwelloAttempt, confirmSwelloScheduleReceiptInTx } from "@/lib/swello/operation-journal";
import { DELETE } from "@/app/api/posts/[id]/route";
import { NextRequest } from "next/server";
const deleteRoute = (suffix = "") => DELETE(new NextRequest(`http://localhost/api/posts/${postId}${suffix}`, { method: "DELETE" }), { params: Promise.resolve({ id: postId }) });
async function accepted() {
  await authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
  const operations = await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } });
  for (const [index, op] of operations.entries()) await db.swelloOperation.update({ where: { id: op.id }, data: { state: "RECEIPT_CONFIRMED", remoteContentId: 9100 + index, remotePostId: `instagram_${9100 + index}`, firstAttemptAt: new Date(), attemptToken: `synthetic-${index}`, receiptConfirmedAt: new Date() } });
}
async function partial(state: "INTENT" | "UNKNOWN" | "ATTEMPTING" | "RECEIPT_PENDING") {
  await accepted();
  const sibling = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, remoteContentId: 9101 } });
  return db.swelloOperation.update({ where: { id: sibling.id }, data: {
    state, receiptConfirmedAt: null, ...(state === "RECEIPT_PENDING" ? {} : { remoteContentId: null, remotePostId: null }),
    ...(state === "INTENT" ? { firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null } : {}),
  } });
}
function response(contentId: number, outcome = "cancelled") {
  const row = { id: `instagram_${contentId}`, platform: "instagram", status: outcome };
  return new Response(JSON.stringify({ data: { object: "cancellation", content_id: contentId, changed: outcome === "cancelled" ? [row] : [], unchanged: outcome === "cancelled" ? [] : [{ ...row, reason: "synthetic unchanged" }], warnings: [] } }), { status: 200 });
}
function provider(outcome: (id: number) => string = () => "cancelled") {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    expect(init?.method).toBe("DELETE");
    const id = Number(String(url).split("/").at(-1));
    return response(id, outcome(id));
  });
}
const cancel = (fetcher: typeof fetch, userId = uid) => cancelRemoteSwelloPost({ userId, scheduledPostId: postId }, { fetch: fetcher });
async function balance() { return (await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber(); }
const pristine = () => authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
const localCancel = (userId = uid) => cancelPristineSwelloPost({ userId, scheduledPostId: postId });
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });
describe("remote cancellation with real journal and bounded refunds", () => {
  it.each([false, true])("Facebook partial cancellation preserves exact allocation and replay (legacy=%s)", async legacyFunding => {
    const accountId = "swello-remote-cancel-8878";
    await db.swelloAccountMapping.update({ where: { id: `${accountId}-map` }, data: { facebookLinked: true } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId, connectedAccountId: accountId }, data: { igFacebookCrosspost: true } });
    if (legacyFunding) await db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
    await accepted();
    expect(await balance()).toBe(legacyFunding ? 9 : 8.5);
    const ig = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, action: "SCHEDULE", accountMappingId: `${accountId}-map` } });
    expect(ig.requestBody).toMatchObject({ accounts: [8878], facebook_crosspost: true });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "SCHEDULE" } })).toBe(2);
    const fetcher = provider(id => id === ig.remoteContentId ? "cancelled" : "posted");
    await Promise.all([cancel(fetcher), cancel(fetcher)]);
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await balance()).toBe(9.5);
    const refund = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "REFUND" } });
    expect(refund).toHaveLength(1);
    expect(refund[0].amountCredits.toNumber()).toBe(legacyFunding ? 0.5 : 1);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(1);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
  });
  it("DELETE locally cancels pristine authorized intent and refunds once while dispatch is disabled", async () => {
    await authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
    const journal = await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", "");
    const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    expect((await deleteRoute()).status).toBe(200); expect((await deleteRoute()).status).toBe(200);
    expect(await balance()).toBe(10); expect(fetcher).not.toHaveBeenCalled();
    // K13: the request journal is kept; every intent is retired (REFUSED before
    // send, one NOT_LIVE row each), so the group is dead and no sweep settles it.
    const after = await db.swelloOperation.findMany({ where: { scheduledPostId: postId }, orderBy: { id: "asc" } });
    expect(after.filter(op => op.action === "SCHEDULE")).toEqual(journal.map(op => ({ ...op, state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", version: op.version + 1, updatedAt: expect.any(Date) })));
    expect(after.filter(op => op.action === "CANCEL").map(op => [op.state, op.refusalCode, op.remoteContentId])).toEqual([["CANCEL_CONFIRMED", "NOT_LIVE", null], ["CANCEL_CONFIRMED", "NOT_LIVE", null]]);
    expect(await db.video.count({ where: { id: videoId } })).toBe(1);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(2);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND", refId: postId } })).toBe(1);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
    await expect(claimAuthorizedSwelloSchedule(journal[0].id, uid)).rejects.toThrow();
  });
  it("serializes duplicate pristine DELETEs without duplicate refunds", async () => {
    await pristine(); const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    const results = await Promise.all([deleteRoute(), deleteRoute()]);
    expect(results.map(result => result.status)).toEqual([200, 200]); expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND", refId: postId } })).toBe(1); expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["UNKNOWN", "ATTEMPTING", "RECEIPT_PENDING", "CONFIRMATION_REQUIRED"])("never locally refunds a %s group", async state => {
    await pristine();
    await db.swelloOperation.updateMany({ where: { scheduledPostId: postId }, data: { state, firstAttemptAt: new Date(), attemptToken: "synthetic", ...(state === "CONFIRMATION_REQUIRED" ? { refusalCode: "NEEDS_CONFIRMATION" } : {}) } });
    await expect(localCancel()).rejects.toMatchObject({ reason: "INVALID_GROUP" }); expect(await balance()).toBe(9);
  });
  it.each(["attemptToken", "remoteScheduledFor", "receiptObservedAt", "remoteObservedAt", "remotePostedAt", "remoteStatus", "remoteUrl"])("rejects hidden prior evidence in INTENT: %s", async field => {
    await pristine(); await db.swelloOperation.updateMany({ where: { scheduledPostId: postId }, data: { [field]: field === "attemptToken" ? "synthetic" : field === "remoteStatus" ? "posted" : field === "remoteUrl" ? "https://instagram.com/p/fixture/" : new Date() } });
    await expect(localCancel()).rejects.toMatchObject({ reason: "INVALID_GROUP" }); expect(await balance()).toBe(9);
  });
  it.each(["tenant", "group", "mapping", "account-owner", "campaign-owner", "creator-owner"])("rejects pristine %s mismatch", async kind => {
    await pristine();
    if (kind === "group") { const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId } }); await db.swelloOperation.delete({ where: { id: op.id } }); }
    if (kind === "mapping") await db.swelloAccountMapping.update({ where: { id: "swello-remote-cancel-8878-map" }, data: { remoteAccountId: 9999 } });
    if (kind === "account-owner") await db.connectedAccount.update({ where: { id: "swello-remote-cancel-8878" }, data: { userId: admin } });
    if (kind === "campaign-owner") await db.campaign.update({ where: { id: cid }, data: { userId: admin } });
    if (kind === "creator-owner") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { creatorUserId: admin } });
    await expect(localCancel(kind === "tenant" ? admin : uid)).rejects.toThrow(); expect(await balance()).toBe(9);
    if (kind === "account-owner") await db.connectedAccount.update({ where: { id: "swello-remote-cancel-8878" }, data: { userId: uid } });
  });
  it.each(["PUBLISHED", "FAILED", "CANCELLED"])("refuses a terminal target %s inside a pristine scheduled group", async status => {
    await pristine(); await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { status: status as "PUBLISHED" | "FAILED" | "CANCELLED" } });
    await expect(localCancel()).rejects.toMatchObject({ reason: "TARGET_CHANGED" }); expect(await balance()).toBe(9);
  });
  it("rejects changed posting funding without cancelling or refunding", async () => {
    await pristine(); const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "DEBIT", amountCredits: -0.5, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: "synthetic-changed-post-debit" }));
    await expect(localCancel()).rejects.toMatchObject({ reason: "FUNDING_CHANGED" }); expect(await balance()).toBe(8.5);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
  });
  it("pristine refund failure rolls back transport, targets and cancellation", async () => {
    await pristine(); const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    vi.spyOn(refunds, "refundCreditsInTx").mockRejectedValueOnce(new Error("synthetic local refund rollback"));
    await expect(localCancel()).rejects.toThrow("synthetic local refund rollback");
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toEqual(before); expect(await balance()).toBe(9);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "SCHEDULED" } })).toBe(2);
    await localCancel(); expect(await balance()).toBe(10);
  });
  it("pristine empty-only DELETE preserves footage without refund", async () => {
    await pristine(); expect((await deleteRoute("?emptyOnly=1")).status).toBe(403); expect(await balance()).toBe(9);
    expect(await db.video.count({ where: { id: videoId } })).toBe(1);
  });
  it("pristine cancellation refuses an active editor without touching its request", async () => {
    await pristine();
    const request = await db.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "synthetic-reference", claimDeadlineAt: new Date(Date.now() + 86_400_000), status: "CLAIMED", editorUserId: admin, claimedAt: new Date(), creditsCharged: 4 } });
    await expect(localCancel()).rejects.toMatchObject({ reason: "EDITOR_ACTIVE" }); expect(await balance()).toBe(9);
    expect(await db.editRequest.findUniqueOrThrow({ where: { id: request.id } })).toEqual(request);
  });
  it("refunds only posting debit while preserving unrelated EDIT debit and media", async () => {
    await pristine(); const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "DEBIT", amountCredits: -2, refType: "EDIT_REQUEST", refId: "synthetic-completed-edit", idempotencyKey: "synthetic-edit-debit" }));
    await localCancel(); expect(await balance()).toBe(8);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND", refType: "EDIT_REQUEST" } })).toBe(0);
    expect(await db.video.count({ where: { id: videoId } })).toBe(1);
  });
  it("a winning claim prevents local refund", async () => {
    await pristine(); const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId } });
    await claimAuthorizedSwelloSchedule(op.id, uid);
    await expect(localCancel()).rejects.toMatchObject({ reason: "INVALID_GROUP" }); expect(await balance()).toBe(9);
  });
  it("concurrent claim waits for committed cancellation then refuses without HTTP authority", async () => {
    await pristine(); const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId } });
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), hold = new Promise<void>(resolve => { release = resolve; });
    const original = refunds.refundCreditsInTx;
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementationOnce(async (...args) => { entered(); await hold; return original(...args); });
    const cancellation = localCancel(); await started;
    const claim = claimAuthorizedSwelloSchedule(op.id, uid); const rejected = expect(claim).rejects.toThrow();
    try {
      let waiting = false;
      for (let i = 0; i < 60; i++) { const rows = await db.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%User%'`; if (rows[0].count > BigInt(0)) { waiting = true; break; } await new Promise(resolve => setTimeout(resolve, 10)); }
      expect(waiting).toBe(true);
    } finally { release(); }
    await cancellation; await rejected; expect(await balance()).toBe(10);
    // Never attempted; retired by the cancellation it waited for (K13).
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: op.id } })).toMatchObject({ state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", firstAttemptAt: null, attemptToken: null });
  });
  it("cancels confirmed targets beside a proven confirmation-required sibling, retiring it with its share and never retrying it", async () => {
    // Spec §2.6 (723971b4c, b801b7b34): a no-write 409 sibling is NOT live, so a
    // cancel retires it locally (REFUSED + a NOT_LIVE row) and returns its share
    // once; it is never re-sent, and a cancelled post can no longer be confirmed.
    const sibling = await partial("UNKNOWN"); const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    await recordSwelloAttempt({ operationId: sibling.id, attemptToken: sibling.attemptToken!, outcome: "CONFIRMATION_REQUIRED" });
    const res = await deleteRoute(); expect(res.status).toBe(200);
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(10);
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: sibling.id } })).toMatchObject({ state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", remoteContentId: null, remotePostId: null });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(2);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(2);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(2);
  });
  it.each(["code", "observed", "time", "token"])("rejects malformed confirmation-required evidence: %s", async field => {
    const sibling = await partial("UNKNOWN"); const fetcher = provider();
    await recordSwelloAttempt({ operationId: sibling.id, attemptToken: sibling.attemptToken!, outcome: "CONFIRMATION_REQUIRED" });
    await db.swelloOperation.update({ where: { id: sibling.id }, data: field === "code" ? { refusalCode: null } : field === "observed" ? { receiptObservedAt: new Date() } : field === "time" ? { remoteScheduledFor: new Date() } : { attemptToken: null } });
    await expect(cancel(fetcher)).rejects.toMatchObject({ reason: "INVALID_GROUP" });
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(0);
  });
  it.each(["UNKNOWN", "ATTEMPTING", "RECEIPT_PENDING"] as const)("cancels only confirmed siblings while %s retains its debit and identity", async state => {
    const sibling = await partial(state); const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    const res = await deleteRoute(); expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "SWELLO_CANCEL_PARTIAL", cancelledCount: 1, cancelled: false });
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: sibling.id } })).toMatchObject({ state, remoteContentId: sibling.remoteContentId, remotePostId: sibling.remotePostId });
    await cancel(fetcher); expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
  });
  it("durable cancellation intent blocks an unattempted sibling before DELETE completes", async () => {
    const sibling = await partial("INTENT");
    let entered!: () => void; let finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { finish = resolve; });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => { entered(); await held; return response(Number(String(url).split("/").at(-1))); });
    const cancellation = cancel(fetcher);
    await Promise.race([started, cancellation]);
    try {
      // Spec §2.6 (b801b7b34): the unsent sibling is retired in the stop-marker
      // transaction, BEFORE the DELETE: its target is cancelled (the claim's
      // source check refuses first) and the intent is REFUSED for good.
      await expect(claimAuthorizedSwelloSchedule(sibling.id, uid)).rejects.toMatchObject({ reason: "SOURCE_CHANGED" });
      expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: sibling.id } })).toMatchObject({ state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", firstAttemptAt: null, attemptToken: null });
    } finally { finish(); }
    await cancellation;
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(10);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(2);
  });
  it.each(["missing-token", "unpaired-id", "unconfirmed-receipt"])("malformed sibling %s cannot authorize partial cancellation", async kind => {
    const sibling = await partial("UNKNOWN"); const fetcher = provider();
    await db.swelloOperation.update({ where: { id: sibling.id }, data: kind === "missing-token" ? { attemptToken: null } : kind === "unpaired-id" ? { remoteContentId: 9101 } : { receiptConfirmedAt: new Date() } });
    await expect(cancel(fetcher)).rejects.toMatchObject({ reason: "INVALID_GROUP" });
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(0);
  });
  it("a late in-flight receipt can be confirmed then cancelled without replaying its schedule", async () => {
    const intent = await partial("INTENT"); const fetcher = provider();
    const sibling = (await claimAuthorizedSwelloSchedule(intent.id, uid))!;
    expect(sibling.state).toBe("ATTEMPTING");
    await cancel(fetcher); expect(await balance()).toBe(9.5);
    await recordSwelloAttempt({ operationId: sibling.id, attemptToken: sibling.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 9101, remotePostId: "instagram_9101" });
    await db.$transaction(tx => confirmSwelloScheduleReceiptInTx(tx, { operationId: sibling.id, clientReference: sibling.clientReference, remoteAccountId: sibling.remoteAccountId, remoteContentId: 9101, remotePostId: "instagram_9101" }));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("CANCELLED");
  });
  it("partial cancellation proof recovers while disabled after refund rollback without touching unknown sibling", async () => {
    const sibling = await partial("UNKNOWN"); const fetcher = provider();
    const original = refunds.refundCreditsInTx;
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementationOnce(async () => { throw new Error("synthetic refund rollback"); }).mockImplementation(original);
    await expect(cancel(fetcher)).rejects.toThrow("synthetic refund rollback");
    expect(await balance()).toBe(9);
    const proof = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, state: "CANCEL_OBSERVED" } });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", "");
    await finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, proof.id);
    await finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, proof.id);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: sibling.id } })).toMatchObject({ state: "UNKNOWN", remoteContentId: null, remotePostId: null });
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: proof.id } })).toMatchObject({ action: "CANCEL", state: "CANCEL_CONFIRMED" });
  });
  it("stop-marker batch failure rolls back every marker before any HTTP", async () => {
    await accepted(); const fetcher = provider();
    await db.$executeRawUnsafe(`CREATE FUNCTION swello_partial_cancel_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."scheduledPostId" = 'swello-remote-cancel-post' AND NEW.action = 'CANCEL' AND EXISTS (SELECT 1 FROM "SwelloOperation" WHERE "scheduledPostId" = NEW."scheduledPostId" AND action = 'CANCEL') THEN RAISE EXCEPTION 'synthetic marker failure'; END IF; RETURN NEW; END $$`);
    try {
      await db.$executeRawUnsafe('CREATE TRIGGER swello_partial_cancel_fail BEFORE INSERT ON "SwelloOperation" FOR EACH ROW EXECUTE FUNCTION swello_partial_cancel_fail()');
      await expect(cancel(fetcher)).rejects.toThrow("synthetic marker failure");
      expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(0);
      expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS swello_partial_cancel_fail ON "SwelloOperation"');
      await db.$executeRawUnsafe('DROP FUNCTION swello_partial_cancel_fail()');
    }
  });
  it("DELETE mounts real coordinator outside transactions and duplicate calls do not resend", async () => {
    await accepted();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      await db.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE NOWAIT`; });
      return response(Number(String(url).split("/").at(-1)));
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await deleteRoute()).status).toBe(200);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", "");
    expect((await deleteRoute()).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
    expect(await db.video.count({ where: { id: videoId } })).toBe(1);
    expect(legacy.queue).not.toHaveBeenCalled(); expect(legacy.sheet).not.toHaveBeenCalled();
  });
  it("DELETE returns actionable partial result, never full success", async () => {
    await accepted(); const fetcher = provider(id => id === 9100 ? "cancelled" : "posted"); vi.stubGlobal("fetch", fetcher);
    const res = await deleteRoute(); expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "SWELLO_CANCEL_PARTIAL", refreshRequired: true, cancelled: false });
    expect(await balance()).toBe(9.5);
  });
  it("DELETE refuses foreign tenant and emptyOnly footage without provider calls", async () => {
    await accepted(); const fetcher = provider(); vi.stubGlobal("fetch", fetcher);
    session.userId = admin; expect((await deleteRoute()).status).toBe(404);
    session.userId = uid; expect((await deleteRoute("?emptyOnly=1")).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
  });
  it("pre-send editor hold refuses while stored proof can finalize after a later edit hold", async () => {
    await accepted(); const fetcher = provider();
    // Owner, 2026-10-13 (#1779): the Editing column is a label. The named job's
    // clock is the hold, so the cancel refuses only while the clock is set.
    await db.scheduledPost.update({ where: { id: postId }, data: { creativePhase: "EDITING", editDeliveryDueAt: new Date(Date.now() + 86_400_000) } });
    await expect(cancel(fetcher)).rejects.toMatchObject({ reason: "EDITOR_ACTIVE" });
    expect(fetcher).not.toHaveBeenCalled();
    // The job ends; the card stays in Editing and holds nothing.
    await db.scheduledPost.update({ where: { id: postId }, data: { editDeliveryDueAt: null } });
    const original = refunds.refundCreditsInTx;
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementationOnce(async () => { throw new Error("synthetic failure"); }).mockImplementation(original);
    await expect(cancel(fetcher)).rejects.toThrow("synthetic failure");
    const edit = await db.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "synthetic-reference", claimDeadlineAt: new Date(Date.now() + 86_400_000), status: "CLAIMED", editorUserId: admin, claimedAt: new Date(), creditsCharged: 4 } });
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "DEBIT", amountCredits: -4, refType: "EDIT_REQUEST", refId: edit.id, action: "EDIT", idempotencyKey: `${uid}:edit` }));
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", ""); vi.stubGlobal("fetch", fetcher);
    const res = await deleteRoute("?emptyOnly=1");
    expect(res.status).toBe(409); expect(await res.json()).toMatchObject({ code: "SWELLO_CANCEL_PARTIAL", refreshRequired: true });
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(5.5);
    expect(await db.editRequest.findUniqueOrThrow({ where: { id: edit.id } })).toMatchObject({ status: "CLAIMED", creditsCharged: 4 });
    expect(await db.creditLedgerEntry.count({ where: { refType: "EDIT_REQUEST", refId: edit.id, type: "REFUND" } })).toBe(0);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ videoId, creativePhase: "EDITING", status: "SCHEDULED" });
  });
  it("transactional constraint replacement failure restores the original check", async () => {
    await accepted();
    await expect(db.$transaction(async tx => {
      await tx.$executeRawUnsafe('ALTER TABLE "SwelloOperation" DROP CONSTRAINT "SwelloOperation_state_check"');
      await tx.$executeRawUnsafe('ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_state_check" CHECK (false)');
    })).rejects.toThrow();
    await expect(db.swelloOperation.updateMany({ where: { scheduledPostId: postId }, data: { state: "BOGUS" } })).rejects.toThrow();
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "RECEIPT_CONFIRMED" } })).toBe(2);
  });
  it.each(["footage", "editor"])("concurrent %s writer wins Post lock and pre-send guard rechecks committed state", async kind => {
    await accepted();
    if (kind === "footage") await db.scheduledPost.update({ where: { id: postId }, data: { videoId: null } });
    const fetcher = provider();
    let release!: () => void; let locked!: () => void;
    const held = new Promise<void>(resolve => { locked = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const writer = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${postId} FOR UPDATE`;
      locked(); await barrier;
      if (kind === "footage") await tx.scheduledPost.update({ where: { id: postId }, data: { videoId } });
      else await tx.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "synthetic-reference", claimDeadlineAt: new Date(Date.now() + 86_400_000), status: "CLAIMED", editorUserId: admin, claimedAt: new Date(), creditsCharged: 4 } });
    });
    await held;
    const pending = cancelRemoteSwelloPost({ userId: uid, scheduledPostId: postId, emptyOnly: kind === "footage" }, { fetch: fetcher });
    const assertion = expect(pending).rejects.toMatchObject({ reason: kind === "footage" ? "HAS_FOOTAGE" : "EDITOR_ACTIVE" });
    release(); await writer; await assertion;
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
  });
  it("switch off after first response finalizes proof but never claims or sends sibling", async () => {
    await accepted();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
      return response(Number(String(url).split("/").at(-1)));
    });
    expect((await cancel(fetcher)).status).toBe("DISABLED");
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "CANCEL" } })).toBe(2);
    expect(await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, action: "CANCEL", state: "INTENT" } })).toMatchObject({ firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode: "CANCELLATION_REQUESTED" });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const resumed = provider(); await cancel(resumed); await cancel(resumed);
    expect(resumed).toHaveBeenCalledTimes(1); expect(await balance()).toBe(10);
  });
  it("migration preserves schedule states but rejects cross-action cancellation states", async () => {
    await accepted();
    const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId } });
    await expect(db.swelloOperation.update({ where: { id: op.id }, data: { state: "CANCEL_CONFIRMED" } })).rejects.toThrow();
    await expect(db.swelloOperation.update({ where: { id: op.id }, data: { action: "BOGUS" } })).rejects.toThrow();
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: op.id } })).state).toBe("RECEIPT_CONFIRMED");
  });
  it("wrong remote identity is unknown, never a local cancellation", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response(9999));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(0);
  });
  it("stale local publication blocks refund even after a valid remote cancellation", async () => {
    await accepted();
    // Block the first dispatched target, not an arbitrary database row: a
    // different valid sibling is allowed its own independent refund.
    const first = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, action: "SCHEDULE" }, orderBy: { id: "asc" }, include: { accountMapping: true } });
    const target = await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: postId, connectedAccountId: first.accountMapping.connectedAccountId! } });
    await db.postTarget.update({ where: { id: target.id }, data: { publishedAt: new Date() } });
    // The published target's proof is settled CANCEL_UNCHANGED with no refund
    // (no longer refused TARGET_CHANGED and left CANCEL_OBSERVED for every tick).
    const { results } = await cancel(provider());
    const blocked = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, action: "CANCEL", requestBody: { path: ["scheduleOperationId"], equals: first.id } } });
    expect(blocked).toMatchObject({ state: "CANCEL_UNCHANGED", refusalCode: "ALREADY_PUBLISHED" });
    expect(results).toContainEqual({ operationId: blocked.id, status: "CANCEL_UNCHANGED" });
    expect(await db.creditLedgerEntry.count({ where: { idempotencyKey: `swello:remote-cancel:${blocked.id}` } })).toBe(0);
    expect(await db.postTarget.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({ status: target.status });
    expect(await balance()).toBe(9.5);
    await cancel(provider());
    expect(await balance()).toBe(9.5);
  });
  it("unrelated ledger changes prevent refund and keep durable proof for repair", async () => {
    await accepted();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "REFUND", amountCredits: 0.5, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: "synthetic-old-refund" }));
    await expect(cancel(provider())).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
    expect(await balance()).toBe(9.5);
  });
  it("requires at least one confirmed original target and the correct tenant", async () => {
    const fetcher = provider();
    const { operationIds } = await authorizeSwelloSchedule({ userId: uid, scheduledPostId: postId, revision: 1, transport: "SWELLO" });
    await expect(cancel(fetcher, admin)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    // Spec §2.3/§2.6 (b801b7b34): unsent INTENTs are not live and are retired
    // locally (next test). A group whose every sibling is IN FLIGHT with no
    // receipt still has nothing to cancel.
    for (const [index, id] of operationIds.entries()) await db.swelloOperation.update({ where: { id }, data: { state: "UNKNOWN", firstAttemptAt: new Date(), attemptToken: `synthetic-${index}` } });
    await expect(cancel(fetcher)).rejects.toMatchObject({ reason: "GROUP_NOT_CONFIRMED" });
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
  });
  it("retires a never-sent group locally, refunds each share once, and never calls Swello", async () => {
    // Spec §2.3/§2.5: the deadline sweep and a denial cancel through here, so
    // an all-INTENT group is taken off with its credits back.
    const fetcher = provider();
    await pristine();
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(10);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, action: "SCHEDULE", state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND" } })).toBe(2);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(2);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(2);
  });
  it("concurrent cancellation sends each DELETE once and refunds exactly once", async () => {
    await accepted(); const fetcher = provider();
    await Promise.all([cancel(fetcher), cancel(fetcher)]);
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(2);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO" });
  });
  it.each(["posted", "in progress"])("preserves unchanged %s target and refunds only its cancelled sibling", async status => {
    await accepted(); const fetcher = provider(id => id === 9100 ? "cancelled" : status);
    await cancel(fetcher);
    expect(await balance()).toBe(9.5);
    expect(await db.postTarget.count({ where: { scheduledPostId: postId, status: "CANCELLED" } })).toBe(1);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
  });
  it("allows cancellation after campaign and account deactivation", async () => {
    await accepted();
    await db.campaign.update({ where: { id: cid }, data: { archivedAt: new Date(), fulfilment: "NORMAL" } });
    await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: creatorMapId }, data: { schedulable: false } });
    await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: new Date() } });
    await db.connectedAccount.updateMany({ where: { userId: uid }, data: { disconnectedAt: new Date() } });
    await cancel(provider()); expect(await balance()).toBe(10);
  });
  it.each(["campaign", "account", "mapping"])("refuses fresh %s tenant rebinding before HTTP", async kind => {
    await accepted(); const fetcher = provider();
    if (kind === "campaign") await db.campaign.update({ where: { id: cid }, data: { userId: admin } });
    if (kind === "account") await db.connectedAccount.updateMany({ where: { userId: uid }, data: { userId: admin } });
    if (kind === "mapping") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { creatorUserId: admin } });
    await expect(cancel(fetcher)).rejects.toThrow(); expect(fetcher).not.toHaveBeenCalled(); expect(await balance()).toBe(9);
    // Restore ownership solely for fixture cleanup.
    if (kind === "account") await db.connectedAccount.updateMany({ where: { campaignId: cid }, data: { userId: uid } });
  });
  it("423 locked is a known rejection without refund or retry", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ error: { code: "locked", message: "synthetic" } }), { status: 423 }));
    await cancel(fetcher); await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_LOCKED" } })).toBe(2);
  });
  it("timeout stays unknown and unrefunded; it is re-sent only after its lease, and refunded once proven (K2)", async () => {
    await accepted(); const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic lost response"));
    await cancel(fetcher); await cancel(fetcher);
    // Inside the lease the DELETE may still be on the wire: never re-sent.
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(9);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_UNKNOWN" } })).toBe(2);
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    try {
      // Past it, a DELETE (unlike a POST) is safe to send again.
      vi.setSystemTime(Date.now() + 31_000);
      await cancel(fetcher);
      expect(fetcher).toHaveBeenCalledTimes(4); expect(await balance()).toBe(9);
      vi.setSystemTime(Date.now() + 31_000);
      const answered = provider();
      await cancel(answered); await cancel(answered);
      expect(answered).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
      expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_CONFIRMED" } })).toBe(2);
    } finally { vi.useRealTimers(); }
  });
  it("durable proof survives refund failure and retries local finalization only", async () => {
    await accepted(); const fetcher = provider();
    const original = refunds.refundCreditsInTx;
    vi.spyOn(refunds, "refundCreditsInTx").mockImplementationOnce(async () => {
      expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).publishTransport).toBe("SWELLO");
      throw new Error("synthetic refund persistence failure");
    }).mockImplementation(original);
    await expect(cancel(fetcher)).rejects.toThrow("synthetic refund persistence failure");
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId, state: "CANCEL_OBSERVED" } })).toBe(1);
    expect(await balance()).toBe(9);
    const proof = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: postId, state: "CANCEL_OBSERVED" } });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false"); vi.stubEnv("SWELLO_API_KEY", "");
    await expect(finalizeRemoteSwelloCancellation({ userId: admin, scheduledPostId: postId }, proof.id)).rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, "wrong-operation")).rejects.toMatchObject({ reason: "INVALID_GROUP" });
    await finalizeRemoteSwelloCancellation({ userId: uid, scheduledPostId: postId }, proof.id);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(await balance()).toBe(9.5);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
    await cancel(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(await balance()).toBe(10);
  });
});
