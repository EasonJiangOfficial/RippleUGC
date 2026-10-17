import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
import { prisma as appDb } from "@/lib/prisma";
import { claimSwelloOperation, confirmSwelloScheduleReceipt, prepareSwelloOperation, recordSwelloAttempt, prepareSwelloOperationInTx } from "@/lib/swello/operation-journal";
import { reconcileObservedSwelloReceipts } from "@/lib/swello/receipt-reconciliation";
import { buildSwelloScheduleSnapshotInTx } from "@/lib/swello/schedule-snapshot";
import { adminConnectAccountToCampaign } from "@/lib/connected-account/admin-connect";
import { syncVerifiedSwelloAccounts } from "@/lib/swello/account-mapping";
import { loadSwelloTargetTimes, loadSwelloTargetDetails, providerTimesForPost } from "@/lib/swello/target-schedule";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "@/lib/swello/operation-journal";
const db = makeTestPrisma();
const uid = "swello-journal-creator", admin = "swello-journal-admin", cid = "swello-journal-campaign", postId = "swello-journal-post", mapId = "swello-journal-map", accountId = "swello-journal-account", creatorMapId = "swello-journal-creator-map";
const now = new Date("2026-09-07T12:00:00Z");
const input = () => ({ userId: uid, scheduledPostId: postId, accountMappingId: mapId, action: "SCHEDULE" as const, revision: 1, requestBody: { caption: "fixture", accounts: [7788], scheduled_for: "2026-09-08T12:00:00Z" } });
const prepare = () => prepareSwelloOperation(input());
async function clear() {
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: postId } });
  await db.editRequest.deleteMany({ where: { scheduledPostId: postId } });
  await db.scheduledPost.deleteMany({ where: { id: postId } });
  await db.video.deleteMany({ where: { id: { in: ["swello-final-fixture", "swello-edited-fixture"] } } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: creatorMapId } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: creatorMapId } });
  await db.adminAccountConnection.deleteMany({ where: { creatorUserId: uid } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { userId: { in: [uid, admin] } } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeAll(async () => { await db.$connect(); });
beforeEach(async () => {
  await clear();
  await db.user.createMany({ data: [{ id: uid, email: "swello-journal-creator@example.invalid", role: "CREATOR" }, { id: admin, email: "swello-journal-admin@example.invalid", role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Journal fixture", fulfilment: "BOOSTED" } });
  await db.connectedAccount.create({ data: { id: accountId, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: "partner:swello:7788", username: "fixture", provider: "PARTNER", accessToken: "", providerAccountId: "7788" } });
  await db.swelloCreatorMapping.create({ data: { id: creatorMapId, creatorUserId: uid, campaignId: cid, remoteCreatorId: 7787, verifiedByUserId: admin } });
  await db.swelloAccountMapping.create({ data: { id: mapId, creatorMappingId: creatorMapId, connectedAccountId: accountId, remoteAccountId: 7788, platform: "INSTAGRAM", schedulable: true, observedAt: now } });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, campaignId: cid, description: "fixture", scheduledAt: now } });
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
const proof = (operation: { id: string; clientReference: string }) => ({ operationId: operation.id, clientReference: operation.clientReference, remoteAccountId: 7788, remoteContentId: 991, remotePostId: "remote-post" });
async function attempted() { const operation = await prepare(); return (await claimSwelloOperation(operation.id, uid, now))!; }

describe("Swello operation journal, disposable real PostgreSQL", () => {
  it("persists no-write confirmation without replay, replacement or receipt promotion", async () => {
    const operation = await attempted();
    const saved = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "CONFIRMATION_REQUIRED" }, now);
    expect(saved).toMatchObject({ state: "CONFIRMATION_REQUIRED", refusalCode: "NEEDS_CONFIRMATION", remotePostId: null, remoteContentId: null });
    expect(await reconcileObservedSwelloReceipts({ apiKey: "synthetic-key" })).toMatchObject({ checked: 0, requests: 0 });
    expect((await prepare()).id).toBe(operation.id);
    expect(await claimSwelloOperation(operation.id, uid, new Date(+now + 31_000))).toBeNull();
    await expect(prepareSwelloOperation({ ...input(), revision: 2 })).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
    await expect(confirmSwelloScheduleReceipt(proof(operation))).rejects.toMatchObject({ reason: "RECEIPT_MISMATCH" });
    await expect(recordSwelloAttempt({ operationId: operation.id, attemptToken: "foreign", outcome: "UNKNOWN" })).rejects.toMatchObject({ reason: "STALE_ATTEMPT" });
    for (const outcome of ["UNKNOWN", "REFUSED", "RECEIPT_PENDING"] as const) {
      const result = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome, ...(outcome === "RECEIPT_PENDING" ? { remoteContentId: 991, remotePostId: "remote-post" } : {}) });
      expect(result.state).toBe("CONFIRMATION_REQUIRED"); expect(result.version).toBe(saved.version);
    }
  });
  it("never downgrades existing receipt evidence to a late warning", async () => {
    const operation = await attempted();
    await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote-post" });
    expect((await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "CONFIRMATION_REQUIRED" })).state).toBe("RECEIPT_PENDING");
  });
  it("constrains confirmation to SCHEDULE and rolls back invalid state changes", async () => {
    const operation = await attempted();
    await expect(db.$transaction(async tx => {
      await tx.scheduledPost.update({ where: { id: postId }, data: { description: "must roll back" } });
      await tx.swelloOperation.update({ where: { id: operation.id }, data: { action: "CANCEL", state: "CONFIRMATION_REQUIRED" } });
    })).rejects.toThrow();
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).description).toBe("fixture");
    for (const state of ["CANCEL_ATTEMPTING", "CANCEL_UNKNOWN", "CANCEL_OBSERVED", "CANCEL_CONFIRMED", "CANCEL_LOCKED", "CANCEL_UNCHANGED"]) {
      await db.swelloOperation.update({ where: { id: operation.id }, data: { action: "CANCEL", state } });
    }
    await expect(db.swelloOperation.update({ where: { id: operation.id }, data: { action: "PATCH", state: "CONFIRMATION_REQUIRED" } })).rejects.toThrow();
    await expect(recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "CONFIRMATION_REQUIRED" })).rejects.toMatchObject({ reason: "INVALID_INPUT" });
  });
  it("rolls back a failed constraint replacement without dropping the installed guard", async () => {
    await attempted();
    const definition = () => db.$queryRaw<Array<{ definition: string }>>`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='SwelloOperation_state_check'`;
    const before = await definition();
    await expect(db.$transaction(async tx => {
      await tx.$executeRawUnsafe('ALTER TABLE "SwelloOperation" DROP CONSTRAINT "SwelloOperation_state_check"');
      await tx.$executeRawUnsafe('ALTER TABLE "SwelloOperation" ADD CONSTRAINT "SwelloOperation_state_check" CHECK (false)');
    })).rejects.toThrow();
    expect(await definition()).toEqual(before);
    expect(before[0].definition).toContain("CONFIRMATION_REQUIRED");
  });
  it("chosen-time projection excludes foreign owners, hidden targets and reassigned accounts", async () => {
    const operation = await attempted();
    const time = new Date("2026-09-08T12:17:00Z");
    await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote", remoteScheduledFor: time });
    const target = await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: accountId } });
    const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
    const source = { kind: "ripple-swello-source-v2", userId: uid, scheduledPostId: postId, campaignId: cid, video: { id: "fixture" }, targets: [{ targetId: target.id, connectedAccountId: accountId, accountMappingId: mapId, remoteAccountId: 7788, platform: "INSTAGRAM" }] };
    await db.swelloOperation.update({ where: { id: operation.id }, data: { authorizationSnapshot: {
      kind: "ripple-swello-authorized-v1", groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1", revision: 1, source, sourceHash: hash(source), expectedOperationCount: 1, operationIds: [operation.id], operationHashes: { [operation.id]: operation.requestHash }, media: { issuedAt: now.toISOString(), expiresAt: new Date(+now + 3_600_000).toISOString(), sourceHash: hash(source.video) }, credit: { accountId: "fixture", required: 0.5, charged: 0.5, refunded: 0 },
    } } });
    await db.scheduledPost.update({ where: { id: postId }, data: { publishTransport: "SWELLO" } });
    const scope = { id: postId, userId: uid, campaignId: cid, publishTransport: "SWELLO", visibleAccountIds: [accountId] };
    const visible = await loadSwelloTargetTimes([scope]);
    expect(visible.get(postId)?.get(accountId)).toBe(time.toISOString());
    expect(providerTimesForPost(visible, postId)).toEqual([time.toISOString()]);
    await db.swelloOperation.update({ where: { id: operation.id }, data: { state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remoteUrl: "https://www.instagram.com/reel/verified/?token=secret", remotePostedAt: time, remoteObservedAt: new Date(+time + 60_000) } });
    await db.postTarget.update({ where: { id: target.id }, data: { status: "PUBLISHED", publishedAt: time, providerPostId: "remote" } });
    expect((await loadSwelloTargetDetails([scope])).get(postId)?.get(accountId)).toMatchObject({ providerStatus: "posted", providerPermalink: "https://www.instagram.com/reel/verified/" });
    await db.postTarget.update({ where: { id: target.id }, data: { providerPostId: "foreign-native-id" } });
    expect((await loadSwelloTargetDetails([scope])).get(postId)?.get(accountId)?.providerPermalink).toBeNull();
    for (const remoteStatus of ["failed", "assigned"]) {
      await db.swelloOperation.update({ where: { id: operation.id }, data: { remoteStatus } });
      await db.postTarget.update({ where: { id: target.id }, data: { status: remoteStatus === "failed" ? "FAILED" : "SCHEDULED" } });
      expect((await loadSwelloTargetDetails([scope])).get(postId)?.get(accountId)?.providerStatus).toBeNull();
    }
    await db.swelloOperation.update({ where: { id: operation.id }, data: { remoteStatus: "posted" } });
    await db.postTarget.update({ where: { id: target.id }, data: { providerPostId: "remote", status: "CANCELLED" } });
    expect((await loadSwelloTargetDetails([scope])).get(postId)?.get(accountId)?.providerStatus).toBeNull();
    expect(await loadSwelloTargetTimes([{ ...scope, userId: admin }])).toEqual(new Map());
    expect(await loadSwelloTargetTimes([{ ...scope, visibleAccountIds: [] }])).toEqual(new Map());
    expect(await loadSwelloTargetTimes([{ ...scope, visibleAccountIds: ["hidden"] }])).toEqual(new Map());
    await db.swelloAccountMapping.update({ where: { id: mapId }, data: { remoteAccountId: 7790 } });
    expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
    await db.swelloAccountMapping.update({ where: { id: mapId }, data: { remoteAccountId: 7788 } });
    await db.postTarget.delete({ where: { id: target.id } });
    const replacement = await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: accountId } });
    expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
    await db.postTarget.delete({ where: { id: replacement.id } });
    await db.postTarget.create({ data: { id: target.id, scheduledPostId: postId, connectedAccountId: accountId } });
    await db.connectedAccount.update({ where: { id: accountId }, data: { userId: admin } });
    expect(await loadSwelloTargetTimes([scope])).toEqual(new Map());
    // The restricted viewer uses the same fresh owner fence without identity output.
    expect(providerTimesForPost(await loadSwelloTargetTimes([{ ...scope, visibleAccountIds: undefined }]), postId)).toEqual([]);
  });
  it("keeps distinct sibling provider times without changing requested time or source", async () => {
    const first = await attempted();
    await db.connectedAccount.create({ data: { id: `${accountId}-second`, userId: uid, campaignId: cid, platform: "TIKTOK", platformUserId: "partner:swello:7789", username: "fixture2", provider: "PARTNER", accessToken: "", providerAccountId: "7789" } });
    await db.swelloAccountMapping.create({ data: { id: `${mapId}-second`, creatorMappingId: creatorMapId, connectedAccountId: `${accountId}-second`, remoteAccountId: 7789, platform: "TIKTOK", schedulable: true, observedAt: now } });
    const sibling = await prepareSwelloOperation({ ...input(), accountMappingId: `${mapId}-second`, requestBody: { ...input().requestBody, accounts: [7789] } });
    const second = (await claimSwelloOperation(sibling.id, uid, now))!;
    const times = [new Date("2026-09-08T12:17:00Z"), new Date("2026-09-08T11:41:00Z")];
    for (const [i, operation] of [first, second].entries()) {
      const saved = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991 + i, remotePostId: `remote-${i}`, remoteScheduledFor: times[i] }, now);
      expect(saved.remoteScheduledFor).toEqual(times[i]);
      expect(saved.requestHash).toBe(operation.requestHash); expect(saved.requestBody).toEqual(operation.requestBody);
    }
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).scheduledAt).toEqual(now);
  });
  it("stale attempts and mismatched receipts cannot overwrite a recorded provider time", async () => {
    const operation = await attempted();
    const time = new Date("2026-09-08T12:17:00Z");
    const receipt = { operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING" as const, remoteContentId: 991, remotePostId: "remote", remoteScheduledFor: time };
    await recordSwelloAttempt(receipt, now);
    await expect(recordSwelloAttempt({ ...receipt, attemptToken: "stale", remoteScheduledFor: now })).rejects.toMatchObject({ reason: "STALE_ATTEMPT" });
    await expect(recordSwelloAttempt({ ...receipt, remotePostId: "foreign", remoteScheduledFor: now })).rejects.toMatchObject({ reason: "RECEIPT_MISMATCH" });
    await expect(recordSwelloAttempt({ ...receipt, remoteScheduledFor: now })).rejects.toMatchObject({ reason: "RECEIPT_MISMATCH" });
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).remoteScheduledFor).toEqual(time);
    expect((await recordSwelloAttempt({ ...receipt, remoteScheduledFor: undefined })).remoteScheduledFor).toEqual(time);
  });
  it("invalid provider time is refused before any receipt is written", async () => {
    const operation = await attempted();
    await expect(recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote", remoteScheduledFor: new Date("invalid") })).rejects.toMatchObject({ reason: "INVALID_INPUT" });
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).state).toBe("ATTEMPTING");
  });
  it("eight concurrent submissions share one immutable operation/reference/key and only one lease", async () => {
    const operations = await Promise.all(Array.from({ length: 8 }, prepare));
    expect(new Set(operations.map(o => o.id)).size).toBe(1);
    expect(new Set(operations.map(o => o.idempotencyKey)).size).toBe(1);
    const claims = await Promise.all(operations.map(o => claimSwelloOperation(o.id, uid, now)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(1);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(0);
  });
  it("reordered JSON replays, but changed request under same revision is refused", async () => {
    const operation = await prepare();
    const replay = await prepareSwelloOperation({ ...input(), requestBody: { scheduled_for: "2026-09-08T12:00:00Z", accounts: [7788], caption: "fixture" } });
    expect(replay.id).toBe(operation.id);
    await expect(prepareSwelloOperation({ ...input(), requestBody: { caption: "changed" } })).rejects.toMatchObject({ reason: "PAYLOAD_CHANGED" });
    await expect(prepareSwelloOperation({ ...input(), revision: 2 })).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
  });
  it("crash after attempt claim becomes unknown and never issues a second lease", async () => {
    const operation = await attempted();
    expect(await claimSwelloOperation(operation.id, uid, new Date(+now + 30_000))).toBeNull();
    const unknown = await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } });
    expect(unknown.state).toBe("UNKNOWN");
    expect(unknown.idempotencyKey).toBe(operation.idempotencyKey);
    expect(await claimSwelloOperation(operation.id, uid, new Date(+now + 31 * 86_400_000))).toBeNull();
  });
  it("accepts the same late receipt after a 30-second lease expires during a minute-long provider call", async () => {
    const operation = await attempted();
    expect(await claimSwelloOperation(operation.id, uid, new Date(+now + 31_000))).toBeNull();
    const late = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote-post" }, new Date(+now + 60_000));
    expect(late.state).toBe("RECEIPT_PENDING"); expect(late.attemptToken).toBe(operation.attemptToken);
    expect(await claimSwelloOperation(operation.id, uid, new Date(+now + 61_000))).toBeNull();
    expect((await confirmSwelloScheduleReceipt(proof(operation), new Date(+now + 62_000))).state).toBe("RECEIPT_CONFIRMED");
  });
  it("coexists with existing account import's connected-account then mapping write order", async () => {
    const remote = { data: { creators: [{ id: 7787, name: "fixture", status: "active", accounts: [{ id: 7788, username: "renamed", platform: "instagram" as const, schedulable: true, unschedulable_reason: null, facebook_linked: false }] }], unassigned_accounts: [] } };
    const results = await Promise.all([prepare(), syncVerifiedSwelloAccounts(remote, now)]);
    expect(results).toHaveLength(2);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } })).username).toBe("renamed");
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(1);
  });
  it("recovers provider acceptance after death before local receipt storage via exact lookup, once", async () => {
    const operation = await attempted();
    const provider = { schedule: vi.fn(async () => proof(operation)), lookup: vi.fn(async () => proof(operation)) };
    await provider.schedule(); // Simulated remote commit; process dies before local write.
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).receiptObservedAt).toBeNull();
    const recovered = await Promise.all([1, 2].map(async () => confirmSwelloScheduleReceipt(await provider.lookup(), new Date(+now + 40_000))));
    expect(recovered.map(r => r.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(recovered[0].version).toBe(recovered[1].version);
    expect(provider.schedule).toHaveBeenCalledOnce();
    expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(0);
  });
  it("raw receipt remains pending; stale failure cannot undo observed acceptance", async () => {
    const operation = await attempted();
    const pending = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote-post" }, now);
    expect(pending.state).toBe("RECEIPT_PENDING"); expect(pending.receiptConfirmedAt).toBeNull();
    expect((await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "UNKNOWN" })).state).toBe("RECEIPT_PENDING");
    await expect(recordSwelloAttempt({ operationId: operation.id, attemptToken: "stale", outcome: "REFUSED" })).rejects.toMatchObject({ reason: "STALE_ATTEMPT" });
  });
  it.each(["clientReference", "remoteAccountId", "remoteContentId", "remotePostId"])("refuses mismatched independent receipt %s", async field => {
    const operation = await attempted();
    await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote-post" });
    await expect(confirmSwelloScheduleReceipt({ ...proof(operation), [field]: typeof proof(operation)[field as keyof ReturnType<typeof proof>] === "number" ? 992 : "other" })).rejects.toMatchObject({ reason: "RECEIPT_MISMATCH" });
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).state).toBe("RECEIPT_PENDING");
  });
  it("refuses another schedule revision after confirmed acceptance", async () => {
    const operation = await attempted(); await confirmSwelloScheduleReceipt(proof(operation));
    await expect(prepareSwelloOperation({ ...input(), revision: 2 })).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
  });
  it("tracks patch intent but cannot claim its unknown readback contract as confirmed", async () => {
    const operation = await attempted(); await confirmSwelloScheduleReceipt(proof(operation));
    const patch = await prepareSwelloOperation({ ...input(), action: "PATCH", requestBody: { caption: "new" } });
    expect(patch.remoteContentId).toBe(991); expect(patch.remotePostId).toBe("remote-post");
    await claimSwelloOperation(patch.id, uid, now);
    await expect(confirmSwelloScheduleReceipt(proof(patch))).rejects.toMatchObject({ reason: "RECEIPT_MISMATCH" });
  });
  it("binds cancellation to the accepted remote target and preserves its partial/unknown state", async () => {
    const operation = await attempted(); await confirmSwelloScheduleReceipt(proof(operation));
    const cancel = await prepareSwelloOperation({ ...input(), action: "CANCEL", requestBody: {} });
    expect(cancel.remoteContentId).toBe(991); expect(cancel.remotePostId).toBe("remote-post");
    const claim = (await claimSwelloOperation(cancel.id, uid, now))!;
    await recordSwelloAttempt({ operationId: cancel.id, attemptToken: claim.attemptToken!, outcome: "UNKNOWN" });
    await expect(prepareSwelloOperation({ ...input(), revision: 2 })).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
    expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(0);
  });
  it("definite refusal is terminal and replay cannot overwrite it", async () => {
    const operation = await attempted();
    const failed = await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "REFUSED" });
    expect((await prepare()).id).toBe(operation.id);
    expect(await claimSwelloOperation(operation.id, uid)).toBeNull();
    expect((await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "UNKNOWN" })).version).toBe(failed.version);
  });
  it.each(["archive", "owner", "disconnect", "revoke", "normal", "unschedulable"])("rechecks %s after intent before lease", async change => {
    const operation = await prepare();
    if (change === "archive") await db.campaign.update({ where: { id: cid }, data: { archivedAt: now } });
    if (change === "owner") await db.campaign.update({ where: { id: cid }, data: { userId: admin } });
    if (change === "disconnect") await db.connectedAccount.update({ where: { id: accountId }, data: { disconnectedAt: now } });
    if (change === "revoke") await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: now } });
    if (change === "normal") await db.connectedAccount.update({ where: { id: accountId }, data: { provider: "POST_FOR_ME", accessToken: "fixture" } });
    if (change === "unschedulable") await db.swelloAccountMapping.update({ where: { id: mapId }, data: { schedulable: false } });
    await expect(claimSwelloOperation(operation.id, uid, now)).rejects.toMatchObject({ reason: "SCOPE_CHANGED" });
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).firstAttemptAt).toBeNull();
  });
  it("retains real acceptance after archival, without reviving or publishing anything", async () => {
    const operation = await attempted(); await db.campaign.update({ where: { id: cid }, data: { archivedAt: now } });
    expect((await confirmSwelloScheduleReceipt(proof(operation))).state).toBe("RECEIPT_CONFIRMED");
    expect(await db.platformPost.count({ where: { connectedAccountId: accountId } })).toBe(0);
  });
  it("rollback between immutable intent and commit leaves no partial marker", async () => {
    await db.$executeRawUnsafe(`CREATE FUNCTION swello_journal_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER swello_journal_reject BEFORE INSERT ON "SwelloOperation" FOR EACH ROW EXECUTE FUNCTION swello_journal_reject()`);
    try { await expect(prepare()).rejects.toThrow(); expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0); }
    finally { await db.$executeRawUnsafe('DROP TRIGGER swello_journal_reject ON "SwelloOperation"'); await db.$executeRawUnsafe('DROP FUNCTION swello_journal_reject()'); }
    expect((await prepare()).state).toBe("INTENT");
  });
});


