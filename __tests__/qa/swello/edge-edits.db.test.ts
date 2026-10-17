/**
 * Boosted edge cases, group "edits" (K9, K11, K18 of the 2026-10-17 edge hunt),
 * on the QA database. Spec docs/specs/2026-10-16-boosted-swello-overhaul.md.
 *
 * Owner rules these tests hold the code to: a Boosted post needs 3 hours of
 * lead at the door, and the steps after the door keep the 5-minute pipeline
 * grace; Swello has no idempotency key (a duplicate POST is a second real
 * post); GET /v1/posts is cached ~5 minutes; jitter is +/-60 minutes.
 *
 * Real: route handlers, Prisma on PostgreSQL, the worker sweeps.
 * Simulated: Swello's HTTP (helpers/boosted-lifecycle.ts), its feed cache and
 * an injected clock (helpers/edge-edits.ts).
 *
 *   scripts/qa/infra/createdb-lane.sh edge_edits
 *   QA_LANE=edge_edits scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_edits scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-edits.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { assertQaDatabase, cleanupWorld, M, money, notices, params, request, row, schedules, seedPost, seedWorld, swelloError, SwelloSim, UNIT, type Platform, type World } from "./helpers/boosted-lifecycle";
import { CachedSwelloSim, etAt, setClock, slowFetch } from "./helpers/edge-edits";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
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

import { PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { retryParkedSwelloEdits, retryParkedSwelloSchedules } from "@/lib/swello/recover-intents";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { reconcileRemoteSwelloEdit } from "@/lib/swello/remote-edit";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const edits = <T extends { action: string }>(ops: T[]) => ops.filter(op => op.action === "PATCH");

async function useWorld() {
  world = await seedWorld(sim);
  fx.uid = world.uid;
  return world;
}

/** A SCHEDULED Boosted post on `platforms` only, never sent yet. */
async function seedOn(w: World, platforms: Platform[]) {
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * 60 * M), creatorRequireApproval: false });
  await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: { notIn: platforms.map(p => w.accounts[p].id) } } });
  return pid;
}

/** The owner's door: PATCH { scheduledAt } sends a never-sent post to Swello. */
async function scheduleWithSwello(pid: string, at: Date) {
  const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ rescheduled: true, swello: "RECEIPT_PENDING" });
  expect(schedules((await row(pid)).swelloOperations).every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
}

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.useRealTimers();
  // Clean up first: a red run must not leave rows (stamped by the injected
  // clock) for the lane's global sweeps to trip over in the next suite.
  try { await cleanupWorld(world); } finally { world = null; vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  // Never a duplicate: Swello holds at most one live post per account.
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
});
afterAll(async () => { await cleanupWorld(world); await db.$disconnect(); });

