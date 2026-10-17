/**
 * Cancel edge cases of the Boosted Swello overhaul (spec
 * docs/specs/2026-10-16-boosted-swello-overhaul.md), items K2, K3, K7, K12 and
 * K13 of the edge hunt. Real routes, real sweeps, real PostgreSQL; only
 * Swello's HTTP is simulated (helpers/boosted-lifecycle.ts).
 *
 * Owner rules this file holds the product to: a held post is at Swello from
 * save; approval is Ripple-side only; not approved 3h before its earliest
 * jittered time -> Ripple cancels at Swello and refunds; Swello locks 2h before
 * that time (423); a duplicate POST is a second real post, a DELETE is not;
 * creator text never says "Swello".
 *
 *   scripts/qa/infra/createdb-lane.sh edge_cancel
 *   QA_LANE=edge_cancel scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_cancel scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-cancel.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, PLATFORMS, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, targetStatuses, UNIT, type SimCall, type World,
} from "./helpers/boosted-lifecycle";
import { accept } from "./helpers/boosted-money";
import { cleanupEdge, contentPath, ledgerKeys, networkTimeout, seedPostOn } from "./helpers/edge-cancel";

const fx = vi.hoisted(() => ({ uid: "", brand: "", admin: "", queue: vi.fn(), sheet: vi.fn(), alert: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/brand-auth", async (original) => ({ ...(await original<typeof import("@/lib/brand-auth")>()), requireBrandSession: async () => ({ userId: fx.brand, brandId: fx.brand, teamRole: "OWNER", error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin-auth", async (original) => ({ ...(await original<typeof import("@/lib/admin-auth")>()), requireAdmin: async () => ({ userId: fx.admin, error: null }) }));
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

import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as brandReject } from "@/app/api/posts/[id]/reject/route";
import { DELETE as adminDetach } from "@/app/api/admin/campaigns/[id]/connected-accounts/route";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { recoverSwelloIntents, retryParkedSwelloSchedules } from "@/lib/swello/recover-intents";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { APPROVAL_DEADLINE_LEAD_MS, cancelHeldBoostedPastDeadline, SWELLO_MAX_JITTER_MS } from "@/lib/swello/approval-deadline";
import { removeCreatorFromOrg } from "@/lib/remove-creator";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
/** Move the clock (Date only; Prisma's own timers stay real). */
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const reject = async (pid: string, reason = "Wrong product shown") => read(await brandReject(request(`/api/posts/${pid}/reject`, "POST", { reason }), params({ id: pid })));
const cancelByCreator = async (pid: string) => read(await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })));
const deletesOf = (contentId: number) => sim.deleteCalls.filter(call => call.path === `/v1/schedule/${contentId}`);
const NOT_IN_TIME = "Your Boosted post was not approved in time";
const refundsOf = async (w: World, pid: string) => (await ledgerKeys(w.uid, pid)).filter(entry => entry.type === "REFUND");
const total = (rows: Array<{ credits: number }>) => Math.round(rows.reduce((sum, r) => sum + r.credits, 0) * 100) / 100;

/** The real door: PATCH { scheduledAt } on a never-sent post sends it to Swello. */
async function scheduleWithSwello(pid: string, at: Date) {
  const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ rescheduled: true, swello: "RECEIPT_PENDING" });
  return res.body;
}

/** A held Boosted post on `platforms`, at Swello and receipt-confirmed. `brandGate` holds it by the brand, not the creator. */
async function heldAtSwello(w: World, platforms: Parameters<typeof seedPostOn>[1], brandGate = false) {
  const { pid } = await seedPostOn(w, platforms, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: !brandGate });
  const body = await scheduleWithSwello(pid, boostedSlot(5 * H));
  expect(body.held).toBe(true);
  const after = await row(pid);
  expect(schedules(after.swelloOperations).every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
  expect(await money(w, pid)).toEqual({ charged: platforms.length * UNIT, refunded: 0 });
  return pid;
}