describe("Swello verified identity on the existing admin attach path", () => {
  it("same-deal attach preserves provider identity and an unmapped normal account stays unchanged", async () => {
    expect((await adminConnectAccountToCampaign({ adminUserId: admin, campaignId: cid, connectedAccountId: accountId })).ok).toBe(true);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } })).providerAccountId).toBe("7788");
    await db.connectedAccount.create({ data: { id: "swello-journal-normal", userId: uid, platform: "INSTAGRAM", platformUserId: "normal", username: "normal", accessToken: "fixture", provider: "POST_FOR_ME", providerAccountId: "normal-provider" } });
    expect((await adminConnectAccountToCampaign({ adminUserId: admin, campaignId: cid, connectedAccountId: "swello-journal-normal" })).ok).toBe(true);
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: "swello-journal-normal" } })).providerAccountId).toBe("normal-provider");
  });
  it("cannot move a verified account to another deal while sync and revocation race", async () => {
    await db.campaign.create({ data: { id: cid + "-other", userId: uid, name: "Other fixture", fulfilment: "BOOSTED" } });
    const remote = { data: { creators: [{ id: 7787, name: "fixture", status: "active", accounts: [{ id: 7788, username: "renamed", platform: "instagram" as const, schedulable: true, unschedulable_reason: null, facebook_linked: false }] }], unassigned_accounts: [] } };
    const [attach] = await Promise.allSettled([
      adminConnectAccountToCampaign({ adminUserId: admin, campaignId: cid + "-other", connectedAccountId: accountId }),
      syncVerifiedSwelloAccounts(remote),
      db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: now } }),
    ]);
    expect(attach.status).toBe("fulfilled"); if (attach.status === "fulfilled") expect(attach.value.ok).toBe(false);
    const account = await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.campaignId).toBe(cid); expect(account.providerAccountId).toBe("7788");
  });
  it("refuses a forged provider identity even on the same deal", async () => {
    await db.connectedAccount.update({ where: { id: accountId }, data: { providerAccountId: "wrong" } });
    expect((await adminConnectAccountToCampaign({ adminUserId: admin, campaignId: cid, connectedAccountId: accountId })).ok).toBe(false);
  });
});


