/**
 * The approval deadline of a held Boosted post, edge cases (edge hunt
 * 2026-10-17: K1, K8, K10, K15, K16, K17), on the QA database.
 *
 * Owner rules: a held post is sent to Swello AT SAVE; approval is Ripple-side
 * only; not approved by 3h before its earliest posting time -> Ripple cancels it
 * at Swello and refunds; Swello locks 2h before its jittered time; GET /v1/posts
 * is cached ~5 min; creator text never says "Swello".
 *
 * Real: every route handler, Prisma on PostgreSQL, the worker sweeps.
 * Simulated: Swello's HTTP only (helpers/boosted-lifecycle.ts + helpers/edge-deadline.ts).
 * Seams: the deadline sweep's cancel call (to run a creator, brand or approval
 * right before or right after it) and one injected inbox failure.
 *
 *   scripts/qa/infra/createdb-lane.sh edge_deadline
 *   QA_LANE=edge_deadline scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_deadline scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-deadline.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma as db } from "@/lib/prisma";
import { grantCycleCredits } from "@/lib/credits/cycle";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, PLATFORMS, RAW_CODE, request, row, schedules, seedPost,
  seedWorld, swelloError, targetStatuses, UNIT, type Platform, type World,
} from "./helpers/boosted-lifecycle";
import { breakJournal, contentPath, EdgeSwelloSim, gate, keepTargets, refundsByKey } from "./helpers/edge-deadline";

const fx = vi.hoisted(() => ({
  uid: "", brand: "", queue: vi.fn(), sheet: vi.fn(),
  beforeCancel: null as null | (() => Promise<void>),
  afterCancel: null as null | (() => Promise<void>),
  failNotice: null as null | RegExp,
}));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/brand-auth", async (original) => ({ ...(await original<typeof import("@/lib/brand-auth")>()), requireBrandSession: async () => ({ userId: fx.brand, brandId: fx.brand, teamRole: "OWNER", error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));
// The real cancel, with a seam on each side of the FIRST call (the sweep's):
// what another actor does right before it, or right after its DELETEs.
vi.mock("@/lib/swello/remote-cancellation", async (original) => {
  const real = await original<typeof import("@/lib/swello/remote-cancellation")>();
  return { ...real, cancelSwelloGroupAndRefund: async (...args: Parameters<typeof real.cancelSwelloGroupAndRefund>) => {
    const before = fx.beforeCancel; fx.beforeCancel = null;
    if (before) await before();
    const result = await real.cancelSwelloGroupAndRefund(...args);
    const after = fx.afterCancel; fx.afterCancel = null;
    if (after) await after();
    return result;
  } };
});
// One failed inbox write, answered the way createNotification answers a DB error.
vi.mock("@/lib/notification-service", async (original) => {
  const real = await original<typeof import("@/lib/notification-service")>();
  return { ...real, createNotification: async (input: Parameters<typeof real.createNotification>[0]) => {
    if (fx.failNotice?.test(input.title)) { fx.failNotice = null; return { ok: false, error: "synthetic inbox failure" }; }
    return real.createNotification(input);
  } };
});

import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { POST as brandApprove } from "@/app/api/posts/[id]/approve/route";
import { POST as brandReject } from "@/app/api/posts/[id]/reject/route";
import { GET as brandQueue } from "@/app/api/brand/approval/route";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { APPROVAL_DEADLINE_LEAD_MS, cancelHeldBoostedPastDeadline, easternLabel } from "@/lib/swello/approval-deadline";
import { reconcileRemoteSwelloEdit } from "@/lib/swello/remote-edit";

assertQaDatabase();

let sim: EdgeSwelloSim;
let worlds: World[] = [];

const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
const approve = (pid: string) => selfApprove(request(`/api/posts/${pid}/self-approve`, "POST"), params({ id: pid }));
const brandApproves = (pid: string) => brandApprove(request(`/api/posts/${pid}/approve`, "POST"), params({ id: pid }));
const brandRejects = (pid: string, reason: string) => brandReject(request(`/api/posts/${pid}/reject`, "POST", { reason }), params({ id: pid }));
const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
/** Move the clock (Date only; Prisma's own timers stay real). */
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const NOT_APPROVED = "Your Boosted post was not approved in time";
const deadlineNotices = async (uid: string) => (await notices(uid)).filter(n => n.title === NOT_APPROVED);
const cancelsOf = <T extends { action: string }>(ops: T[]) => ops.filter(op => op.action === "CANCEL");