/** Creator-facing text (notices and the post's Activity Log) never names the posting partner. */
async function expectNoSwelloCopy(w: World, pid: string) {
  for (const n of await notices(w.uid)) expect(`${n.title} ${n.body}`).not.toMatch(/swello/i);
  for (const l of await logs(pid)) expect(l.message).not.toMatch(/swello/i);
}

/** Past the approval deadline (earliest jittered time - 3h) and the sweep's 60s grace. */
function pastDeadline() {
  const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
  travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 61_000);
}

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.alert.mockReset();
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
  await cleanupEdge(world);
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupEdge(world); await cleanupWorld(world); await db.$disconnect(); });

async function useWorld(options: { brand?: boolean } = {}) {
  world = await seedWorld(sim, options);
  fx.uid = world.uid; fx.brand = world.brand ?? ""; fx.admin = world.admin;
  return world;
}

// ════════════════════════════════════════════════════════════════════════
describe("K2: a deadline DELETE with no clear answer is sent again in the hour before Swello's lock", () => {
  it.each([
    ["a network timeout", networkTimeout],
    // The first DELETE landed and only its answer was lost: the re-send hears "unchanged ... cancelled".
    ["a timeout after Swello did cancel it", (call: SimCall, s: SwelloSim) => { for (const post of s.posts) if (`/v1/schedule/${post.content_id}` === call.path) post.status = "cancelled"; return networkTimeout(); }],
    ["503 Retry-After 30", () => swelloError(503, "temporarily_unavailable", { "retry-after": "30" })],
    ["429", () => swelloError(429, "rate_limited")],
  ] as const)("%s on account A: re-sent on a later tick and confirmed; each share refunded once; one notice with the whole credit", async (_label, answer) => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM", "TIKTOK"]);
    const [a, b] = sim.posts;
    pastDeadline();
    sim.once("DELETE", answer, contentPath(a.content_id));
    for (let tick = 0; tick < 3; tick++) {
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      travel(2 * M);
    }
    expect(deletesOf(a.content_id).length).toBeGreaterThanOrEqual(2);
    expect(deletesOf(b.content_id)).toHaveLength(1);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(after.status).toBe("PENDING_APPROVAL");
    const refunds = await refundsOf(w, pid);
    expect(refunds).toHaveLength(2);
    expect(refunds.every(entry => entry.key.startsWith("swello:remote-cancel:"))).toBe(true);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(2);
    expect(total(refunds)).toBe(2 * UNIT);
    const told = (await notices(w.uid)).filter(n => n.title === NOT_IN_TIME);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`Your ${2 * UNIT} credits were returned`);
  });

  it("404 not_found on account A (the content is gone at Swello, no feed row): settled, not CANCEL_UNKNOWN; refunded once; one notice", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM", "TIKTOK"]);
    const [a] = sim.posts;
    sim.posts = sim.posts.filter(post => post.content_id !== a.content_id);
    pastDeadline();
    for (let tick = 0; tick < 3; tick++) {
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      travel(2 * M);
    }
    const after = await row(pid);
    const cancels = after.swelloOperations.filter(op => op.action === "CANCEL");
    expect(cancels.map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const refunds = await refundsOf(w, pid);
    expect(refunds).toHaveLength(2);
    expect(total(refunds)).toBe(2 * UNIT);
    const told = (await notices(w.uid)).filter(n => n.title === NOT_IN_TIME);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`Your ${2 * UNIT} credits were returned`);
    // A settled 404 is not re-sent on every tick.
    expect(deletesOf(a.content_id)).toHaveLength(1);
  });

  it("race: two sweeps at once after the timeout re-send the DELETE exactly once (row lock + lease)", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM", "TIKTOK"]);
    const [a] = sim.posts;
    pastDeadline();
    sim.once("DELETE", networkTimeout, contentPath(a.content_id));
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(deletesOf(a.content_id)).toHaveLength(1);
    travel(2 * M);
    const both = await Promise.all([cancelHeldBoostedPastDeadline({ userId: w.uid }), cancelHeldBoostedPastDeadline({ userId: w.uid })]);
    expect(both.flat().filter(result => result.status === "ERROR")).toEqual([]);
    expect(deletesOf(a.content_id)).toHaveLength(2);
    expect(targetStatuses(await row(pid))).toEqual(["CANCELLED"]);
    const refunds = await refundsOf(w, pid);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(2);
    expect(total(refunds)).toBe(2 * UNIT);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toHaveLength(1);
  });

  it("death mid-DELETE (claimed, then the process died): after its lease the next tick sends it and settles it once", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM", "TIKTOK"]);
    const [a] = sim.posts;
    pastDeadline();
    sim.once("DELETE", networkTimeout, contentPath(a.content_id));
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    // Injected: the row a crashed worker leaves behind, its lease run out.
    await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, action: "CANCEL", remoteContentId: a.content_id }, data: { state: "CANCEL_ATTEMPTING", attemptToken: "crashed-worker", leaseExpiresAt: new Date(Date.now() - 1_000) } });
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(deletesOf(a.content_id)).toHaveLength(2);
    const after = await row(pid);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(total(await refundsOf(w, pid))).toBe(2 * UNIT);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K3: brand Deny while a cancel is unconfirmed, or while a sibling POST is in flight", () => {
  it("Case A: account 3's DELETE times out at Deny; a later tick sends it again and refunds it once; the reply warns", async () => {
    const w = await useWorld({ brand: true });
    const pid = await heldAtSwello(w, PLATFORMS, true);
    const third = sim.posts[2];
    sim.once("DELETE", networkTimeout, contentPath(third.content_id));
    const res = await reject(pid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, swello: "CANCEL_PENDING" });
    expect(String(res.body.scheduleWarning)).toMatch(/not confirmed the cancellation/);
    expect(String(res.body.scheduleWarning)).not.toMatch(/swello/i);
    for (let tick = 0; tick < 2; tick++) {
      travel(2 * M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
    }
    await syncSwelloPostStatuses();
    expect(deletesOf(third.content_id).length).toBeGreaterThanOrEqual(2);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("REJECTED");
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(after.targets.every(t => ["REJECTED", "CANCELLED"].includes(t.status))).toBe(true);
    const refunds = await refundsOf(w, pid);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(refunds.length);
    expect(total(refunds)).toBe(3 * UNIT);
    expect((await notices(w.uid)).filter(n => n.type === "BRAND_REJECTED")).toHaveLength(1);
    await expectNoSwelloCopy(w, pid);
  });

  it("Case A, posted: Swello posted account 3 before the resend: no refund for it, the target is PUBLISHED, and admins are alerted", async () => {
    const w = await useWorld({ brand: true });
    const pid = await heldAtSwello(w, PLATFORMS, true);
    const third = sim.posts[2];
    sim.once("DELETE", networkTimeout, contentPath(third.content_id));
    expect((await reject(pid)).status).toBe(200);
    // Swello posted it while the cancellation was in doubt.
    Object.assign(third, { status: "posted", posted_at: new Date(Date.now() - M).toISOString(), url: "https://www.youtube.com/shorts/abcdefghijk" });
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    travel(2 * M);
    await syncSwelloPostStatuses();
    const after = await row(pid);
    expect(after.status).toBe("REJECTED");
    const target = after.targets.find(t => t.connectedAccountId === w.accounts.YOUTUBE.id)!;
    expect(target).toMatchObject({ status: "PUBLISHED", providerPostId: third.id });
    expect(target.publishedAt).not.toBeNull();
    const cancelOf3 = after.swelloOperations.find(op => op.action === "CANCEL" && op.remoteContentId === third.content_id)!;
    expect(cancelOf3.state).toBe("CANCEL_UNCHANGED");
    expect(total(await refundsOf(w, pid))).toBe(2 * UNIT);
    expect(fx.alert).toHaveBeenCalledWith(expect.objectContaining({ code: "BOOSTED_DENIED_POST_WENT_OUT", entityId: pid }));
    await expectNoSwelloCopy(w, pid);
  });

  it("Case B: account 3's POST is on the wire when Deny commits; its receipt lands after; a later tick DELETEs it and refunds its share", async () => {
    const w = await useWorld({ brand: true });
    const { pid } = await seedPostOn(w, PLATFORMS, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    let posts = 0;
    let denied: Awaited<ReturnType<typeof reject>> | null = null;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      // The third POST is claimed (ATTEMPTING) and on the wire: the brand denies now.
      if ((init?.method ?? "GET").toUpperCase() === "POST" && url.pathname === "/v1/schedule" && ++posts === 3) denied = await reject(pid, "Not this cut");
      return sim.fetch(input, init);
    });
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    expect(denied!.status, JSON.stringify(denied!.body)).toBe(200);
    expect(denied!.body).toMatchObject({ swello: "CANCEL_PENDING" });
    const late = sim.posts[2];
    let after = await row(pid);
    expect(after.status).toBe("REJECTED");
    expect(schedules(after.swelloOperations).find(op => op.remoteContentId === late.content_id)?.state).toMatch(/^RECEIPT_(PENDING|CONFIRMED)$/);
    expect(deletesOf(late.content_id)).toHaveLength(0);
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(deletesOf(late.content_id)).toHaveLength(1);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    after = await row(pid);
    expect(after.status).toBe("REJECTED");
    const refunds = await refundsOf(w, pid);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(refunds.length);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    // A second tick has nothing left to do.
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toHaveLength(3);
    await expectNoSwelloCopy(w, pid);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K7: removing the creator, or an admin detaching the partner account, never strands a post at Swello", () => {
  async function removeCreator(w: World) {
    await db.brandMembership.create({ data: { brandId: w.brand!, creatorId: w.uid } });
    expect((await removeCreatorFromOrg(w.brand!, w.uid)).removed).toBe(true);
  }
  async function detachByAdmin(w: World) {
    await db.adminAccountConnection.create({ data: { connectedAccountId: w.accounts.TIKTOK.id, campaignId: w.cid, creatorUserId: w.uid, connectedByAdminId: w.admin } });
    const res = await adminDetach(request(`/api/admin/campaigns/${w.cid}/connected-accounts`, "DELETE", { accountId: w.accounts.TIKTOK.id }), params({ id: w.cid }));
    expect(res.status).toBe(200);
  }

  it.each([
    ["creator removal", "deadline sweep"],
    ["admin detach", "deadline sweep"],
    ["admin detach", "brand Deny"],
    ["creator removal", "creator DELETE"],
    ["admin detach", "creator DELETE"],
  ] as const)("%s, then %s: Swello gets one DELETE, the target is CANCELLED, 0.5 credits come back once", async (action, then) => {
    const w = await useWorld({ brand: true });
    const pid = await heldAtSwello(w, ["TIKTOK"], true);
    await (action === "creator removal" ? removeCreator(w) : detachByAdmin(w));
    expect((await db.connectedAccount.findUniqueOrThrow({ where: { id: w.accounts.TIKTOK.id } })).campaignId).toBeNull();
    if (then === "deadline sweep") {
      pastDeadline();
      const ticks = [];
      for (let tick = 0; tick < 3; tick++) { ticks.push(...await cancelHeldBoostedPastDeadline({ userId: w.uid })); travel(2 * M); }
      expect(ticks.filter(result => result.status === "ERROR")).toEqual([]);
      expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toHaveLength(1);
    } else if (then === "brand Deny") {
      const res = await reject(pid);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ swello: "CANCELLED" });
    } else {
      const res = await cancelByCreator(pid);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ cancelled: true });
    }
    expect(sim.deleteCalls).toHaveLength(1);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(targetStatuses(after)).toEqual([then === "brand Deny" ? "REJECTED" : "CANCELLED"]);
    expect(after.status).toBe(then === "deadline sweep" ? "PENDING_APPROVAL" : then === "brand Deny" ? "REJECTED" : "CANCELLED");
    const refunds = await refundsOf(w, pid);
    expect(refunds).toHaveLength(1);
    expect(total(refunds)).toBe(UNIT);
  });

  it("status sync still tracks a live post after its account is detached: Swello posts it, the target is PUBLISHED", async () => {
    const w = await useWorld();
    const { pid } = await seedPostOn(w, ["TIKTOK"], { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    await detachByAdmin(w);
    Object.assign(sim.posts[0], { status: "posted", posted_at: new Date(Date.now() - M).toISOString(), url: "https://www.tiktok.com/@fixture_tiktok/video/7300000000000000001" });
    travel(2 * M);
    await syncSwelloPostStatuses();
    const after = await row(pid);
    expect(targetStatuses(after)).toEqual(["PUBLISHED"]);
    expect(after.status).toBe("PUBLISHED");
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K12: Cancel or Deny while a sibling's POST is parked on 429/503", () => {
  it.each(["creator DELETE", "brand Deny"] as const)("%s: the parked sibling is retired and refunded once at once, the live one DELETEd; never FAILED, never resent, never 'Pick a new time'", async door => {
    const deny = door === "brand Deny";
    const w = await useWorld({ brand: deny });
    const { pid } = await seedPostOn(w, ["INSTAGRAM", "TIKTOK"], { status: deny ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", accept, /^\/v1\/schedule$/);
    sim.once("POST", () => swelloError(503, "temporarily_unavailable", { "retry-after": "600" }), /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    const before = schedules((await row(pid)).swelloOperations);
    const parked = before.find(op => op.state === "UNKNOWN")!;
    const live = before.find(op => op.state === "RECEIPT_CONFIRMED")!;
    expect(parked.refusalCode).toBe("RETRY:TEMPORARILY_UNAVAILABLE");
    expect(live).toBeDefined();
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });

    const res = deny ? await reject(pid) : await cancelByCreator(pid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Three recovery ticks over 10 minutes; the feed never shows the parked post.
    for (let tick = 0; tick < 3; tick++) {
      travel(3 * M + 30_000);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      await recoverSwelloIntents({ userId: w.uid });
      await retryParkedSwelloSchedules();
    }
    const after = await row(pid);
    const parkedAfter = after.swelloOperations.find(op => op.id === parked.id)!;
    expect(parkedAfter.state).toBe("REFUSED");
    const cancels = after.swelloOperations.filter(op => op.action === "CANCEL");
    expect(cancels.find(op => op.accountMappingId === parked.accountMappingId)).toMatchObject({ state: "CANCEL_CONFIRMED", refusalCode: "NOT_LIVE" });
    expect(cancels.find(op => op.accountMappingId === live.accountMappingId)).toMatchObject({ state: "CANCEL_CONFIRMED" });
    expect(deletesOf(live.remoteContentId!)).toHaveLength(1);
    const refunds = await refundsOf(w, pid);
    expect(refunds.map(entry => entry.key).sort()).toEqual([`swello:remote-cancel:${cancels.find(op => op.accountMappingId === live.accountMappingId)!.id}`, `swello:share:${parked.id}`].sort());
    expect(total(refunds)).toBe(2 * UNIT);
    expect(after.status).toBe(deny ? "REJECTED" : "CANCELLED");
    expect(sim.postsFor(parked.remoteAccountId)).toHaveLength(1);
    for (const n of await notices(w.uid)) expect(`${n.title} ${n.body}`).not.toMatch(/choose a new time|pick a new time/i);
    await expectNoSwelloCopy(w, pid);
  });

  it("the parked 503 did write at Swello: the cancel's feed check adopts it and DELETEs it; no share is refunded twice", async () => {
    const w = await useWorld();
    const { pid } = await seedPostOn(w, ["INSTAGRAM", "TIKTOK"], { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", accept, /^\/v1\/schedule$/);
    sim.once("POST", (call, s) => { s.commit(call.body!); return swelloError(503, "temporarily_unavailable", { "retry-after": "600" }); }, /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    expect(sim.posts).toHaveLength(2);
    const res = await cancelByCreator(pid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(sim.deleteCalls).toHaveLength(2);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => [op.state, op.refusalCode])).toEqual([["CANCEL_CONFIRMED", null], ["CANCEL_CONFIRMED", null]]);
    const refunds = await refundsOf(w, pid);
    expect(refunds.every(entry => entry.key.startsWith("swello:remote-cancel:"))).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 2 * UNIT });
    expect(sim.scheduleCalls).toHaveLength(2);
  });

  it("every sibling parked (one account, 429): the creator's cancel is not refused; the post is CANCELLED and refunded", async () => {
    const w = await useWorld();
    const { pid } = await seedPostOn(w, ["TIKTOK"], { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", () => swelloError(429, "rate_limited", { "retry-after": "600" }), /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    expect(schedules((await row(pid)).swelloOperations).map(op => op.refusalCode)).toEqual(["RETRY:RATE_LIMITED"]);
    const res = await cancelByCreator(pid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["REFUSED"]);
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect(sim.scheduleCalls).toHaveLength(1);
  });

  it("race: the creator cancels while the parked resend runs (Promise.all): nothing stays live at Swello, every share comes back once", async () => {
    const w = await useWorld();
    const { pid } = await seedPostOn(w, ["INSTAGRAM", "TIKTOK"], { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", accept, /^\/v1\/schedule$/);
    sim.once("POST", () => swelloError(503, "temporarily_unavailable", { "retry-after": "60" }), /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    travel(2 * M);
    await Promise.all([cancelByCreator(pid), retryParkedSwelloSchedules()]);
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const refunds = await refundsOf(w, pid);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(refunds.length);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 2 * UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("K13: a pristine cancel retires its unsent intents, so the post can be rescheduled and nothing settles them again", () => {
  /** Authorized and charged, never sent (sending switched off), then past its deadline. */
  async function pristineCancelledAtDeadline() {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: at });
    await authorizeSwelloSchedule({ userId: w.uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
    expect(schedules((await row(pid)).swelloOperations).every(op => op.state === "INTENT")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    travel(at.getTime() - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const refunds = await refundsOf(w, pid);
    expect(refunds).toEqual([{ type: "REFUND", key: `swello:pristine-cancel:${pid}`, credits: 3 * UNIT }]);
    expect(sim.writes).toEqual([]);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toHaveLength(1);
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    return { w, pid, at };
  }

  it("then a new time: 200, revision 2 authorized and charged once, 3 POSTs with revision 2's time", async () => {
    const { w, pid } = await pristineCancelledAtDeadline();
    const next = boostedSlot(8 * H);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await row(pid);
    const revision2 = schedules(after.swelloOperations).filter(op => op.revision === 2);
    expect(revision2).toHaveLength(3);
    expect(revision2.every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => call.body!.scheduled_for === next.toISOString())).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: next });
  });

  it("variant: the old slot runs under 2h55m with no reschedule: no 'credits changed' WARN, no extra refund, the intents are retired; a later PATCH is never a 500", async () => {
    const { w, pid, at } = await pristineCancelledAtDeadline();
    travel(at.getTime() - Date.now() - (2 * H + 30 * M));
    await recoverSwelloIntents({ userId: w.uid });
    expect((await logs(pid)).filter(l => l.level === "WARN" && /credits changed/i.test(l.message))).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const old = schedules((await row(pid)).swelloOperations);
    expect(old.every(op => op.state === "REFUSED")).toBe(true);
    expect(sim.writes).toEqual([]);
    const res = await read(await patch(pid, { scheduledAt: boostedSlot(8 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).not.toBe(500);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
  });

  it("rows left by the old code (intents settled LEAD_TIME after a pristine refund): a new time is refused in words, never a 500", async () => {
    const { w, pid } = await pristineCancelledAtDeadline();
    // Injected: the shape production rows have from before this fix.
    await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid, action: "CANCEL" } });
    await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, action: "SCHEDULE" }, data: { refusalCode: "LEAD_TIME" } });
    const res = await read(await patch(pid, { scheduledAt: boostedSlot(8 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe("FUNDING_CHANGED");
    expect(String(res.body.error)).not.toMatch(/[A-Z]{2,}_[A-Z]/);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(sim.writes).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
// Integration of the edge groups: the verifier's reproduced cancel blockers.
describe("integration: a DELETE never waits past Swello's lock, a refused one is not re-sent, and a denial stays a denial", () => {
  it("429 with a Retry-After past the lock (7200s) at the deadline: the DELETE is re-sent before Swello locks the post, and refunded once", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    const lockAt = Date.parse(a.scheduled_for) - 2 * H;
    pastDeadline();
    sim.once("DELETE", () => swelloError(429, "rate_limited", { "retry-after": "7200" }), contentPath(a.content_id));
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(deletesOf(a.content_id)).toHaveLength(1);
    const lease = (await row(pid)).swelloOperations.find(op => op.action === "CANCEL")!.leaseExpiresAt!;
    expect(lease.getTime()).toBeLessThan(lockAt);
    let resentAt = NaN;
    for (let tick = 0; tick < 40 && deletesOf(a.content_id).length < 2; tick++) {
      travel(2 * M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      if (deletesOf(a.content_id).length === 2) resentAt = Date.now();
    }
    expect(deletesOf(a.content_id)).toHaveLength(2);
    expect(resentAt).toBeLessThan(lockAt);
    expect(a.status).toBe("cancelled");
    const after = await row(pid);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED"]);
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(total(await refundsOf(w, pid))).toBe(UNIT);
  });

  it("a DELETE Swello refuses outright (400 invalid_request) is sent once, never on every tick; admins are alerted once; nothing is refunded", async () => {
    const w = await useWorld();
    const pid = await heldAtSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    pastDeadline();
    // One refusal only: a re-send would get the sim's default (a real cancel) and show up below.
    sim.once("DELETE", () => swelloError(400, "invalid_request"), contentPath(a.content_id));
    for (let tick = 0; tick < 6; tick++) {
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      travel(2 * M);
    }
    expect(deletesOf(a.content_id)).toHaveLength(1);
    const cancel = (await row(pid)).swelloOperations.find(op => op.action === "CANCEL")!;
    expect(cancel).toMatchObject({ state: "CANCEL_UNKNOWN", refusalCode: "REFUSED:INVALID_REQUEST" });
    const refusedAlerts = fx.alert.mock.calls.filter(([input]) => input?.code === "BOOSTED_CANCEL_REFUSED");
    expect(refusedAlerts).toHaveLength(1);
    expect(refusedAlerts[0][0]).toMatchObject({ severity: "ERROR", entityType: "ScheduledPost", entityId: pid });
    expect(await refundsOf(w, pid)).toEqual([]);
  });

  it("one account, its DELETE times out at the brand's Deny: a later tick confirms it and refunds it once, and the post stays REJECTED", async () => {
    const w = await useWorld({ brand: true });
    const pid = await heldAtSwello(w, ["YOUTUBE"], true);
    const [a] = sim.posts;
    sim.once("DELETE", networkTimeout, contentPath(a.content_id));
    expect((await reject(pid)).status).toBe(200);
    expect((await row(pid)).status).toBe("REJECTED");
    for (let tick = 0; tick < 2; tick++) {
      travel(2 * M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
    }
    expect(deletesOf(a.content_id)).toHaveLength(2);
    expect(a.status).toBe("cancelled");
    const after = await row(pid);
    expect(after.status).toBe("REJECTED");
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED"]);
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(total(await refundsOf(w, pid))).toBe(UNIT);
    await expectNoSwelloCopy(w, pid);
  });
});