describe("Durable account-import progress", () => {
  const snapshot = () => ({ data: { creators: [{ id: 7787, name: "fixture", status: "active", accounts: [
    { id: 7788, username: "fixture", platform: "instagram" as const, schedulable: true, unschedulable_reason: null, facebook_linked: false },
    { id: 7789, username: "fixture-two", platform: "youtube" as const, schedulable: true, unschedulable_reason: null, facebook_linked: false },
  ] }], unassigned_accounts: [] } });
  it("resumes across invocations and advances past a disconnected account without reviving it", async () => {
    await db.connectedAccount.update({ where: { id: accountId }, data: { disconnectedAt: now } });
    expect((await syncVerifiedSwelloAccounts(snapshot(), now, { maxAccounts: 1, maxDurationMs: 120_000 })).counts).toEqual({ disconnected: 1 });
    expect((await db.swelloCreatorMapping.findUniqueOrThrow({ where: { id: creatorMapId } })).lastSyncedAccountId).toBe(7788);
    expect((await syncVerifiedSwelloAccounts(snapshot(), now, { maxAccounts: 1, maxDurationMs: 120_000 })).counts).toEqual({ created: 1 });
    expect((await db.swelloCreatorMapping.findUniqueOrThrow({ where: { id: creatorMapId } })).lastSyncedAccountId).toBeNull();
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } })).disconnectedAt).not.toBeNull();
    expect(await db.swelloAccountMapping.count({ where: { creatorMappingId: creatorMapId } })).toBe(2);
  });
  it("concurrent bounded imports cannot duplicate accounts or lose committed progress", async () => {
    const results = await Promise.allSettled([1, 2].map(() => syncVerifiedSwelloAccounts(snapshot(), now, { maxAccounts: 1, maxDurationMs: 120_000 })));
    expect(results.some(r => r.status === "fulfilled")).toBe(true);
    const progress = await db.swelloCreatorMapping.findUniqueOrThrow({ where: { id: creatorMapId } });
    expect(progress.lastSyncedAccountId === 7788 || progress.lastSyncedAt !== null).toBe(true);
    await syncVerifiedSwelloAccounts(snapshot(), now, { maxAccounts: 1, maxDurationMs: 120_000 });
    expect(await db.swelloAccountMapping.count({ where: { creatorMappingId: creatorMapId } })).toBe(2);
    expect(await db.connectedAccount.count({ where: { userId: uid } })).toBe(2);
  });
  it("cursor failure rolls back a just-created account, then retry imports it once", async () => {
    const remote = snapshot(); remote.data.creators[0].accounts = [remote.data.creators[0].accounts[1]];
    await db.$executeRawUnsafe(`CREATE FUNCTION swello_cursor_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture cursor failure'; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER swello_cursor_reject BEFORE UPDATE ON "SwelloCreatorMapping" FOR EACH ROW EXECUTE FUNCTION swello_cursor_reject()`);
    try {
      await expect(syncVerifiedSwelloAccounts(remote, now)).rejects.toThrow();
      expect(await db.swelloAccountMapping.count({ where: { remoteAccountId: 7789 } })).toBe(0);
      expect(await db.connectedAccount.count({ where: { userId: uid, platform: "YOUTUBE" } })).toBe(0);
    } finally { await db.$executeRawUnsafe('DROP TRIGGER swello_cursor_reject ON "SwelloCreatorMapping"'); await db.$executeRawUnsafe('DROP FUNCTION swello_cursor_reject()'); }
    expect((await syncVerifiedSwelloAccounts(remote, now)).counts).toEqual({ created: 1 });
    expect((await syncVerifiedSwelloAccounts(remote, now)).counts).toEqual({ updated: 1 });
  });
  it("a new lower remote ID is visited on the next completed cycle", async () => {
    await syncVerifiedSwelloAccounts(snapshot(), now, { maxAccounts: 1, maxDurationMs: 120_000 });
    const remote = snapshot(); remote.data.creators[0].accounts.unshift({ ...remote.data.creators[0].accounts[1], id: 7786 });
    await syncVerifiedSwelloAccounts(remote, now, { maxAccounts: 1, maxDurationMs: 120_000 });
    expect((await db.swelloCreatorMapping.findUniqueOrThrow({ where: { id: creatorMapId } })).lastSyncedAccountId).toBeNull();
    expect((await syncVerifiedSwelloAccounts(remote, now, { maxAccounts: 1, maxDurationMs: 120_000 })).counts).toEqual({ slot_taken: 1 });
    expect((await db.swelloCreatorMapping.findUniqueOrThrow({ where: { id: creatorMapId } })).lastSyncedAccountId).toBe(7786);
  });
});


