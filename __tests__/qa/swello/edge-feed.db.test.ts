/**
 * Boosted edge cases in the Swello FEED (status sync, receipt and uncertain-
 * send reconciliation), end to end on the QA database: K4, K5, K6, K19 of the
 * edge-case hunt (spec docs/specs/2026-10-16-boosted-swello-overhaul.md).
 *
 * Owner rules this suite holds the code to: credits pay for posts that go out
 * (a share comes back once when Swello fails or cancels its post), a held post
 * that went out anyway is an admin incident, a duplicate POST is a second real
 * post (no feed read may be taken as absence when a row could not be read),
 * and creator text never names the partner.
 *
 * Real: route handlers, Prisma on PostgreSQL, the worker passes. Simulated:
 * Swello's HTTP only (helpers/boosted-lifecycle.ts, spec §3).
 *   scripts/qa/infra/createdb-lane.sh edge_feed
 *   QA_LANE=edge_feed scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_feed scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-feed.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, foreignRow, H, logs, M, money, notices, params, RAW_CODE, request, row,
  schedules, seedWorld, swelloError, SwelloSim, UNIT, type Platform, type World,
} from "./helpers/boosted-lifecycle";
import { accountLabel, ledger } from "./helpers/boosted-money";
import { feedRow, lostAnswer, scheduleAnswer, unavailableAfterWrite } from "./helpers/edge-feed";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn(), alert: vi.fn(), crashAfterRefund: false }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: fx.alert, resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));
// Death between steps: the process dies right after the refund row is written,
// inside the observation's transaction, before it commits.
vi.mock("@/lib/credits/refund", async (original) => {
  const real = await original<typeof import("@/lib/credits/refund")>();
  return { ...real, refundCreditsInTx: async (...args: Parameters<typeof real.refundCreditsInTx>) => {
    const result = await real.refundCreditsInTx(...args);
    if (fx.crashAfterRefund) { fx.crashAfterRefund = false; throw new Error("injected crash after the refund row"); }
    return result;
  } };
});

import { POST as createPost } from "@/app/api/posts/route";
import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { APPROVAL_DEADLINE_LEAD_MS, cancelHeldBoostedPastDeadline } from "@/lib/swello/approval-deadline";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { retryParkedSwelloSchedules } from "@/lib/swello/recover-intents";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";

assertQaDatabase();

const SCHEDULE = /^\/v1\/schedule$/;
let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
/** Move the clock (Date only; Prisma's own timers stay real). */
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const failedNotices = async (w: World) => (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
const refunds = async (w: World, pid: string) => (await ledger(w.uid, pid)).filter(r => r.type === "REFUND");
const UNAPPROVED = "BOOSTED_UNAPPROVED_POST_WENT_OUT";
const unapprovedAlerts = () => fx.alert.mock.calls.filter(([input]) => input?.code === UNAPPROVED);

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.alert.mockReset(); fx.crashAfterRefund = false;
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.useRealTimers();
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  expect(sim.scheduleCalls.filter(call => call.body?.force === true)).toEqual([]);
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  if (world) {
    // Never twice: every refund key is unique.
    const rows = await db.creditLedgerEntry.findMany({ where: { userId: world.uid, type: "REFUND" }, select: { idempotencyKey: true } });
    expect(new Set(rows.map(r => r.idempotencyKey)).size).toBe(rows.length);
  }
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupWorld(world); await db.$disconnect(); });

async function useWorld() {
  world = await seedWorld(sim);
  fx.uid = world.uid;
  return world;
}

/** The composer's save of a Boosted post on `platforms` (real POST /api/posts). */
async function save(w: World, platforms: Platform[], input: { held: boolean; at: Date }) {
  const video = await db.video.create({ data: { id: `${w.prefix}-own-${Math.random().toString(36).slice(2, 8)}`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  const res = await read(await createPost(request("/api/posts", "POST", {
    videoId: video.id, description: "Edge feed fixture", scheduledAt: input.at.toISOString(), campaignId: w.cid, creatorRequireApproval: input.held,
    accountIds: platforms.map(p => w.accounts[p].id),
    ...(platforms.includes("TIKTOK") ? { tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } } } : {}),
    ...(platforms.includes("YOUTUBE") ? { youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } } } : {}),
  })));
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return { res, pid: String(res.body.id) };
}
const targetOf = (post: Awaited<ReturnType<typeof row>>, w: World, platform: Platform) => post.targets.find(t => t.connectedAccountId === w.accounts[platform].id)!;
const opOf = (post: Awaited<ReturnType<typeof row>>, w: World, platform: Platform, revision = 1) => schedules(post.swelloOperations).find(op => op.remoteAccountId === w.accounts[platform].remote && op.revision === revision)!;