async function useWorld(options: { brand?: boolean; credits?: boolean } = {}) {
  const world = await seedWorld(sim, options);
  worlds.push(world);
  fx.uid = world.uid; fx.brand = world.brand ?? "";
  return world;
}

/** A held Boosted post on `platforms`, scheduled with Swello through the real
 * door (PATCH scheduledAt of a never-sent held post), receipt-confirmed. */
async function heldAtSwello(w: World, at: Date, options: { platforms?: readonly Platform[]; creatorRequireApproval?: boolean } = {}) {
  const platforms = options.platforms ?? PLATFORMS;
  fx.uid = w.uid;
  const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 90 * 24 * H), creatorRequireApproval: options.creatorRequireApproval ?? true });
  await keepTargets(w, pid, platforms);
  const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ held: true });
  const after = await row(pid);
  expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
  expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(platforms.map(() => "RECEIPT_CONFIRMED"));
  return pid;
}

/** The post's approval deadline: its earliest jittered Swello time minus 3h. */
async function deadlineOf(pid: string) {
  const ops = schedules((await row(pid)).swelloOperations);
  return Math.min(...ops.map(op => op.remoteScheduledFor!.getTime())) - APPROVAL_DEADLINE_LEAD_MS;
}

/** Every credit amount a creator-facing sentence claims was returned. */
async function creditsClaimed(uid: string, pid: string) {
  const sentences = [...(await notices(uid)).map(n => n.body), ...(await logs(pid)).map(l => l.message)];
  return sentences.flatMap(text => [...text.matchAll(/(\d+(?:\.\d+)?) credits were returned/g)].map(match => Number(match[1])));
}

beforeEach(() => {
  sim = new EdgeSwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset();
  fx.beforeCancel = null; fx.afterCancel = null; fx.failNotice = null;
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.useRealTimers();
  fx.beforeCancel = null; fx.afterCancel = null; fx.failNotice = null;
  const journalled = await db.swelloOperation.findMany({ where: { action: "SCHEDULE", scheduledPost: { userId: { in: worlds.map(w => w.uid) } } }, select: { clientReference: true } });
  try {
    // A Boosted post never reaches a legacy rail, and nothing but Swello is called.
    expect(fx.queue).not.toHaveBeenCalled();
    expect(fx.sheet).not.toHaveBeenCalled();
    expect(sim.unexpected).toEqual([]);
    expect(sim.scheduleCalls.filter(call => call.body?.force === true)).toEqual([]);
    // Never a second real post: at most one POST per SCHEDULE row Ripple journalled.
    const sent = sim.scheduleCalls.map(call => String(call.body?.client_reference));
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent.filter(ref => !journalled.some(op => op.clientReference === ref))).toEqual([]);
  } finally {
    for (const w of worlds) await cleanupWorld(w);
    worlds = [];
    vi.unstubAllEnvs(); vi.unstubAllGlobals();
  }
});
afterAll(async () => { for (const w of worlds) await cleanupWorld(w); await db.$disconnect(); });