// ════════════════════════════════════════════════════════════════════════
describe("K9: a Change Time to the earliest allowed minute reaches every account", () => {
  it("3 accounts, clock 14:00:20 ET, new time 17:01:00 ET, each Swello call takes 30s: 3 PATCHes, all confirmed, the post moves, a caption edit follows", async () => {
    setClock(etAt(1, "13:00:00"));
    const w = await useWorld();
    const pid = await seedOn(w, ["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    await scheduleWithSwello(pid, etAt(1, "19:00:00"));

    setClock(etAt(1, "14:00:20"));
    const next = etAt(1, "17:01:00");
    vi.stubGlobal("fetch", slowFetch(sim, 30_000));
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    vi.stubGlobal("fetch", sim.fetch);

    expect(sim.patchCalls, "one PATCH per account").toHaveLength(3);
    expect(new Set(sim.patchCalls.map(call => call.path)).size).toBe(3);
    expect(sim.patchCalls.map(call => call.body!.scheduled_for)).toEqual([next.toISOString(), next.toISOString(), next.toISOString()]);
    const after = await row(pid);
    // Every account confirmed, or a refused one closed: never an INTENT left for good.
    for (const op of edits(after.swelloOperations)) expect(op.state === "RECEIPT_CONFIRMED" || (op.state === "REFUSED" && op.refusalCode === "NOT_SENT"), `${op.state} ${op.refusalCode}`).toBe(true);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(after.scheduledAt).toEqual(next);
    for (const account of Object.values(w.accounts)) expect(sim.liveFor(account.remote).map(post => post.requested_for)).toEqual([next.toISOString()]);

    const follow = await read(await patch(pid, { description: "y" }));
    expect(follow.body.code).not.toBe("MUTATION_PENDING");
    expect(follow.status, JSON.stringify(follow.body)).toBe(200);
  });

  it("the same edge answered 503: the 2-minute resend is past the door too, so it is sent, never dropped as too soon", async () => {
    setClock(etAt(1, "13:00:00"));
    const w = await useWorld();
    const pid = await seedOn(w, ["INSTAGRAM"]);
    await scheduleWithSwello(pid, etAt(1, "19:00:00"));
    setClock(etAt(1, "14:00:20"));
    const next = etAt(1, "17:01:00");
    sim.once("PATCH", () => swelloError(503, "temporarily_unavailable", { "retry-after": "30" }));
    expect((await patch(pid, { scheduledAt: next.toISOString() })).status).toBe(202);
    expect(edits((await row(pid)).swelloOperations)[0]).toMatchObject({ state: "REFUSED", refusalCode: "TEMPORARILY_UNAVAILABLE" });

    setClock(etAt(1, "14:02:20"));
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(2);
    const after = await row(pid);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED"]);
    expect(after.scheduledAt).toEqual(next);
    expect((await notices(w.uid)).filter(n => n.title === "Your Boosted post change was not made")).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K11: a parked 429/503 POST is never re-sent on a GET Swello may serve from its ~5-minute cache", () => {
  it("op B's 503 did write; the 14:02 tick reads the 14:00 cached feed: no second POST, B is adopted from a fresh feed, charged once, never refunded", async () => {
    sim = new CachedSwelloSim(5 * M);
    vi.stubGlobal("fetch", sim.fetch);
    setClock(etAt(1, "13:50:00"));
    const w = await useWorld();
    const ig = w.accounts.INSTAGRAM.remote, tt = w.accounts.TIKTOK.remote;

    // Post 1: its POST is answered 429 at 13:50, parked.
    const p1 = await seedOn(w, ["INSTAGRAM"]);
    sim.once("POST", () => swelloError(429, "rate_limited", { "retry-after": "1" }), /^\/v1\/schedule$/);
    expect((await patch(p1, { scheduledAt: etAt(1, "18:00:00").toISOString() })).status).toBe(202);
    expect(schedules((await row(p1)).swelloOperations)[0]).toMatchObject({ state: "UNKNOWN", refusalCode: "RETRY:RATE_LIMITED" });

    // 14:00: the retry tick reads the feed (Swello caches it) and resends op A.
    setClock(etAt(1, "14:00:00"));
    await retryParkedSwelloSchedules();
    expect(sim.feedCalls).toHaveLength(1);
    expect(sim.postsFor(ig)).toHaveLength(2);
    expect(sim.liveFor(ig)).toHaveLength(1);

    // 14:01: op B's POST is answered 503, but Swello did write the post.
    setClock(etAt(1, "14:01:00"));
    const p2 = await seedOn(w, ["TIKTOK"]);
    sim.once("POST", (call, s) => { s.commit(call.body!); return swelloError(503, "temporarily_unavailable", { "retry-after": "30" }); }, /^\/v1\/schedule$/);
    expect((await patch(p2, { scheduledAt: etAt(1, "18:30:00").toISOString() })).status).toBe(202);
    const parkedB = schedules((await row(p2)).swelloOperations)[0];
    expect(parkedB).toMatchObject({ state: "UNKNOWN", refusalCode: "RETRY:TEMPORARILY_UNAVAILABLE" });
    expect(sim.liveFor(tt)).toHaveLength(1);

    // Every 2-minute tick from 14:02 to 14:12; at 14:04 the feed read fails
    // (injected 500), and at 14:06 two ticks run at once.
    for (const hms of ["14:02:00", "14:04:00", "14:06:00", "14:08:00", "14:10:00", "14:12:00"]) {
      setClock(etAt(1, hms));
      if (hms === "14:04:00") sim.once("GET", () => swelloError(500, "internal_error"), /^\/v1\/posts$/);
      if (hms === "14:06:00") await Promise.all([retryParkedSwelloSchedules(), retryParkedSwelloSchedules()]);
      else await retryParkedSwelloSchedules();
      expect(sim.postsFor(tt), `POSTs for op B at ${hms}`).toHaveLength(1);
    }
    expect(sim.feedCalls.length).toBeGreaterThan(1);

    await runSwelloReceiptReconciliation();
    const opB = schedules((await row(p2)).swelloOperations)[0];
    expect(["RECEIPT_PENDING", "RECEIPT_CONFIRMED"]).toContain(opB.state);
    expect(opB).toMatchObject({ remotePostId: sim.liveFor(tt)[0].id, remoteContentId: sim.liveFor(tt)[0].content_id });
    expect(sim.posts.filter(post => post.account_id === tt)).toHaveLength(1);
    expect(await money(w, p2)).toEqual({ charged: UNIT, refunded: 0 });
    expect(await money(w, p1)).toEqual({ charged: UNIT, refunded: 0 });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K18: an edit readback Swello really holds is confirmed, whatever its Eastern date or an earlier time it equals", () => {
  /** A SCHEDULED Boosted post on Instagram only, requested 18:00 ET, which
   * Swello jittered to 18:40 ET; receipt confirmed. */
  async function igAt1800(w: World) {
    sim.jitter.instagram = 40;
    const pid = await seedOn(w, ["INSTAGRAM"]);
    await scheduleWithSwello(pid, etAt(1, "18:00:00"));
    expect(schedules((await row(pid)).swelloOperations)[0].remoteScheduledFor).toEqual(etAt(1, "18:40:00"));
    return pid;
  }

  it("Case A: 23:30 ET read back as 00:15 ET the next day: confirmed, the post moves, a caption edit follows", async () => {
    setClock(etAt(1, "14:00:00"));
    const w = await useWorld();
    const pid = await igAt1800(w);
    sim.jitter.instagram = 45;
    const next = etAt(1, "23:30:00");
    await patch(pid, { scheduledAt: next.toISOString() });
    expect(sim.liveFor(w.accounts.INSTAGRAM.remote)[0].scheduled_for).toBe(etAt(2, "00:15:00").toISOString());
    const op = edits((await row(pid)).swelloOperations)[0];
    const scope = { userId: w.uid, scheduledPostId: pid };
    await reconcileRemoteSwelloEdit(scope, op.id);
    await reconcileRemoteSwelloEdit(scope, op.id);
    const after = await row(pid);
    expect(edits(after.swelloOperations).map(o => o.state)).toEqual(["RECEIPT_CONFIRMED"]);
    expect(after.scheduledAt).toEqual(next);
    const follow = await read(await patch(pid, { description: "after midnight" }));
    expect(follow.body.code).not.toBe("MUTATION_PENDING");
    expect(follow.status, JSON.stringify(follow.body)).toBe(200);
  });

  it("Case B: 18:40 ET read back exactly 18:40 (jitter 0), the time Swello held before: confirmed once a GET is past Swello's cache, never pending for good", async () => {
    setClock(etAt(1, "14:00:00"));
    const w = await useWorld();
    const pid = await igAt1800(w);
    sim.jitter.instagram = 0;
    const next = etAt(1, "18:40:00");
    await patch(pid, { scheduledAt: next.toISOString() });
    expect(sim.liveFor(w.accounts.INSTAGRAM.remote)[0].scheduled_for).toBe(next.toISOString());
    const op = edits((await row(pid)).swelloOperations)[0];
    const scope = { userId: w.uid, scheduledPostId: pid };
    // Inside the cache window the old time proves nothing yet.
    await reconcileRemoteSwelloEdit(scope, op.id);
    // The sweeps keep reading it back; by the time Swello's cache has turned
    // over, Swello's 2xx plus a fresh readback is the proof.
    for (const hms of ["14:02:00", "14:04:00"]) {
      setClock(etAt(1, hms));
      await runSwelloReceiptReconciliation();
    }
    setClock(etAt(1, "14:08:00"));
    // Two readbacks at once: one confirms, the other finds it settled or stale.
    const both = await Promise.all([reconcileRemoteSwelloEdit(scope, op.id), reconcileRemoteSwelloEdit(scope, op.id)]);
    expect(both.map(result => result.status)).toContain("RECEIPT_CONFIRMED");
    for (const result of both) expect(["RECEIPT_CONFIRMED", "STALE"]).toContain(result.status);
    await runSwelloReceiptReconciliation();
    const after = await row(pid);
    expect(edits(after.swelloOperations).map(o => [o.state, o.remoteScheduledFor?.toISOString()])).toEqual([["RECEIPT_CONFIRMED", next.toISOString()]]);
    expect(after.scheduledAt).toEqual(next);
    const follow = await read(await patch(pid, { description: "same minute" }));
    expect(follow.body.code).not.toBe("MUTATION_PENDING");
    expect(follow.status, JSON.stringify(follow.body)).toBe(200);
  });

  it("Case C: a caption changed back to an earlier one: confirmed once a GET is past Swello's cache, never pending for good", async () => {
    setClock(etAt(1, "14:00:00"));
    const w = await useWorld();
    const pid = await igAt1800(w);
    const original = (await row(pid)).description;
    expect((await read(await patch(pid, { description: "B" }))).status).toBe(200);
    await patch(pid, { description: original });
    expect(sim.liveFor(w.accounts.INSTAGRAM.remote)[0].caption).toBe(original);
    for (const hms of ["14:02:00", "14:04:00", "14:08:00"]) {
      setClock(etAt(1, hms));
      await runSwelloReceiptReconciliation();
    }
    const after = await row(pid);
    expect(edits(after.swelloOperations).map(o => o.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(after.description).toBe(original);
    // The time never moved: a caption edit sends no time.
    expect(sim.patchCalls.every(call => call.body!.scheduled_for === undefined)).toBe(true);
  });
});
