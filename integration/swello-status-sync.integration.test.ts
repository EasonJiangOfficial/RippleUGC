import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/final?signature=synthetic") }));
import { prisma as appDb } from "@/lib/prisma";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import * as emailOutbox from "@/lib/email/outbox";
import { createHash } from "node:crypto";
import { canonicalSwelloRequest } from "@/lib/swello/operation-journal";
const db = makeTestPrisma();
const uid = "swello-status-user", admin = "swello-status-admin", cid = "swello-status-campaign", pid = "swello-status-post", vid = "swello-status-video", cmid = "swello-status-creator";
const posted = "2026-09-07T12:01:02.123Z";
async function clear() {
  await db.emailOutbox.deleteMany({ where: { costOwnerUserId: uid } });
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: pid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: cmid } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: cmid } });
  await db.connectedAccount.deleteMany({ where: { id: { startsWith: "swello-status-account-" } } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await seed();
});
/** `facebook` chooses the Instagram -> Facebook cross-post BEFORE authorization,
 * so the stamp (what was sent) carries it. */
async function seed(facebook = false) {
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "status fixture", fulfilment: "BOOSTED" } });
  await db.swelloCreatorMapping.create({ data: { id: cmid, creatorUserId: uid, campaignId: cid, remoteCreatorId: 8100, verifiedByUserId: admin } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "fixtures/status.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, campaignId: cid, videoId: vid, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remote of [8101, 8102]) {
    const id = `swello-status-account-${remote}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remote}`, username: "fixture", provider: "PARTNER", providerAccountId: String(remote), accessToken: "" } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: cmid, connectedAccountId: id, remoteAccountId: remote, platform: "INSTAGRAM", schedulable: true, observedAt: new Date(), ...(facebook ? { facebookLinked: true } : {}) } });
    await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: id, ...(facebook ? { igFacebookCrosspost: true } : {}) } });
  }
  const { postCreditEntryInTx } = await import("@/lib/credits/ledger");
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}-grant` }));
  await authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) {
    await db.swelloOperation.update({ where: { id: op.id }, data: { state: "RECEIPT_CONFIRMED", firstAttemptAt: new Date(), attemptToken: "synthetic", remoteContentId: op.remoteAccountId + 100, remotePostId: `instagram_${op.remoteAccountId}`, receiptConfirmedAt: new Date() } });
  }
}
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });
type Row = Record<string, unknown>;
// B10 (spec §4, 1ac9da9bf): status sync reads ONE since-bounded feed for the
// whole batch and never sends the undocumented client_reference filter. The
// fake is that feed: every schedule of the fixture post, one row each.
const scheduleOps = () => db.swelloOperation.findMany({ where: { scheduledPostId: pid, action: "SCHEDULE" }, orderBy: { id: "asc" } });
function feedRow(op: { remotePostId: string | null; remoteAccountId: number; remoteContentId: number | null; clientReference: string }, change: (row: Row) => Row): Row {
  return change({ object: "post", id: op.remotePostId, platform: "instagram", account: "fixture", account_id: op.remoteAccountId, content_id: op.remoteContentId, client_reference: op.clientReference, status: "posted", url: "https://www.instagram.com/reel/fixture/?token=do-not-store", posted_at: posted, stats: null });
}
function provider(change: (row: Row) => Row = row => row) {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    expect(init?.method).toBe("GET");
    const query = new URL(String(url)).searchParams;
    expect(query.get("client_reference")).toBeNull();
    expect(query.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const rows = (await scheduleOps()).map(op => feedRow(op, change));
    return new Response(JSON.stringify({ data: { object: "list", total: rows.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: rows } }));
  });
}
it("imports verified posted siblings atomically without money, metrics, or requested-time changes", async () => {
  const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
  const entries = await db.creditLedgerEntry.count({ where: { userId: uid } });
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).applied).toBe(2);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED", publishedAt: new Date(posted), platformPostId: null } })).toBe(2);
  expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({ status: "PUBLISHED", scheduledAt: before.scheduledAt, publishTransport: "SWELLO" });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) expect(op).toMatchObject({ state: "RECEIPT_CONFIRMED", remoteStatus: "posted", remoteUrl: "https://www.instagram.com/reel/fixture/", remotePostedAt: new Date(posted) });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(entries);
  expect(await db.platformPost.count({ where: { connectedAccountId: { startsWith: "swello-status-account-" } } })).toBe(0);
});

it("default off does not read the provider or touch targets", async () => {
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false");
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});
it("a provider-wide cooldown blocks an otherwise eligible exact-account Facebook retry", async () => {
  const accountId = "swello-status-account-8101";
  await db.connectedAccount.update({ where: { id: accountId }, data: { boostedFacebookScrapeUrl: "https://facebook.com/example" } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: accountId }, data: { status: "PUBLISHED", igFacebookCrosspost: true } });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, accountMapping: { connectedAccountId: accountId } }, data: { remoteStatus: "posted", statusCheckedAt: null } });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, accountMapping: { connectedAccountId: "swello-status-account-8102" } }, data: { statusCheckedAt: new Date(Date.now() + 60_000) } });
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 3, maxRequests: 3, maxDurationMs: 15_000 }, { userId: uid, accountId })).requests).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});
it.each(["account_id", "content_id", "id", "platform", "client_reference"])("refuses missing or foreign %s identity", async field => {
  // B10 (spec §4): account_id is optional, so its case is a CONTRADICTING id;
  // a missing one is accepted (next test).
  const fetcher = provider(row => ({ ...row, [field]: field === "account_id" ? 9999 : field.endsWith("_id") ? undefined : "foreign" }));
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).applied).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "SCHEDULED" } })).toBe(2);
});
it("accepts a row without account_id: optional, and never contradicting (B10)", async () => {
  expect((await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, account_id: undefined })) })).applied).toBe(2);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(2);
});
it("records nonterminal status but never calls it published; failed sibling does not finish the group", async () => {
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status: row.account_id === 8101 ? "failed" : "assigned", posted_at: null })) });
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "FAILED" } })).toBe(1);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).status).toBe("SCHEDULED");
});
it("aggregates mixed posted and failed siblings only after both are terminal", async () => {
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status: row.account_id === 8101 ? "failed" : "posted", posted_at: row.account_id === 8101 ? null : posted })) });
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).status).toBe("PARTIALLY_PUBLISHED");
});
it("requires an actual publication time and never invents one", async () => {
  expect((await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, posted_at: null })) })).applied).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, publishedAt: { not: null } } })).toBe(0);
});
it("records assigned scheduled-date metadata without treating it as publication", async () => {
  const creditsBefore = await db.creditLedgerEntry.count({ where: { userId: uid } });
  const result = await syncSwelloPostStatuses({ fetch: provider(row => ({
    ...row,
    status: "assigned",
    posted_at: row.account_id === 8101 ? "2026-09-13" : "2026-09-13T17:32:00Z",
    posted_at_source: "scheduled",
  })) });
  expect(result.applied).toBe(2);
  expect(await db.swelloOperation.count({ where: {
    scheduledPostId: pid,
    remoteStatus: "assigned",
    remotePostedAt: null,
  } })).toBe(2);
  expect(await db.postTarget.count({ where: {
    scheduledPostId: pid,
    status: "PUBLISHED",
  } })).toBe(0);
  expect(await db.platformPost.count({ where: {
    connectedAccountId: { startsWith: "swello-status-account-" },
  } })).toBe(0);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(0);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(creditsBefore);
});
it("leaves a posted row unresolved when posted_at provenance is scheduled", async () => {
  const creditsBefore = await db.creditLedgerEntry.count({ where: { userId: uid } });
  const result = await syncSwelloPostStatuses({ fetch: provider(row => ({
    ...row,
    status: "posted",
    posted_at: row.account_id === 8101 ? "2026-09-13" : "2026-09-13T17:32:00Z",
    posted_at_source: "scheduled",
  })) });
  expect(result.applied).toBe(0);
  expect(await db.swelloOperation.count({ where: {
    scheduledPostId: pid,
    remoteStatus: { not: null },
  } })).toBe(0);
  expect(await db.postTarget.count({ where: {
    scheduledPostId: pid,
    status: "PUBLISHED",
  } })).toBe(0);
  expect(await db.platformPost.count({ where: {
    connectedAccountId: { startsWith: "swello-status-account-" },
  } })).toBe(0);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(0);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid } })).toBe(creditsBefore);
});
it.each(["posted", "failed"])("stops polling fully observed terminal %s accounts", async status => {
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status })) });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});
it("bounds missing-link followups to one day from first terminal proof", async () => {
  const fetcher = provider(row => ({ ...row, url: null }));
  await syncSwelloPostStatuses({ fetch: fetcher });
  const first = await db.swelloOperation.findMany({ where: { scheduledPostId: pid }, orderBy: { id: "asc" } });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  // B10: one since-bounded feed serves both followups (was one GET each).
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  const second = await db.swelloOperation.findMany({ where: { scheduledPostId: pid }, orderBy: { id: "asc" } });
  expect(second.map(row => row.remoteObservedAt)).toEqual(first.map(row => row.remoteObservedAt));
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null, remoteObservedAt: new Date(Date.now() - 86_400_001) } });
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
});
it("adopts a late URL whose posted_at drifted, keeps the first publication time, and links the synced post", async () => {
  // Production 2026-10-04 (Folk): the first "posted" read had url=null; a later
  // read carried the URL with a revised posted_at, was refused as a conflict,
  // and the boosted target never linked to its synced PlatformPost.
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, url: null })) });
  const emails = await db.emailOutbox.count({ where: { costOwnerUserId: uid } });
  for (const remote of [8101, 8102]) {
    await db.platformPost.create({ data: { connectedAccountId: `swello-status-account-${remote}`, platform: "INSTAGRAM", platformPostId: "fixture", permalinkUrl: "https://www.instagram.com/reel/fixture/", postedAt: new Date(posted), viewCount: 131 } });
  }
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  const drifted = new Date(new Date(posted).getTime() + 355_273).toISOString();
  expect((await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, posted_at: drifted })) })).applied).toBe(2);
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) expect(op).toMatchObject({ remoteUrl: "https://www.instagram.com/reel/fixture/", remotePostedAt: new Date(posted) });
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED", publishedAt: new Date(posted), platformPostId: "fixture" } })).toBe(2);
  expect(await db.platformPost.count({ where: { connectedAccountId: { startsWith: "swello-status-account-" }, scheduledPostTargetId: { not: null } } })).toBe(2);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(emails);
});
it("an operator operationIds scope re-reads only named posted rows past the missing-URL window", async () => {
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, url: null })) });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null, remoteObservedAt: new Date(Date.now() - 2 * 86_400_000) } });
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  const [named] = await db.swelloOperation.findMany({ where: { scheduledPostId: pid }, orderBy: { id: "asc" } });
  expect((await syncSwelloPostStatuses({ fetch: fetcher }, undefined, undefined, [named.id])).applied).toBe(1);
  expect((await db.swelloOperation.findMany({ where: { scheduledPostId: pid, remoteUrl: { not: null } } })).map(op => op.id)).toEqual([named.id]);
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  expect((await syncSwelloPostStatuses({ fetch: fetcher }, undefined, undefined, [named.id])).requests).toBe(0);
});
it("a capped page or repeated cursor cannot apply a match from the first page", async () => {
  // B10 (1ac9da9bf): the feed stops paging once every candidate is seen, so a
  // full first page now applies. Keep a sibling off page one to force paging:
  // the repeated cursor re-serves the seen row, a duplicate id is a conflict,
  // and nothing from the first page may apply.
  const [seen] = await scheduleOps();
  const base = provider();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (...args) => {
    const response = await base(...args); const body = await response.json();
    body.data.posts = body.data.posts.filter((row: Row) => row.id === seen.remotePostId);
    body.data.has_more = true; body.data.next_cursor = "same";
    return new Response(JSON.stringify(body));
  });
  const result = await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 2, maxRequests: 3, maxDurationMs: 30_000 });
  expect(result.applied).toBe(0); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(3);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(0);
});
it("rotates failed reads so the first unavailable account does not starve the next", async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic offline"));
  // B10: the feed URL no longer names an operation, so prove the rotation on
  // the rows: each failed read checks a DIFFERENT account.
  const checked = async () => (await db.swelloOperation.findMany({ where: { scheduledPostId: pid, statusCheckedAt: { not: null } } })).map(op => op.id);
  await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 30_000 });
  const first = await checked();
  expect(first).toHaveLength(1);
  await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 30_000 });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect((await checked()).sort()).toEqual((await scheduleOps()).map(op => op.id).sort());
});
it("honors Retry-After without blocking and stops the remaining batch", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "3600" } }));
  const now = Date.now();
  const result = await syncSwelloPostStatuses({ fetch: fetcher });
  expect(result.requests).toBe(1);
  expect(result.readFailures).toEqual([{ kind: "HTTP", status: 429 }]);
  const checked = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: pid, statusCheckedAt: { not: null } } });
  expect(checked.statusCheckedAt!.getTime()).toBeGreaterThanOrEqual(now + 3_600_000);
  // Durable cooldown also blocks an untouched sibling on a NEW invocation.
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await db.swelloOperation.update({ where: { id: checked.id }, data: { statusCheckedAt: new Date(now - 120_000) } });
  // B10: one feed serves both accounts once the cooldown is over.
  expect(await syncSwelloPostStatuses({ fetch: provider() })).toMatchObject({ requests: 1, applied: 2 });
});
it.each([false,true])("persists 429 cooldown despite a concurrent version change (longer deadline %s)",async longer=>{
 const future=new Date(Date.now()+7_200_000);
 const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>{
  // B10: no client_reference in the URL; the concurrent writer hits the batch's
  // first candidate (statusCheckedAt nulls first, then id), the cooldown's owner.
  const [first]=await scheduleOps();
  await db.swelloOperation.update({where:{id:first.id},data:{version:{increment:1},...(longer?{statusCheckedAt:future}:{})}});
  return new Response("{}",{status:429,headers:{"retry-after":"3600"}});
 });
 const start=Date.now();expect((await syncSwelloPostStatuses({fetch:fetcher})).requests).toBe(1);
 const row=await db.swelloOperation.findFirstOrThrow({where:{scheduledPostId:pid,statusCheckedAt:{not:null}}});
 expect(row.statusCheckedAt!.getTime()).toBeGreaterThanOrEqual(longer?future.getTime():start+3_600_000);
 expect(row.remoteStatus).toBeNull();expect(row.remoteObservedAt).toBeNull();
 expect((await syncSwelloPostStatuses({fetch:fetcher})).requests).toBe(0);expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each(["version", "account", "remoteMapping", "target", "cancel"])("refuses a concurrent %s change between GET and persistence", async kind => {
  const base = provider();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (...args) => {
    const response = await base(...args);
    // B10: one GET serves the whole batch, so the concurrent change hits every
    // account it read (was: the one account its exact-reference GET named).
    for (const op of await scheduleOps()) {
    if (kind === "version") await db.swelloOperation.update({ where: { id: op.id }, data: { version: { increment: 1 } } });
    if (kind === "account") await db.connectedAccount.update({ where: { id: `swello-status-account-${op.remoteAccountId}` }, data: { userId: admin } });
    if (kind === "remoteMapping") await db.swelloAccountMapping.update({ where: { id: op.accountMappingId }, data: { remoteAccountId: op.remoteAccountId + 1000 } });
    if (kind === "target") {
      await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: `swello-status-account-${op.remoteAccountId}` } });
      await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: `swello-status-account-${op.remoteAccountId}` } });
    }
    if (kind === "cancel") await db.swelloOperation.create({ data: { scheduledPostId: pid, accountMappingId: op.accountMappingId, action: "CANCEL", revision: 1, requestBody: {}, requestHash: "synthetic", clientReference: `cancel-${op.id}`, idempotencyKey: `cancel-${op.id}`, remoteAccountId: op.remoteAccountId, state: "CANCEL_UNKNOWN" } });
    }
    return response;
  });
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).applied).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(0);
});
it("concurrent recoverers apply each receipt once and never duplicate publication", async () => {
  const fetcher = provider();
  const results = await Promise.all([syncSwelloPostStatuses({ fetch: fetcher }), syncSwelloPostStatuses({ fetch: fetcher })]);
  expect(results.reduce((sum, result) => sum + result.applied, 0)).toBe(2);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(2);
  await syncSwelloPostStatuses({ fetch: fetcher });
  const operations = await db.swelloOperation.findMany({ where: { scheduledPostId: pid } });
  const intents = await db.emailOutbox.findMany({ where: { costOwnerUserId: uid } });
  expect(intents.map(row => row.messageKey).sort()).toEqual(operations.map(op => `swello-publication:${op.id}`).sort());
  expect(intents.every(row => row.status === "PENDING")).toBe(true);
});

it("includes a pending sibling's verified assigned time before it has a provider post id", async () => {
  // The email names Facebook from the authorized stamp, never the row (#1768),
  // so the cross-post is chosen before authorization, not flipped on the row after.
  await seed(true);
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, remoteAccountId: 8101 }, data: { remoteScheduledFor: new Date("2026-09-07T12:00:00Z") } });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, remoteAccountId: 8102 }, data: { remoteScheduledFor: new Date("2026-09-07T13:00:00Z") } });
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status: row.account_id === 8101 ? "posted" : "assigned", posted_at: row.account_id === 8101 ? posted : null })) });
  const sibling = await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: pid, connectedAccountId: "swello-status-account-8102" } });
  expect(sibling).toMatchObject({ status: "SCHEDULED", providerPostId: null });
  const intents = await db.emailOutbox.findMany({ where: { costOwnerUserId: uid } });
  expect(intents).toHaveLength(1);
  expect(intents[0].htmlBody).toContain("2026-09-07 13:00:00 UTC");
  expect(intents[0].htmlBody).toContain("Pending");
  expect(intents[0].htmlBody).toContain("Facebook: Scheduled via Instagram. Publication is tracked separately.");
  expect(intents[0].htmlBody).not.toContain("do-not-store");
});

it("rolls back publication and inserted outbox intent together, then retries once", async () => {
  const original = emailOutbox.enqueueEmail;
  const failure = vi.spyOn(emailOutbox, "enqueueEmail").mockImplementation(async (...args) => {
    await original(...args);
    throw new Error("synthetic failure after durable insert");
  });
  await expect(syncSwelloPostStatuses({ fetch: provider() })).rejects.toThrow("synthetic failure after durable insert");
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(0);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, remoteStatus: "posted" } })).toBe(0);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(0);
  failure.mockRestore();
  expect((await syncSwelloPostStatuses({ fetch: provider() })).applied).toBe(2);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(2);
});

it.each(["foreign-provider", "replaced-target", "foreign-mapping"])("omits pending assigned time with %s identity", async kind => {
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, remoteAccountId: 8102 }, data: { remoteScheduledFor: new Date("2026-09-07T13:00:00Z") } });
  // Run the email producer under a real transaction with a published sibling;
  // this isolates display identity checks from status-sync's stronger refusal.
  const { enqueueSwelloPublicationEmailInTx } = await import("@/lib/swello/publication-email");
  const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: pid, remoteAccountId: 8101 } });
  const target = await db.postTarget.findFirstOrThrow({ where: { scheduledPostId: pid, connectedAccountId: "swello-status-account-8101" } });
  await db.postTarget.update({ where: { id: target.id }, data: { status: "PUBLISHED", publishedAt: new Date(posted), providerPostId: op.remotePostId } });
  if (kind === "foreign-provider") await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: "swello-status-account-8102" }, data: { providerPostId: "foreign" } });
  if (kind === "foreign-mapping") await db.swelloAccountMapping.update({ where: { remoteAccountId: 8102 }, data: { remoteAccountId: 9999 } });
  if (kind === "replaced-target") {
    await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: "swello-status-account-8102" } });
    await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: "swello-status-account-8102" } });
  }
  await db.$transaction(tx => enqueueSwelloPublicationEmailInTx(tx, { operationId: op.id, postId: pid, targetId: target.id, userId: uid }, () => null));
  const intent = await db.emailOutbox.findFirstOrThrow({ where: { costOwnerUserId: uid } });
  expect(intent.htmlBody).not.toContain("2026-09-07 13:00:00 UTC");
});

it("publishes without an email intent for an opted-out owner", async () => {
  await db.user.update({ where: { id: uid }, data: { emailOnPostSuccess: false } });
  expect((await syncSwelloPostStatuses({ fetch: provider() })).applied).toBe(2);
  expect(await db.emailOutbox.count({ where: { costOwnerUserId: uid } })).toBe(0);
});

it.each(["valid", "content", "schedule", "hash"])("uses only a bound confirmed PATCH assigned time (%s)", async kind => {
  const op = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: pid, remoteAccountId: 8102 } });
  const requestBody = { scheduleOperationId: kind === "schedule" ? "foreign" : op.id };
  await db.swelloOperation.create({ data: {
    scheduledPostId: pid, accountMappingId: op.accountMappingId, action: "PATCH", revision: 2,
    requestBody, requestHash: kind === "hash" ? "foreign" : createHash("sha256").update(canonicalSwelloRequest(requestBody)).digest("hex"),
    clientReference: `email-patch-${op.id}`, idempotencyKey: `email-patch-${op.id}`,
    remoteAccountId: op.remoteAccountId, remotePostId: op.remotePostId,
    remoteContentId: kind === "content" ? 9999 : op.remoteContentId,
    state: "RECEIPT_CONFIRMED", receiptConfirmedAt: new Date(), remoteScheduledFor: new Date("2026-09-07T14:00:00Z"),
  } });
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status: row.account_id === 8101 ? "posted" : "assigned", posted_at: row.account_id === 8101 ? posted : null })) });
  const intent = await db.emailOutbox.findFirstOrThrow({ where: { costOwnerUserId: uid } });
  if (kind === "valid") expect(intent.htmlBody).toContain("2026-09-07 14:00:00 UTC");
  else expect(intent.htmlBody).not.toContain("2026-09-07 14:00:00 UTC");
});
it("older reads never regress a published target or cancelled parent", async () => {
  await syncSwelloPostStatuses({ fetch: provider() });
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null } });
  await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status: "failed", posted_at: null })) });
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "PUBLISHED" } })).toBe(2);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, remoteStatus: "posted" } })).toBe(2);
});

it.each(["posted", "failed"])("refuses %s observation before writing when the target has a foreign provider id", async status => {
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { providerPostId: "foreign" } });
  expect((await syncSwelloPostStatuses({ fetch: provider(row => ({ ...row, status })) })).applied).toBe(0);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, remoteObservedAt: { not: null } } })).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "SCHEDULED" } })).toBe(2);
});

it("refuses URL/status updates for an already published foreign-bound target", async () => {
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PUBLISHED", providerPostId: "foreign" } });
  expect((await syncSwelloPostStatuses({ fetch: provider() })).applied).toBe(0);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, remoteObservedAt: { not: null } } })).toBe(0);
});

it.each(["flag", "shutdown"])("stops later pages when %s changes after the first GET", async kind => {
  let running = true;
  const base = provider();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (...args) => {
    const response = await base(...args); const body = await response.json();
    body.data.has_more = true; body.data.next_cursor = "second-page";
    if (kind === "flag") vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "false");
    else running = false;
    return new Response(JSON.stringify(body));
  });
  expect((await syncSwelloPostStatuses({ fetch: fetcher, shouldContinue: () => running })).applied).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("can observe inactive owned accounts after cancellation was unchanged", async () => {
  await db.campaign.update({ where: { id: cid }, data: { archivedAt: new Date() } });
  await db.connectedAccount.updateMany({ where: { userId: uid }, data: { disconnectedAt: new Date() } });
  await db.swelloCreatorMapping.update({ where: { id: cmid }, data: { revokedAt: new Date() } });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) {
    await db.swelloOperation.create({ data: { scheduledPostId: pid, accountMappingId: op.accountMappingId, action: "CANCEL", revision: 1, requestBody: {}, requestHash: "synthetic", clientReference: `cancel-${op.id}`, idempotencyKey: `cancel-${op.id}`, remoteAccountId: op.remoteAccountId, state: "CANCEL_UNCHANGED" } });
  }
  expect((await syncSwelloPostStatuses({ fetch: provider() })).applied).toBe(2);
});

it("rechecks cancellation after waiting for a real PostgreSQL target lock", async () => {
  let locked!: () => void, release!: () => void;
  const acquired = new Promise<void>(resolve => { locked = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const blocker = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
    locked(); await hold;
    await tx.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "CANCELLED" } });
  }, { timeout: 10_000 });
  await acquired;
  const sync = syncSwelloPostStatuses({ fetch: provider() });
  try {
    let waiting = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      const rows = await db.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%PostTarget%'`;
      if (rows[0].count > BigInt(0)) { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(waiting).toBe(true);
  } finally { release(); }
  await blocker;
  expect((await sync).applied).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "CANCELLED" } })).toBe(2);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, remoteObservedAt: { not: null } } })).toBe(0);
});