// ════════════════════════════════════════════════════════════════════════
describe("K4: Swello posts, fails or cancels a HELD post", () => {
  const OUTCOME = {
    posted: () => ({ status: "posted", posted_at: new Date(Date.now() - 5 * M).toISOString(), url: "https://instagram.com/p/x" }),
    failed: () => ({ status: "failed", failure_reason: "account_unavailable" }),
    cancelled: () => ({ status: "cancelled", failure_reason: null }),
  };
  it.each([
    ["posted", "a CANCEL_LOCKED row"], ["posted", "no cancel row yet"],
    ["failed", "a CANCEL_LOCKED row"], ["failed", "no cancel row yet"],
    ["cancelled", "a CANCEL_LOCKED row"], ["cancelled", "no cancel row yet"],
  ] as const)("%s at the partner, with %s: the target and post move, the creator is told once, money settles once, the sweep lets go", async (outcome, cancelRow) => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { res, pid } = await save(w, ["INSTAGRAM"], { held: true, at });
    expect(res.body).toMatchObject({ held: true, status: "PENDING_APPROVAL" });
    const op = opOf(await row(pid), w, "INSTAGRAM");
    expect(op).toMatchObject({ state: "RECEIPT_CONFIRMED" });
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    if (cancelRow === "a CANCEL_LOCKED row") {
      // Not approved by the cutoff: the sweep's DELETE meets Swello's lock.
      travel(op.remoteScheduledFor!.getTime() - APPROVAL_DEADLINE_LEAD_MS + 2 * M - Date.now());
      sim.once("DELETE", () => swelloError(423, "locked"), /^\/v1\/schedule\/\d+$/);
      await cancelHeldBoostedPastDeadline({ userId: w.uid });
      expect((await row(pid)).swelloOperations.filter(o => o.action === "CANCEL").map(o => o.state)).toEqual(["CANCEL_LOCKED"]);
      expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    }
    travel(at.getTime() + 5 * M - Date.now());
    const stored = Object.assign(feedRow(sim, "instagram"), OUTCOME[outcome]());
    const deletes = sim.deleteCalls.length;
    await syncSwelloPostStatuses();

    const after = await row(pid);
    const target = targetOf(after, w, "INSTAGRAM");
    const told = await notices(w.uid);
    if (outcome === "posted") {
      expect(target).toMatchObject({ status: "PUBLISHED", publishedAt: new Date(stored.posted_at!), providerPostId: op.remotePostId });
      expect(after.status).toBe("PUBLISHED");
      expect(told.filter(n => n.title === "Your Boosted post is live on Instagram")).toHaveLength(1);
      expect(told.filter(n => n.type === "POST_FAILED")).toEqual([]);
      // It went out without approval: an admin incident, said once.
      expect(unapprovedAlerts()).toHaveLength(1);
      expect(unapprovedAlerts()[0][0]).toMatchObject({ entityId: pid, message: expect.stringMatching(/unapproved/i) });
      expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    } else {
      expect(target.status).toBe("FAILED");
      expect(after.status).toBe("FAILED");
      expect(await refunds(w, pid)).toEqual([{ type: "REFUND", credits: UNIT, key: `swello:share:${op.id}`, memo: expect.stringContaining(accountLabel("INSTAGRAM")) }]);
      const failed = told.filter(n => n.type === "POST_FAILED");
      expect(failed).toHaveLength(1);
      expect(failed[0].title).toBe("Your Boosted post did not go out on Instagram");
      expect(failed[0].body).not.toMatch(/swello/i);
      expect(failed[0].body).not.toMatch(RAW_CODE);
      expect(unapprovedAlerts()).toEqual([]);
    }
    // The sweep is done with it: not selected, no DELETE. A later sync changes nothing.
    const swept = await cancelHeldBoostedPastDeadline({ userId: w.uid });
    expect(swept.map(r => r.postId)).not.toContain(pid);
    expect(sim.deleteCalls).toHaveLength(deletes);
    travel(2 * M);
    await syncSwelloPostStatuses();
    expect(await refunds(w, pid)).toHaveLength(outcome === "posted" ? 0 : 1);
    expect(await notices(w.uid)).toHaveLength(told.length);
    expect(unapprovedAlerts()).toHaveLength(outcome === "posted" ? 1 : 0);
    expect(sim.scheduleCalls).toHaveLength(1);
    if (outcome === "posted") return;
    // Nothing went out, so a new time schedules it again (a new revision,
    // still held, charged once); a settled locked cancel never blocks that.
    const again = await read(await patch(pid, { scheduledAt: boostedSlot(6 * H).toISOString() }));
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const next = await row(pid);
    expect(next).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(opOf(next, w, "INSTAGRAM", 2)).toMatchObject({ state: "RECEIPT_CONFIRMED" });
    expect(sim.scheduleCalls).toHaveLength(2);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K5: Swello fails an APPROVED post at post time", () => {
  const three: Platform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE"];

  it("one of three fails (device_error) at slot + 70m: that share back once, named; one notice in words; a later edit is a plain lock sentence, never 'already went out or failed'", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await save(w, three, { held: false, at });
    travel(at.getTime() + 70 * M - Date.now());
    Object.assign(feedRow(sim, "tiktok"), { status: "failed", failure_reason: "device_error" });
    await syncSwelloPostStatuses();
    const after = await row(pid);
    const tiktok = opOf(after, w, "TIKTOK");
    expect(targetOf(after, w, "TIKTOK").status).toBe("FAILED");
    expect([targetOf(after, w, "INSTAGRAM").status, targetOf(after, w, "YOUTUBE").status]).toEqual(["SCHEDULED", "SCHEDULED"]);
    expect(after.status).toBe("SCHEDULED");
    expect(await refunds(w, pid)).toEqual([{ type: "REFUND", credits: UNIT, key: `swello:share:${tiktok.id}`, memo: expect.stringContaining(accountLabel("TIKTOK")) }]);
    const told = await failedNotices(w);
    expect(told).toHaveLength(1);
    expect(told[0].title).toBe("Your Boosted post did not go out on TikTok");
    expect(told[0].body).toContain(swelloRefusalCopy("DEVICE_ERROR"));
    expect([told[0].title, told[0].body].join(" ")).not.toMatch(/swello/i);
    expect(told[0].body).not.toMatch(RAW_CODE);
    // The sync again: no second refund, no second notice.
    travel(2 * M);
    await syncSwelloPostStatuses();
    expect(await refunds(w, pid)).toHaveLength(1);
    expect(await failedNotices(w)).toHaveLength(1);
    // Owner rule: Swello locks 2h before the jittered time, and IG/YT's times
    // have passed, so no edit can be made now; it says so plainly (not TERMINAL).
    const edit = await read(await patch(pid, { description: "x" }));
    expect(edit.status, JSON.stringify(edit.body)).toBe(423);
    expect(edit.body.error).toBe(swelloRefusalCopy("LOCKED"));
    expect(sim.patchCalls).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
  });

  it("one of three fails early (account_unavailable): a caption edit reaches only the two live accounts (200)", async () => {
    const w = await useWorld();
    const { pid } = await save(w, three, { held: false, at: boostedSlot(8 * H) });
    Object.assign(feedRow(sim, "tiktok"), { status: "failed", failure_reason: "account_unavailable" });
    await syncSwelloPostStatuses();
    expect(targetOf(await row(pid), w, "TIKTOK").status).toBe("FAILED");
    expect(await refunds(w, pid)).toHaveLength(1);
    const edit = await read(await patch(pid, { description: "x" }));
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(sim.patchCalls.map(call => Number(call.path.split("/").pop())).sort()).toEqual([feedRow(sim, "instagram").content_id, feedRow(sim, "youtube").content_id].sort());
    expect(String(edit.body.scheduleWarning)).toContain(`${accountLabel("TIKTOK")} stays off this post`);
    expect(String(edit.body.scheduleWarning)).not.toMatch(/swello/i);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
  });

  it("all three fail: the post is FAILED and every share comes back; a new time is a new revision, charged once", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await save(w, three, { held: false, at });
    travel(at.getTime() + 70 * M - Date.now());
    for (const platform of ["instagram", "tiktok", "youtube"]) Object.assign(feedRow(sim, platform), { status: "failed", failure_reason: "device_error" });
    await syncSwelloPostStatuses();
    let after = await row(pid);
    expect(after.status).toBe("FAILED");
    expect(after.targets.map(t => t.status)).toEqual(["FAILED", "FAILED", "FAILED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect((await refunds(w, pid)).map(r => r.key).sort()).toEqual(schedules(after.swelloOperations).map(op => `swello:share:${op.id}`).sort());
    expect(await failedNotices(w)).toHaveLength(3);

    const res = await read(await patch(pid, { scheduledAt: boostedSlot(6 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(swelloRefusalCopy("TERMINAL"));
    after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(schedules(after.swelloOperations).filter(op => op.revision === 2).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(after.targets.map(t => t.status)).toEqual(["SCHEDULED", "SCHEDULED", "SCHEDULED"]);
    expect(sim.scheduleCalls).toHaveLength(6);
    expect((await ledger(w.uid, pid)).map(r => r.type)).toEqual(["DEBIT", "REFUND", "REFUND", "REFUND", "DEBIT"]);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
    // The Activity Log the creator reads names the partner nowhere, and no raw code.
    const lines = (await logs(pid)).map(l => l.message);
    expect(lines.some(l => l.includes("credits returned for"))).toBe(true);
    expect(lines.filter(l => /swello/i.test(l) || RAW_CODE.test(l))).toEqual([]);
  });
});

describe("K4/K5 races on the status-sync write", () => {
  const three: Platform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE"];

  it("two syncs at once (Promise.all): one FAILED, one refund, one notice", async () => {
    const w = await useWorld();
    const { pid } = await save(w, three, { held: false, at: boostedSlot(8 * H) });
    Object.assign(feedRow(sim, "tiktok"), { status: "failed", failure_reason: "media_rejected" });
    await Promise.all([syncSwelloPostStatuses(), syncSwelloPostStatuses()]);
    expect(targetOf(await row(pid), w, "TIKTOK").status).toBe("FAILED");
    expect(await refunds(w, pid)).toHaveLength(1);
    expect(await failedNotices(w)).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
  });

  it("a crash right after the refund row rolls the observation back whole; the next sync does it once", async () => {
    const w = await useWorld();
    const { pid } = await save(w, three, { held: false, at: boostedSlot(8 * H) });
    Object.assign(feedRow(sim, "tiktok"), { status: "failed", failure_reason: "media_rejected" });
    fx.crashAfterRefund = true;
    await expect(syncSwelloPostStatuses()).rejects.toThrow("injected crash after the refund row");
    let after = await row(pid);
    expect(targetOf(after, w, "TIKTOK").status).toBe("SCHEDULED");
    expect(opOf(after, w, "TIKTOK").remoteStatus).not.toBe("failed");
    expect(await refunds(w, pid)).toEqual([]);
    expect(await failedNotices(w)).toEqual([]);
    travel(2 * M);
    await syncSwelloPostStatuses();
    after = await row(pid);
    expect(targetOf(after, w, "TIKTOK").status).toBe("FAILED");
    expect((await refunds(w, pid)).map(r => r.key)).toEqual([`swello:share:${opOf(after, w, "TIKTOK").id}`]);
    expect(await failedNotices(w)).toHaveLength(1);
  });

  it("a share returned at Swello's failure, then the creator cancels the rest: the live two cancel and refund, nothing twice, no funding wedge", async () => {
    const w = await useWorld();
    const { pid } = await save(w, three, { held: false, at: boostedSlot(8 * H) });
    Object.assign(feedRow(sim, "tiktok"), { status: "failed", failure_reason: "account_unavailable" });
    await syncSwelloPostStatuses();
    expect(await refunds(w, pid)).toHaveLength(1);
    const res = await read(await del(pid));
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(500);
    expect(String(res.body.code ?? "")).not.toContain("FUNDING_CHANGED");
    const deleted = sim.deleteCalls.map(call => Number(call.path.split("/").pop()));
    expect(deleted).toEqual(expect.arrayContaining([feedRow(sim, "instagram").content_id, feedRow(sim, "youtube").content_id]));
    const after = await row(pid);
    const cancels = after.swelloOperations.filter(o => o.action === "CANCEL");
    const liveIds = [opOf(after, w, "INSTAGRAM").id, opOf(after, w, "YOUTUBE").id];
    expect(cancels.filter(o => liveIds.includes((o.requestBody as { scheduleOperationId: string }).scheduleOperationId)).map(o => o.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect([targetOf(after, w, "INSTAGRAM").status, targetOf(after, w, "YOUTUBE").status]).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K6: a feed row the strict schema skips is never read as absence", () => {
  it.each([
    ["status 'processing'", scheduleAnswer({ row: { status: "processing" }, post: { status: "processing" } })],
    ["account_id null", scheduleAnswer({ row: { account_id: null }, post: { account_id: null } })],
    ["url '' (answer lost)", lostAnswer({ url: "" })],
  ] as const)("%s: the uncertain send stays unresolved; no refund, no 'never received', never sent again", async (_name, answer) => {
    const w = await useWorld();
    sim.once("POST", answer, SCHEDULE);
    const { pid } = await save(w, ["TIKTOK"], { held: false, at: boostedSlot(5 * H) });
    expect(opOf(await row(pid), w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", remoteContentId: null, remotePostId: null });
    travel(31 * M);
    const feeds = sim.feedCalls.length;
    await runSwelloReceiptReconciliation();
    expect(sim.feedCalls.length).toBeGreaterThan(feeds);
    const after = await row(pid);
    expect(opOf(after, w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", refusalCode: null, remoteContentId: null });
    expect(after.status).toBe("SCHEDULED");
    expect(targetOf(after, w, "TIKTOK").status).toBe("SCHEDULED");
    expect(await refunds(w, pid)).toEqual([]);
    expect((await notices(w.uid)).filter(n => /never received/i.test(n.body))).toEqual([]);
    expect(sim.scheduleCalls).toHaveLength(1);
  });

  it("a parked 503 whose post Swello did write, behind a skipped row: the retry pass never POSTs it again", async () => {
    const w = await useWorld();
    sim.once("POST", unavailableAfterWrite({ account_id: null }), SCHEDULE);
    const { pid } = await save(w, ["TIKTOK"], { held: false, at: boostedSlot(5 * H) });
    expect(opOf(await row(pid), w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", refusalCode: "RETRY:TEMPORARILY_UNAVAILABLE", remoteContentId: null });
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + 2_000) });
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + 60_000) });
    expect(sim.feedCalls.length).toBeGreaterThan(0);
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(opOf(await row(pid), w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", remoteContentId: null });
    expect(await refunds(w, pid)).toEqual([]);
  });

  it("an unreadable row of SOMEONE ELSE's post (no account_id, another time) never blocks the verdict: a send that never arrived settles once, refunded", async () => {
    const w = await useWorld();
    // Another post in the multi-account feed that the strict schema cannot read.
    sim.foreign.push({ ...foreignRow("tiktok"), account_id: null, status: "queued", posted_at: null } as unknown as ReturnType<typeof foreignRow>);
    sim.once("POST", () => { throw new TypeError("lost before write"); }, SCHEDULE);
    const { pid } = await save(w, ["TIKTOK"], { held: false, at: boostedSlot(5 * H) });
    expect(opOf(await row(pid), w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", remoteContentId: null });
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    const after = await row(pid);
    expect(opOf(after, w, "TIKTOK")).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
    expect(targetOf(after, w, "TIKTOK").status).toBe("FAILED");
    expect(await refunds(w, pid)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(1);
  });

  it("our own unreadable row keeps the send unresolved: it moves to the back of the page, and past its slot admins are told", async () => {
    const w = await useWorld();
    sim.once("POST", scheduleAnswer({ row: { account_id: null }, post: { account_id: null } }), SCHEDULE);
    const at = boostedSlot(5 * H);
    const { pid } = await save(w, ["TIKTOK"], { held: false, at });
    travel(31 * M);
    const before = opOf(await row(pid), w, "TIKTOK");
    await runSwelloReceiptReconciliation();
    const rotated = opOf(await row(pid), w, "TIKTOK");
    expect(rotated).toMatchObject({ state: "UNKNOWN", refusalCode: null, version: before.version });
    expect(rotated.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const unresolved = () => fx.alert.mock.calls.filter(([input]) => input?.code === "BOOSTED_SEND_UNRESOLVED");
    expect(unresolved()).toEqual([]);
    travel(at.getTime() + 62 * M - Date.now());
    await runSwelloReceiptReconciliation();
    expect(unresolved().length).toBeGreaterThanOrEqual(1);
    expect(unresolved()[0][0]).toMatchObject({ severity: "ERROR", entityType: "SwelloOperation", entityId: rotated.id });
    expect(opOf(await row(pid), w, "TIKTOK")).toMatchObject({ state: "UNKNOWN", refusalCode: null });
    expect(await refunds(w, pid)).toEqual([]);
    expect(sim.scheduleCalls).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K19: Swello echoing client_reference as null or upper-cased is not a mismatch", () => {
  const echoes = { null: () => null, "upper-cased": (ref: string) => ref.toUpperCase() } as const;

  async function postedLater(w: World, pid: string, at: Date) {
    travel(at.getTime() + 5 * M - Date.now());
    Object.assign(feedRow(sim, "instagram"), { status: "posted", posted_at: new Date(Date.now() - 5 * M).toISOString(), url: "https://www.instagram.com/reel/ABCdef123/" });
    await syncSwelloPostStatuses();
    const after = await row(pid);
    expect(targetOf(after, w, "INSTAGRAM")).toMatchObject({ status: "PUBLISHED", providerPostId: feedRow(sim, "instagram").id });
    expect(after.status).toBe("PUBLISHED");
    expect(opOf(after, w, "INSTAGRAM")).toMatchObject({ remoteStatus: "posted", remoteUrl: "https://www.instagram.com/reel/ABCdef123/" });
    expect((await notices(w.uid)).filter(n => n.title === "Your Boosted post is live on Instagram")).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: UNIT })]);
  }

  it.each(Object.keys(echoes) as Array<keyof typeof echoes>)("echo %s in the POST answer and the feed: confirmed by id, content, platform and account; then posted with its link", async name => {
    const w = await useWorld();
    sim.once("POST", (call, s) => {
      const echo = echoes[name](String(call.body!.client_reference));
      return scheduleAnswer({ data: { client_reference: echo }, post: { client_reference: echo }, row: { client_reference: echo } })(call, s);
    }, SCHEDULE);
    const at = boostedSlot(5 * H);
    const { pid } = await save(w, ["INSTAGRAM"], { held: false, at });
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    const stored = feedRow(sim, "instagram");
    expect(opOf(await row(pid), w, "INSTAGRAM")).toMatchObject({ state: "RECEIPT_CONFIRMED", remotePostId: stored.id, remoteContentId: stored.content_id, remoteAccountId: w.accounts.INSTAGRAM.remote });
    await postedLater(w, pid, at);
  });

  it("a lost answer, then a feed row echoing null: received by documented fields, confirmed by the receipt pass, then posted", async () => {
    const w = await useWorld();
    sim.once("POST", lostAnswer({ client_reference: null }), SCHEDULE);
    const at = boostedSlot(5 * H);
    const { pid } = await save(w, ["INSTAGRAM"], { held: false, at });
    expect(opOf(await row(pid), w, "INSTAGRAM")).toMatchObject({ state: "UNKNOWN" });
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    await runSwelloReceiptReconciliation();
    const stored = feedRow(sim, "instagram");
    expect(opOf(await row(pid), w, "INSTAGRAM")).toMatchObject({ state: "RECEIPT_CONFIRMED", remotePostId: stored.id, remoteContentId: stored.content_id });
    await postedLater(w, pid, at);
  });
});