// ════════════════════════════════════════════════════════════════════════
describe("K1: stuck held posts never starve the deadline sweep", () => {
  it("10 stuck held posts (423, a lost DELETE, already posted, a broken journal) do not block an 11th: it is taken off, refunded and announced; the stuck ones back off", async () => {
    const w = await useWorld();
    // Eleven held posts on the same accounts, 6h+ apart (Swello spacing); the 11th is the latest.
    const pids: string[] = [];
    let at = boostedSlot(4 * H);
    for (let i = 0; i < 11; i++) {
      pids.push(await heldAtSwello(w, at, i === 10 ? { platforms: ["INSTAGRAM", "TIKTOK"] } : {}));
      at = boostedSlot(6 * H + 5 * M, at.getTime());
    }
    const [eleventh, stuck] = [pids[10], pids.slice(0, 10)];
    const locked = stuck.slice(0, 3), lost = stuck.slice(3, 6), posted = stuck.slice(6, 8), broken = stuck.slice(8, 10);
    for (const pid of locked) { const path = await contentPath(pid); for (let i = 0; i < 3; i++) sim.once("DELETE", () => swelloError(423, "locked"), path); }
    // A lost DELETE is re-sent on every tick once its lease ran out (K2): it times out every time here.
    for (const pid of lost) { const path = await contentPath(pid); for (let i = 0; i < 12; i++) sim.once("DELETE", () => { throw new TypeError("synthetic DELETE timeout"); }, path); }
    for (const pid of posted) { const path = await contentPath(pid); for (const post of sim.posts.filter(p => path.test(`/v1/schedule/${p.content_id}`))) post.status = "posted"; }
    for (const pid of broken) await breakJournal(pid);
    expect(await money(w, eleventh)).toEqual({ charged: 2 * UNIT, refunded: 0 });
    expect(2 * UNIT).toBe(1);

    // Past the 11th post's deadline (so every earlier one's too), then three 2-minute ticks.
    const deadline = await deadlineOf(eleventh);
    travel(deadline + 2 * M - Date.now());
    const ticks = [];
    for (let i = 0; i < 3; i++) {
      ticks.push(await cancelHeldBoostedPastDeadline({ userId: w.uid, limit: 10 }));
      travel(2 * M);
    }

    // The 11th went: one DELETE per content, refunded once per account, held, told once.
    const path = await contentPath(eleventh);
    expect(sim.deleteCalls.filter(call => path.test(call.path))).toHaveLength(2);
    const after = await row(eleventh);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const cancels = cancelsOf(after.swelloOperations);
    expect(cancels.map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    const refunds = await refundsByKey(w.uid, eleventh);
    expect(refunds.map(r => r.key).sort()).toEqual(cancels.map(op => `swello:remote-cancel:${op.id}`).sort());
    expect(await money(w, eleventh)).toEqual({ charged: 1, refunded: 1 });
    const told = (await db.notification.findMany({ where: { userId: w.uid, title: NOT_APPROVED }, select: { type: true, dedupeKey: true, body: true } }));
    expect(told).toEqual([{ type: "POST_FAILED", dedupeKey: `swello-approval-deadline:${eleventh}:1`, body: expect.stringContaining("Your 1 credits were returned.") }]);
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect(told[0].body).not.toMatch(/swello/i);

    // The stuck ones: each tried once, never DELETEd twice, and not picked again
    // on the next ticks. A lost DELETE is not stuck: it is re-sent on each tick
    // (3 accounts x 3 ticks), yet never takes the 11th's slot.
    for (const pid of [...locked, ...posted]) {
      const mine = await contentPath(pid);
      expect(sim.deleteCalls.filter(call => mine.test(call.path)), pid).toHaveLength(3);
    }
    for (const pid of lost) {
      const mine = await contentPath(pid);
      expect(sim.deleteCalls.filter(call => mine.test(call.path)), pid).toHaveLength(9);
    }
    for (const pid of broken) {
      const mine = await contentPath(pid);
      expect(sim.deleteCalls.filter(call => mine.test(call.path)), pid).toEqual([]);
    }
    expect(sim.deleteCalls).toHaveLength(5 * 3 + 3 * 9 + 2);
    expect(ticks[0].map(r => r.postId).sort()).toEqual([...stuck].sort());
    for (const tick of ticks.slice(1)) {
      expect(tick.map(r => r.postId).filter(id => stuck.includes(id)).sort()).toEqual([...lost].sort());
      expect(tick.filter(r => lost.includes(r.postId)).every(r => r.status === "PENDING")).toBe(true);
    }
    expect(ticks.flat().filter(r => r.postId === eleventh)).toEqual([{ postId: eleventh, status: "CANCELLED", refundedCredits: 1 }]);
    // A refusal is retried once its backoff passes, never on every tick.
    travel(11 * M);
    const later = await cancelHeldBoostedPastDeadline({ userId: w.uid, limit: 10 });
    expect(later.map(r => r.postId).filter(id => !lost.includes(id)).sort()).toEqual([...broken].sort());
    expect(later.filter(r => broken.includes(r.postId)).every(r => r.status === "ERROR")).toBe(true);
    expect((await deadlineNotices(w.uid))).toHaveLength(1);
  }, 240_000);
});

// ════════════════════════════════════════════════════════════════════════
describe("K8: the 2-minute sweep never sends a held post past its approval cutoff", () => {
  async function heldNeverSent(w: World) {
    // Saved while the creator had no credits: held, selected for Swello, nothing sent.
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 90 * 24 * H) });
    const at = boostedSlot(26 * H);
    const saved = await read(await patch(pid, { scheduledAt: at.toISOString() }));
    expect(saved.status, JSON.stringify(saved.body)).toBe(202);
    expect(saved.body).toMatchObject({ swello: "BLOCKED" });
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: at, swelloOperations: [] });
    // Swello would jitter it the full hour early, and lock it 2h before that.
    sim.jitter = { instagram: -60, tiktok: -60, youtube: -60 };
    sim.enforceLock = true;
    return { pid, at };
  }

  it("credits arrive at T-3h30m: nothing is sent or charged, and the creator is told once (across 3 ticks) to pick a new time", async () => {
    const w = await useWorld({ credits: false });
    const { pid, at } = await heldNeverSent(w);
    travel(at.getTime() - (3 * H + 30 * M) - Date.now());
    await grantCycleCredits({ userId: w.uid, plan: "MAX", cycleKey: `${w.prefix}-topup` });
    const before = (await notices(w.uid)).length;
    for (let i = 0; i < 3; i++) { await retryPendingDriveSwelloPosts({ userId: w.uid }); travel(2 * M); }

    expect(sim.scheduleCalls).toEqual([]);
    expect(sim.writes).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 0, refunded: 0 });
    const after = await row(pid);
    expect(after.swelloOperations).toEqual([]);
    // It can no longer be approved for this time: off the sweep, never sent, the creator picks a new time.
    expect(after).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    const told = (await notices(w.uid)).slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: "POST_FAILED", dedupeKey: `swello-drive-lead-time:${pid}:${at.getTime()}` });
    expect(told[0].body).toMatch(/no longer be approved in time/);
    expect(told[0].body).toContain(easternLabel(new Date(at.getTime() - H - APPROVAL_DEADLINE_LEAD_MS)));
    expect(told[0].body).toMatch(/Pick a later time/);
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect(told[0].body).not.toMatch(/swello/i);
    expect((await logs(pid)).filter(l => /no longer be approved in time/.test(l.message))).toHaveLength(1);
    expect((await deadlineNotices(w.uid))).toEqual([]);
  });

  it("control: credits arrive at T-5h: it is sent once, charged once, stays held, and is not taken off", async () => {
    const w = await useWorld({ credits: false });
    const { pid, at } = await heldNeverSent(w);
    travel(at.getTime() - 5 * H - Date.now());
    await grantCycleCredits({ userId: w.uid, plan: "MAX", cycleKey: `${w.prefix}-topup` });
    for (let i = 0; i < 3; i++) { await retryPendingDriveSwelloPosts({ userId: w.uid }); travel(2 * M); }
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.deleteCalls).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect((await deadlineNotices(w.uid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K10: a Change Time Swello answered moves the deadline even while its readback is cached", () => {
  it("moved LATER 3 min before the old deadline: not cancelled at it, approvable after it, confirmed once the cache clears", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, boostedSlot(4 * H));
    const oldEarliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    const oldDeadline = oldEarliest - APPROVAL_DEADLINE_LEAD_MS;
    // "13:57": Swello's feed is cached as it is now; the creator moves the post ~3h later.
    travel(oldDeadline - 3 * M - Date.now());
    sim.cache(5 * M);
    sim.jitter = { instagram: 12, tiktok: 12, youtube: 12 };
    const next = boostedSlot(3 * H, oldEarliest);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.held).toBe(true);
    const edits = (await row(pid)).swelloOperations.filter(op => op.action === "PATCH");
    expect(edits.map(op => op.state)).toEqual(["RECEIPT_PENDING", "RECEIPT_PENDING", "RECEIPT_PENDING"]);
    expect(sim.posts.every(post => post.scheduled_for === new Date(next.getTime() + 12 * M).toISOString())).toBe(true);

    // "14:01:01": the old deadline plus the sweep grace. The readback is still the cached one.
    travel(oldDeadline + 61_000 - Date.now());
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    let after = await row(pid);
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await deadlineNotices(w.uid)).toEqual([]);

    // "14:02": approval is not too late (and the 5-minute cache has cleared).
    travel(oldDeadline + 2 * M + 5_000 - Date.now());
    const ok = await read(await approve(pid));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    // The cache has cleared: the readback confirms Swello's new jittered time.
    for (const op of edits) await reconcileRemoteSwelloEdit({ userId: w.uid, scheduledPostId: pid }, op.id);
    after = await row(pid);
    expect(after.swelloOperations.filter(op => op.action === "PATCH").map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: next });
    expect(sim.deleteCalls).toEqual([]);
    expect(sim.writes).toHaveLength(6);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K15: the deadline cancel races a creator Cancel, a brand Deny, and an approval", () => {
  /** A held post on two accounts (1 credit) and the clock just past its deadline + grace. */
  async function dueHeldPost(w: World, options: { creatorRequireApproval?: boolean } = {}) {
    const pid = await heldAtSwello(w, boostedSlot(4 * H), { platforms: ["INSTAGRAM", "TIKTOK"], ...options });
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 0 });
    const deadline = await deadlineOf(pid);
    return { pid, deadline };
  }
  const gated = (wait: Promise<void>) => sim.once("DELETE", async (call, s) => { await wait; return s.defaultAnswer(call); });

  it("A: the creator's Cancel lands while the sweep is mid-cancel: CANCELLED, never flipped back to held, no deadline notice, refunded once", async () => {
    const w = await useWorld();
    const { pid, deadline } = await dueHeldPost(w);
    travel(deadline + 61_000 - Date.now());
    const sweepGate = gate(), creatorGate = gate();
    gated(sweepGate.wait); gated(creatorGate.wait);
    let creator: Promise<{ status: number; body: Record<string, unknown> }> | null = null;
    fx.afterCancel = async () => { creatorGate.open(); await creator; };
    const sweep = cancelHeldBoostedPastDeadline({ userId: w.uid });
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(1));
    creator = del(pid).then(read);
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(2));
    sweepGate.open();
    await sweep;
    const answer = await creator;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body).toMatchObject({ success: true, cancelled: true });
    let after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 1 });
    expect((await refundsByKey(w.uid, pid)).map(r => r.key).sort()).toEqual(cancelsOf(after.swelloOperations).map(op => `swello:remote-cancel:${op.id}`).sort());
    // A later tick changes nothing.
    travel(2 * M);
    await cancelHeldBoostedPastDeadline({ userId: w.uid });
    after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect(sim.deleteCalls).toHaveLength(2);
  });

  it("B: the brand denies while the sweep's DELETE waits: REJECTED, one decision notice, no 'pick a new time', every share refunded once", async () => {
    const w = await useWorld({ brand: true });
    const { pid, deadline } = await dueHeldPost(w, { creatorRequireApproval: false });
    travel(deadline + 61_000 - Date.now());
    const sweepGate = gate();
    gated(sweepGate.wait);
    const sweep = cancelHeldBoostedPastDeadline({ userId: w.uid });
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(1));
    const denied = await read(await brandRejects(pid, "Off brief"));
    expect(denied.status, JSON.stringify(denied.body)).toBe(200);
    sweepGate.open();
    await sweep;
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED", rejectionReason: "Off brief" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(sim.deleteCalls).toHaveLength(2);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 1 });
    expect(new Set((await refundsByKey(w.uid, pid)).map(r => r.key)).size).toBe(2);
    expect((await notices(w.uid)).filter(n => n.type === "BRAND_REJECTED")).toHaveLength(1);
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect([...(await notices(w.uid)).map(n => n.body), ...(await logs(pid)).map(l => l.message)].filter(text => /Pick a new time/i.test(text))).toEqual([]);
    expect((await creditsClaimed(w.uid, pid)).reduce((t, n) => t + n, 0)).toBeLessThanOrEqual(1);
    travel(2 * M);
    await cancelHeldBoostedPastDeadline({ userId: w.uid });
    expect((await row(pid)).status).toBe("REJECTED");
    expect(await deadlineNotices(w.uid)).toEqual([]);
  });

  it("B': the brand's denial finishes after the sweep's DELETEs: REJECTED, no deadline notice, the credits claimed once", async () => {
    const w = await useWorld({ brand: true });
    const { pid, deadline } = await dueHeldPost(w, { creatorRequireApproval: false });
    travel(deadline + 61_000 - Date.now());
    const sweepGate = gate(), brandGate = gate();
    gated(sweepGate.wait); gated(brandGate.wait);
    let brand: Promise<{ status: number; body: Record<string, unknown> }> | null = null;
    fx.afterCancel = async () => { brandGate.open(); await brand; };
    const sweep = cancelHeldBoostedPastDeadline({ userId: w.uid });
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(1));
    brand = brandRejects(pid, "Off brief").then(read);
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(2));
    sweepGate.open();
    await sweep;
    expect((await brand)!.status).toBe(200);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 1 });
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect([...(await notices(w.uid)).map(n => n.body), ...(await logs(pid)).map(l => l.message)].filter(text => /Pick a new time/i.test(text))).toEqual([]);
    expect((await creditsClaimed(w.uid, pid)).reduce((t, n) => t + n, 0)).toBeLessThanOrEqual(1);
  });

  it("C: the brand's approval commits before the sweep's cancel (the app's clock 2s before the deadline, the worker's 61s after): SCHEDULED, no DELETE, no refund", async () => {
    const w = await useWorld({ brand: true });
    const { pid, deadline } = await dueHeldPost(w, { creatorRequireApproval: false });
    travel(deadline - 2_000 - Date.now());
    fx.beforeCancel = async () => {
      const ok = await read(await brandApproves(pid));
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    };
    await cancelHeldBoostedPastDeadline({ userId: w.uid, now: () => new Date(deadline + 61_000) });
    expect(fx.beforeCancel).toBeNull();
    expect(sim.deleteCalls).toEqual([]);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(cancelsOf(after.swelloOperations)).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 0 });
    expect(await deadlineNotices(w.uid)).toEqual([]);
  });

  it("C': an approval after the sweep's cancel began (same clock skew) is refused; the post stays held, off the schedule, refunded", async () => {
    const w = await useWorld({ brand: true });
    const { pid, deadline } = await dueHeldPost(w, { creatorRequireApproval: false });
    travel(deadline - 2_000 - Date.now());
    const sweepGate = gate();
    gated(sweepGate.wait);
    const sweep = cancelHeldBoostedPastDeadline({ userId: w.uid, now: () => new Date(deadline + 61_000) });
    await vi.waitFor(() => expect(sim.deleteCalls).toHaveLength(1));
    const late = await read(await brandApproves(pid));
    expect(late.status, JSON.stringify(late.body)).toBe(409);
    expect(late.body).toEqual({ error: "Post is already being taken off the schedule, so it can no longer be approved." });
    sweepGate.open();
    await sweep;
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 1, refunded: 1 });
    expect((await notices(w.uid)).filter(n => n.type === "BRAND_APPROVED")).toEqual([]);
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K16: a crash after the deadline cancel never leaves the post CANCELLED and silent", () => {
  async function dueHeldPost(w: World) {
    const pid = await heldAtSwello(w, boostedSlot(4 * H), { platforms: ["INSTAGRAM"] });
    expect(await money(w, pid)).toEqual({ charged: 0.5, refunded: 0 });
    const deadline = await deadlineOf(pid);
    travel(deadline + 61_000 - Date.now());
    return { pid, deadline };
  }
  async function expectHeldAndToldOnce(w: World, pid: string, deadline: number) {
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const told = await deadlineNotices(w.uid);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`It was not approved by ${easternLabel(new Date(deadline))}`);
    expect(told[0].body).toContain("Your 0.5 credits were returned.");
    expect((await logs(pid)).filter(l => /approval deadline passed/.test(l.message))).toHaveLength(1);
    expect(await refundsByKey(w.uid, pid)).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 0.5, refunded: 0.5 });
    const late = await read(await approve(pid));
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: "BOOSTED_APPROVAL_TOO_LATE" });
  }

  it("the write that keeps it held throws once (a worker crash): the next tick leaves it held, told once, refunded once, and approval says too late", async () => {
    const w = await useWorld();
    const { pid, deadline } = await dueHeldPost(w);
    const original = db.scheduledPost.updateMany.bind(db.scheduledPost);
    let crashed = 0;
    const spy = vi.spyOn(db.scheduledPost, "updateMany").mockImplementation(((args: Prisma.ScheduledPostUpdateManyArgs) => {
      if (!crashed && (args.where as { status?: unknown } | undefined)?.status === "CANCELLED" && (args.data as { status?: unknown }).status === "PENDING_APPROVAL") {
        crashed++;
        throw new Error("synthetic worker crash");
      }
      return original(args);
    }) as never);
    try {
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      travel(2 * M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
    } finally { spy.mockRestore(); }
    await expectHeldAndToldOnce(w, pid, deadline);
    expect(sim.deleteCalls).toHaveLength(1);
  });

  it("the notice write fails once after the cancel: a later tick tells the creator once, refund once", async () => {
    const w = await useWorld();
    const { pid, deadline } = await dueHeldPost(w);
    fx.failNotice = /not approved in time/;
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(fx.failNotice).toBeNull();
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 0.5, refunded: 0.5 });
    // Past the sweep's 10-minute retry backoff, then once more.
    travel(11 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    await expectHeldAndToldOnce(w, pid, deadline);
    expect(sim.deleteCalls).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K17: a held post taken off at the deadline can be dismissed, and DELETE counts only the live revision", () => {
  async function takenOff(w: World, pid: string) {
    travel(await deadlineOf(pid) + 2 * M - Date.now());
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(cancelsOf(after.swelloOperations).map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
  }

  it("A: the creator cancels a post the deadline took off: 200, CANCELLED in the database, no DELETE, no extra refund, gone from the brand's queue", async () => {
    const w = await useWorld({ brand: true });
    const pid = await heldAtSwello(w, boostedSlot(4 * H), { creatorRequireApproval: false });
    await takenOff(w, pid);
    const queued = async () => ((await (await brandQueue(request("/api/brand/approval", "GET"))).json()) as Array<{ id: string }>).some(post => post.id === pid);
    expect(await queued()).toBe(true);
    const deletes = sim.deleteCalls.length;
    const paid = await money(w, pid);
    const res = await read(await del(pid));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, cancelled: true });
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.deleteCalls).toHaveLength(deletes);
    expect(await money(w, pid)).toEqual(paid);
    expect(await queued()).toBe(false);
  });

  it("B: revision 1 taken off at the deadline, revision 2 live; Swello answers 423 for all: '0 of 3 accounts', never '3 of 6'", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, boostedSlot(4 * H));
    await takenOff(w, pid);
    // A held save needs 4h + 10 min (#1802).
    const next = boostedSlot(4 * H + 15 * M);
    const resched = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(resched.status, JSON.stringify(resched.body)).toBe(200);
    const live = schedules((await row(pid)).swelloOperations).filter(op => op.revision === 2);
    expect(live.map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    for (let i = 0; i < 3; i++) sim.once("DELETE", () => swelloError(423, "locked"));
    const res = await read(await del(pid));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({ cancelled: false, cancelledCount: 0, code: "SWELLO_CANCEL_LOCKED" });
    expect(String(res.body.error)).toMatch(/^0 of 3 accounts/);
    expect(String(res.body.error)).not.toMatch(/3 of 6/);
    expect(String(res.body.error)).not.toMatch(RAW_CODE);
    const after = await row(pid);
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
  });

  it("C: revision 1 refused and retired, revision 2 never authorized (FAILED): DELETE cancels it, never '200 cancelled' with the post still FAILED", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 90 * 24 * H), creatorRequireApproval: false });
    for (let i = 0; i < 3; i++) sim.once("POST", () => swelloError(400, "video_unreachable"), /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(4 * H).toISOString() });
    expect(await row(pid)).toMatchObject({ status: "FAILED", publishTransport: "SWELLO" });
    // The new time retires revision 1 (NOT_LIVE), and revision 2 is refused before any send.
    await db.creditAccount.update({ where: { userId: w.uid }, data: { status: "FROZEN" } });
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    const before = await row(pid);
    expect(before).toMatchObject({ status: "FAILED", publishTransport: "SWELLO" });
    expect(schedules(before.swelloOperations).map(op => op.revision)).toEqual([1, 1, 1]);
    expect(cancelsOf(before.swelloOperations).map(op => [op.state, op.refusalCode])).toEqual([["CANCEL_CONFIRMED", "NOT_LIVE"], ["CANCEL_CONFIRMED", "NOT_LIVE"], ["CANCEL_CONFIRMED", "NOT_LIVE"]]);
    const paid = await money(w, pid);
    const res = await read(await del(pid));
    const after = await row(pid);
    expect(res.status === 200 && res.body.cancelled === true && after.status === "FAILED", JSON.stringify(res.body)).toBe(false);
    expect(res.status).toBe(200);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.deleteCalls).toEqual([]);
    expect(await money(w, pid)).toEqual(paid);
  });
});