describe("Swello locked source snapshots (no dispatch or debit)", () => {
  async function ready() {
    await db.user.update({ where: { id: uid }, data: { plan: "PRO", trialDecisionMade: true } });
    await db.video.create({ data: { id: "swello-final-fixture", userId: uid, filename: "final.mp4", storagePath: "fixtures/swello-final.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { videoId: "swello-final-fixture", premiumRail: true, scheduledAt: new Date(+now + 3_600_000) } });
    await db.postTarget.create({ data: { scheduledPostId: postId, connectedAccountId: accountId } });
  }
  const snapshot = () => db.$transaction(tx => buildSwelloScheduleSnapshotInTx(tx, { userId: uid, scheduledPostId: postId }, now));
  it("derives immutable current video/caption/target IDs without any operation write", async () => {
    await ready();
    const value = await snapshot();
    expect(value.targets[0]).toMatchObject({ remoteAccountId: 7788, accountMappingId: mapId, connectedAccountId: accountId });
    expect(value.video.id).toBe("swello-final-fixture");
    expect(value.description).toBe("fixture");
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.targets[0])).toBe(true);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  });
  it("composes a snapshot and InTx intent concurrently with the existing wrapper without lock inversion", async () => {
    await ready();
    const [combined, wrapped] = await Promise.all([
      db.$transaction(async tx => {
        await buildSwelloScheduleSnapshotInTx(tx, { userId: uid, scheduledPostId: postId }, now);
        return prepareSwelloOperationInTx(tx, input());
      }),
      prepare(),
    ]);
    expect(combined.id).toBe(wrapped.id);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(1);
  });
  it.each([["TIKTOK", "UNSUPPORTED_SETTINGS"], ["YOUTUBE", "SCOPE_CHANGED"]] as const)("refuses %s after the account platform diverges from its verified mapping", async (platform, reason) => {
    await ready();
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform } });
    await expect(snapshot()).rejects.toMatchObject({ reason });
  });
  it("rejects a manual partner identity even if its remote ID was copied", async () => {
    await ready();
    await db.connectedAccount.update({ where: { id: accountId }, data: { platformUserId: "partner:manual" } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "SCOPE_CHANGED" });
  });
  it("rejects footage owned by another user", async () => {
    await ready();
    await db.video.update({ where: { id: "swello-final-fixture" }, data: { userId: admin } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  });
  it("rolls back an InTx journal alongside its caller's write", async () => {
    await expect(db.$transaction(async tx => {
      await prepareSwelloOperationInTx(tx, input());
      await tx.scheduledPost.update({ where: { id: postId }, data: { description: "rollback" } });
      throw new Error("caller failed");
    })).rejects.toThrow("caller failed");
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).description).toBe("fixture");
  });
  it("allows the current accepted trial but rejects a completed Lite choice", async () => {
    await ready();
    await db.user.update({ where: { id: uid }, data: { plan: "LITE", creatorTrialAcceptedAt: now, trialEndsAt: new Date(+now + 86_400_000), creatorTrialCompletedAt: null } });
    expect((await snapshot()).effectivePlan).toBe("MAX");
    await db.user.update({ where: { id: uid }, data: { creatorTrialCompletedAt: now } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "PLAN_INELIGIBLE" });
  });
  // Spec §2.1 (2203c385a): a held post is scheduled with Swello too, so
  // PENDING_APPROVAL alone no longer refuses. Its targets must be held with it.
  it("snapshots a held post whose targets are held with it", async () => {
    await ready();
    await db.scheduledPost.update({ where: { id: postId }, data: { status: "PENDING_APPROVAL" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { status: "PENDING_APPROVAL" } });
    expect((await snapshot()).targets).toHaveLength(1);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  });
  it.each([
    // Spec §2.1: a held post whose targets were not held with it.
    ["pending approval", { status: "PENDING_APPROVAL" }, "TARGET_NOT_READY"],
    ["ordinary rail", { premiumRail: false }, "POST_NOT_READY"],
    ["missing final", { videoId: null }, "VIDEO_NOT_READY"],
    ["manual board move cannot release named job", { creativePhase: "FEEDBACK", editDeliveryDueAt: now }, "VIDEO_NOT_READY"],
    ["past schedule", { scheduledAt: now }, "POST_NOT_READY"],
  ] as const)("refuses %s", async (_label, data, reason) => {
    await ready();
    await db.scheduledPost.update({ where: { id: postId }, data });
    await expect(snapshot()).rejects.toMatchObject({ reason });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  });
  it("rejects an unaccepted delivered cut and deleted original bytes", async () => {
    await ready();
    await db.video.create({ data: { id: "swello-edited-fixture", userId: uid, filename: "edited.mp4", storagePath: "fixtures/swello-edited.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { editedVideoId: "swello-edited-fixture" } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
    await db.scheduledPost.update({ where: { id: postId }, data: { editedVideoId: null } });
    await db.video.update({ where: { id: "swello-final-fixture" }, data: { clipsDeletedAt: now } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  });
  it("keeps an open pool job held after a manual column move", async () => {
    await ready();
    await db.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "fixture-reference", status: "CLAIMED", editorUserId: admin, claimedAt: now, claimDeadlineAt: now } });
    await db.scheduledPost.update({ where: { id: postId }, data: { creativePhase: "FEEDBACK" } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  });
  it("rejects a delivered auto-edit whose approval names another cut", async () => {
    await ready();
    await db.editRequest.create({ data: { creatorUserId: uid, scheduledPostId: postId, referenceVideoId: "fixture-reference", status: "DELIVERED", editorUserId: admin, claimedAt: now, deliveredAt: now, claimDeadlineAt: now, autoEdit: true, autoEditStage: "COMPLETE" } });
    await db.scheduledPost.update({ where: { id: postId }, data: { reviewDecidedVideoId: "previous-cut" } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  });
  it("does not reuse an expired rollout trial over a Lite stored plan", async () => {
    await ready();
    await db.user.update({ where: { id: uid }, data: { plan: "LITE", creatorTrialAcceptedAt: new Date(+now - 8 * 86_400_000) } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "PLAN_INELIGIBLE" });
  });
  it("rejects Facebook before creating any partial target operations", async () => {
    await ready();
    await db.connectedAccount.update({ where: { id: accountId }, data: { platform: "FACEBOOK" } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "UNSUPPORTED_FACEBOOK" });
    expect(await db.swelloOperation.count({ where: { scheduledPostId: postId } })).toBe(0);
  });
  it("strips an Instagram trial reel setting from the Boosted snapshot", async () => {
    await ready();
    await db.postTarget.updateMany({ where: { scheduledPostId: postId }, data: { igTrialReelType: "manual" } });
    expect((await snapshot()).targets[0]).not.toHaveProperty("igTrialReelType");
  });
  it("rechecks revoked mapping and refuses another creator", async () => {
    await ready();
    await expect(db.$transaction(tx => buildSwelloScheduleSnapshotInTx(tx, { userId: admin, scheduledPostId: postId }, now))).rejects.toMatchObject({ reason: "SCOPE_CHANGED" });
    await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: now } });
    await expect(snapshot()).rejects.toMatchObject({ reason: "SCOPE_CHANGED" });
  });
  it("holds current footage through commit and rechecks after a concurrent replacement", async () => {
    await ready();
    let release!: () => void, locked!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const acquired = new Promise<void>(resolve => { locked = resolve; });
    const reader = db.$transaction(async tx => { const value = await buildSwelloScheduleSnapshotInTx(tx, { userId: uid, scheduledPostId: postId }, now); locked(); await hold; return value; });
    await acquired;
    let replaced = false;
    const writer = db.scheduledPost.update({ where: { id: postId }, data: { videoId: null } }).then(() => { replaced = true; });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(replaced).toBe(false);
    release();
    await Promise.all([reader, writer]);
    await expect(snapshot()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  });
});


describe("Swello observed-receipt reconciliation using actual HTTP client + real DB", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { apiKey: "sealed-test-key" };
  async function observed() {
    const operation = await attempted();
    return recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 991, remotePostId: "remote-post" }, now);
  }
  const remotePost = (extra = {}) => ({ object: "post", id: "remote-post", account_id: 7788, content_id: 991, platform: "instagram", account: "fixture", status: "scheduled", url: null, posted_at: null, stats: null, ...extra });
  const response = (posts: unknown[], more = false, cursor: string | null = null) => new Response(JSON.stringify({ data: { object: "list", total: posts.length, has_more: more, next_cursor: cursor, metrics_as_of: null, posts } }), { status: 200, headers: { "Content-Type": "application/json" } });
  it("confirms exact globally unique identity from the all-status feed, leaving publishing untouched", async () => {
    const operation = await observed();
    const ledgerBefore = await db.creditLedgerEntry.count();
    const fetcher = vi.fn().mockResolvedValue(response([remotePost({ status: "posted", account_id: undefined })], true, "next")); vi.stubGlobal("fetch", fetcher);
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 1, requests: 1, pending: 0 });
    const [url, opts] = fetcher.mock.calls[0];
    expect(new URL(String(url)).searchParams.get("status")).toBe("all");
    expect(new URL(String(url)).searchParams.get("client_reference")).toBeNull();
    expect(opts.method).toBe("GET");
    const current = await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } });
    expect(current.state).toBe("RECEIPT_CONFIRMED");
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("SCHEDULED");
    expect(current.requestHash).toBe(operation.requestHash);
    expect(await db.creditLedgerEntry.count()).toBe(ledgerBefore);
  });
  it.each([{ account_id: 999 }, { content_id: 992 }, { content_id: undefined }, { platform: "youtube" }, { client_reference: "wrong-reference" }])("keeps mismatched or absent required identity pending: %j", async extra => {
    const operation = await observed(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response([remotePost(extra)])));
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, pending: 1 });
    const current = await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } });
    expect(current.state).toBe("RECEIPT_PENDING");
    expect(current.firstAttemptAt).toEqual(operation.firstAttemptAt);
    expect(current.leaseExpiresAt).toEqual(operation.leaseExpiresAt);
    expect(current.idempotencyKey).toBe(operation.idempotencyKey);
    expect(current.receiptObservedAt).toEqual(operation.receiptObservedAt);
    expect(current.version).toBe(operation.version + 1);
  });
  it("never looks up unknown commits lacking an observed receipt", async () => {
    const operation = await attempted();
    await recordSwelloAttempt({ operationId: operation.id, attemptToken: operation.attemptToken!, outcome: "UNKNOWN" }, now);
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ checked: 0, requests: 0 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("confirms an exact match without traversing future pages", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response([remotePost()], true, "next")));
    expect(await reconcileObservedSwelloReceipts(config, { maxOperations: 10, maxRequests: 1, maxDurationMs: 30000 })).toMatchObject({ confirmed: 1, pending: 0, capped: false });
  });
  it("rejects a conflicting duplicate identity on the observed page", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response([remotePost(), remotePost({ account_id: 999 })])));
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, pending: 1 });
  });
  it("keeps revoked ownership pending after the provider request", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
      await db.swelloCreatorMapping.update({ where: { id: creatorMapId }, data: { revokedAt: now } });
      return response([remotePost()]);
    }));
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, pending: 1 });
  });
  it("does not overwrite a changed operation version", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
      await db.swelloOperation.updateMany({ where: { scheduledPostId: postId }, data: { version: { increment: 1 } } });
      return response([remotePost()]);
    }));
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, stale: 1 });
  });
  it("concurrent ticks confirm at most once", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(response([remotePost()]))));
    const results = await Promise.all([reconcileObservedSwelloReceipts(config), reconcileObservedSwelloReceipts(config)]);
    expect(results.reduce((n, r) => n + r.confirmed, 0)).toBe(1);
  });
  it("rotates a missing receipt so later operations progress on the next bounded tick", async () => {
    const first = await observed();
    const secondAccount = "swello-receipt-second-account", secondMapping = "swello-receipt-second-map";
    await db.connectedAccount.create({ data: { id: secondAccount, userId: uid, campaignId: cid, platform: "YOUTUBE", platformUserId: "partner:swello:7799", username: "fixture-second", provider: "PARTNER", accessToken: "", providerAccountId: "7799" } });
    await db.swelloAccountMapping.create({ data: { id: secondMapping, creatorMappingId: creatorMapId, connectedAccountId: secondAccount, remoteAccountId: 7799, platform: "YOUTUBE", schedulable: true, observedAt: now } });
    const operation = await prepareSwelloOperation({ ...input(), accountMappingId: secondMapping, requestBody: { accounts: [7799] } });
    const attempt = (await claimSwelloOperation(operation.id, uid, now))!;
    await recordSwelloAttempt({ operationId: operation.id, attemptToken: attempt.attemptToken!, outcome: "RECEIPT_PENDING", remoteContentId: 992, remotePostId: "second-post" }, now);
    await db.swelloOperation.update({ where: { id: first.id }, data: { updatedAt: new Date(+now - 1000) } });
    const fetcher = vi.fn().mockImplementation(async (url: string) => new URL(url).searchParams.get("client_reference") === first.clientReference ? response([]) : response([remotePost({ id: "second-post", account_id: 7799, content_id: 992, platform: "youtube" })]));
    vi.stubGlobal("fetch", fetcher);
    const budget = { maxOperations: 1, maxRequests: 6, maxDurationMs: 30000 };
    expect(await reconcileObservedSwelloReceipts(config, budget)).toMatchObject({ pending: 1, confirmed: 0 });
    expect(await reconcileObservedSwelloReceipts(config, budget)).toMatchObject({ confirmed: 1 });
    expect((await db.swelloOperation.findUniqueOrThrow({ where: { id: first.id } })).firstAttemptAt).toEqual(first.firstAttemptAt);
  });
  it("stops repeated cursors while a known identity remains absent", async () => {
    await observed(); vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(response([], true, "same"))));
    expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, pending: 1, requests: 2 });
  });
  it("stops at its wall-clock budget without confirming incomplete pages", async () => {
    await observed();
    let clock = Date.now();
    const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => { clock += 30001; return response([remotePost()], true, "next"); }));
    try {
      expect(await reconcileObservedSwelloReceipts(config)).toMatchObject({ confirmed: 0, pending: 0, requests: 1, capped: true });
    } finally { clockSpy.mockRestore(); }
  });
  it("provider errors leave the journal unchanged and fail the tick", async () => {
    const operation = await observed(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 429 })));
    await expect(reconcileObservedSwelloReceipts(config)).rejects.toMatchObject({ status: 429, outcome: "READ_FAILED" });
    expect(await db.swelloOperation.findUniqueOrThrow({ where: { id: operation.id } })).toMatchObject({ state: "RECEIPT_PENDING", version: operation.version });
  });
});
