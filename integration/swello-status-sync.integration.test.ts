import { afterAll, beforeEach, expect, it, vi } from "vitest";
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
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/final?signature=synthetic") }));
import { prisma as appDb } from "@/lib/prisma";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
const db = makeTestPrisma();
const uid = "swello-status-user", admin = "swello-status-admin", cid = "swello-status-campaign", pid = "swello-status-post", vid = "swello-status-video", cmid = "swello-status-creator";
const posted = "2026-09-07T12:01:02.123Z";
async function clear() {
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
  swelloSwitch.enabled = true; swelloSwitch.enabled = true; vi.stubEnv("SWELLO_API_KEY", "synthetic");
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
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: cmid, connectedAccountId: id, remoteAccountId: remote, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: id } });
  }
  const { postCreditEntryInTx } = await import("@/lib/credits/ledger");
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}-grant` }));
  await authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
  for (const op of await db.swelloOperation.findMany({ where: { scheduledPostId: pid } })) {
    await db.swelloOperation.update({ where: { id: op.id }, data: { state: "RECEIPT_CONFIRMED", firstAttemptAt: new Date(), attemptToken: "synthetic", remoteContentId: op.remoteAccountId + 100, remotePostId: `instagram_${op.remoteAccountId}`, receiptConfirmedAt: new Date() } });
  }
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); vi.unstubAllEnvs(); });
type Row = Record<string, unknown>;
function provider(change: (row: Row) => Row = row => row) {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    expect(init?.method).toBe("GET");
    const reference = new URL(String(url)).searchParams.get("client_reference")!;
    const op = await db.swelloOperation.findUniqueOrThrow({ where: { clientReference: reference } });
    const row = change({ object: "post", id: op.remotePostId, platform: "instagram", account: "fixture", account_id: op.remoteAccountId, content_id: op.remoteContentId, client_reference: reference, status: "posted", url: "https://www.instagram.com/reel/fixture/?token=do-not-store", posted_at: posted, stats: null });
    return new Response(JSON.stringify({ data: { object: "list", total: 1, has_more: false, next_cursor: null, metrics_as_of: null, posts: [row] } }));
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
  swelloSwitch.enabled = false;
  const fetcher = provider();
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  expect(fetcher).not.toHaveBeenCalled();
});
it.each(["account_id", "content_id", "id", "platform", "client_reference"])("refuses missing or foreign %s identity", async field => {
  const fetcher = provider(row => ({ ...row, [field]: field.endsWith("_id") ? undefined : "foreign" }));
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).applied).toBe(0);
  expect(await db.postTarget.count({ where: { scheduledPostId: pid, status: "SCHEDULED" } })).toBe(2);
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
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(2);
  const second = await db.swelloOperation.findMany({ where: { scheduledPostId: pid }, orderBy: { id: "asc" } });
  expect(second.map(row => row.remoteObservedAt)).toEqual(first.map(row => row.remoteObservedAt));
  await db.swelloOperation.updateMany({ where: { scheduledPostId: pid }, data: { statusCheckedAt: null, remoteObservedAt: new Date(Date.now() - 86_400_001) } });
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
});
it("a capped page or repeated cursor cannot apply a match from the first page", async () => {
  const base = provider();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (...args) => {
    const response = await base(...args); const body = await response.json();
    body.data.has_more = true; body.data.next_cursor = "same";
    return new Response(JSON.stringify(body));
  });
  const result = await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 2, maxRequests: 3, maxDurationMs: 30_000 });
  expect(result.applied).toBe(0); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(3);
});
it("rotates failed reads so the first unavailable account does not starve the next", async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("synthetic offline"));
  await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 30_000 });
  await syncSwelloPostStatuses({ fetch: fetcher }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 30_000 });
  expect(new Set(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get("client_reference"))).size).toBe(2);
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid, statusCheckedAt: { not: null } } })).toBe(2);
});
it("honors Retry-After without blocking and stops the remaining batch", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "3600" } }));
  const now = Date.now();
  const result = await syncSwelloPostStatuses({ fetch: fetcher });
  expect(result.requests).toBe(1);
  const checked = await db.swelloOperation.findFirstOrThrow({ where: { scheduledPostId: pid, statusCheckedAt: { not: null } } });
  expect(checked.statusCheckedAt!.getTime()).toBeGreaterThanOrEqual(now + 3_600_000);
  // Durable cooldown also blocks an untouched sibling on a NEW invocation.
  expect((await syncSwelloPostStatuses({ fetch: fetcher })).requests).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await db.swelloOperation.update({ where: { id: checked.id }, data: { statusCheckedAt: new Date(now - 120_000) } });
  expect((await syncSwelloPostStatuses({ fetch: provider() })).requests).toBe(2);
});
it.each([false,true])("persists 429 cooldown despite a concurrent version change (longer deadline %s)",async longer=>{
 const future=new Date(Date.now()+7_200_000);
 const fetcher=vi.fn<typeof fetch>().mockImplementation(async url=>{
  const reference=new URL(String(url)).searchParams.get("client_reference")!;
  await db.swelloOperation.update({where:{clientReference:reference},data:{version:{increment:1},...(longer?{statusCheckedAt:future}:{})}});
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
    const reference = new URL(String(args[0])).searchParams.get("client_reference")!;
    const op = await db.swelloOperation.findUniqueOrThrow({ where: { clientReference: reference } });
    if (kind === "version") await db.swelloOperation.update({ where: { id: op.id }, data: { version: { increment: 1 } } });
    if (kind === "account") await db.connectedAccount.update({ where: { id: `swello-status-account-${op.remoteAccountId}` }, data: { userId: admin } });
    if (kind === "remoteMapping") await db.swelloAccountMapping.update({ where: { id: op.accountMappingId }, data: { remoteAccountId: op.remoteAccountId + 1000 } });
    if (kind === "target") {
      await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: `swello-status-account-${op.remoteAccountId}` } });
      await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: `swello-status-account-${op.remoteAccountId}` } });
    }
    if (kind === "cancel") await db.swelloOperation.create({ data: { scheduledPostId: pid, accountMappingId: op.accountMappingId, action: "CANCEL", revision: 1, requestBody: {}, requestHash: "synthetic", clientReference: `cancel-${op.id}`, idempotencyKey: `cancel-${op.id}`, remoteAccountId: op.remoteAccountId, state: "CANCEL_UNKNOWN" } });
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
    if (kind === "flag") swelloSwitch.enabled = false;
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
