/**
 * K20: creator-facing copy on the Boosted rail, end to end on the QA database.
 *
 * Owner rule: creator text never says "Swello" ("the posting partner"), and
 * never carries a raw code. Four defects, one file:
 *   (a) the reschedule-after-refusal Activity log named Swello and printed the
 *       raw reason code (CREDIT_REFUSED);
 *   (b) every server lead-time refusal named the earliest time as a UTC ISO
 *       instant ("Pick 2026-10-18T04:10:00.000Z or later");
 *   (c) the approval-deadline notice must still say what came back when one
 *       account was refused at save;
 *   (d) a held post the deadline sweep already took off the schedule showed
 *       "Our partner already has it" and a dead Delete inside 3 hours.
 *
 * Real: route handlers, Prisma on PostgreSQL, the sweeps. Simulated: Swello's
 * HTTP only (helpers/boosted-lifecycle.ts).
 *   scripts/qa/infra/createdb-lane.sh edge_copy
 *   QA_LANE=edge_copy scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_copy scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-copy.db.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, M, money, notices, params, RAW_CODE, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, targetStatuses, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { accept, ledger } from "./helpers/boosted-money";
import { creatorCopy, drainCredits, ISO_INSTANT, nextEastern, SHOUTED_CODE } from "./helpers/edge-copy";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
// The real module otherwise: batch-plan's replay lease uses its sharedRedis (the QA Redis).
vi.mock("@/lib/rate-limit", async (original) => ({ ...(await original<typeof import("@/lib/rate-limit")>()), checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { GET as listPosts, POST as createPost } from "@/app/api/posts/route";
import { POST as batchPlan } from "@/app/api/posts/batch-plan/route";
import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { APPROVAL_DEADLINE_LEAD_MS, APPROVAL_DEADLINE_SWEEP_GRACE_MS, cancelHeldBoostedPastDeadline } from "@/lib/swello/approval-deadline";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";
import { BOOSTED_FREEZE_LOCK_COPY, boostedFreezeLockReason } from "@/lib/scheduling/lead-time";

assertQaDatabase();

const SCHEDULE = /^\/v1\/schedule$/;
let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => {
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
};
const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const approve = (pid: string) => selfApprove(request(`/api/posts/${pid}/self-approve`, "POST"), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
/** Move the clock (Date only; Prisma's own timers stay real). */
const clockAt = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(ms); };
const travel = (ms: number) => clockAt(Date.now() + ms);

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.useRealTimers();
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  if (world) {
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

/** Nothing the creator can read about the post names Swello or a raw code. */
async function expectCleanCopy(w: World, pid: string) {
  const texts = await creatorCopy(w.uid, pid);
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text, text).not.toMatch(/swello/i);
    expect(text, text).not.toMatch(SHOUTED_CODE);
    expect(text, text).not.toMatch(RAW_CODE);
  }
}

/** A never-sent Boosted post whose first send is refused 400 video_unreachable. */
async function refusedGroup(w: World) {
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
  sim.once("POST", () => swelloError(400, "video_unreachable"), SCHEDULE);
  const first = await read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));
  expect(first.status).toBe(409);
  expect(schedules((await row(pid)).swelloOperations).map(op => op.refusalCode).sort()).toEqual(["SIBLING_REFUSED", "SIBLING_REFUSED", "VIDEO_UNREACHABLE"]);
  return pid;
}

// ════════════════════════════════════════════════════════════════════════
describe("(a) refused, then a new time: the Activity log never names Swello or a code", () => {
  it("400 video_unreachable, then PATCH a new time (Swello 200): the reschedule log speaks of the posting partner", async () => {
    const w = await useWorld();
    const pid = await refusedGroup(w);
    const res = await read(await patch(pid, { scheduledAt: boostedSlot(8 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(sim.scheduleCalls).toHaveLength(4);
    expect((await creatorCopy(w.uid, pid)).some(t => /rescheduled after the posting partner did not take it/.test(t))).toBe(true);
    await expectCleanCopy(w, pid);
  });

  it("the same new time twice at once (Promise.all): one revision goes out, one reschedule line, the copy stays clean", async () => {
    const w = await useWorld();
    const pid = await refusedGroup(w);
    const at = boostedSlot(8 * H);
    const answers = await Promise.all([patch(pid, { scheduledAt: at.toISOString() }).then(read), patch(pid, { scheduledAt: at.toISOString() }).then(read)]);
    // The same intent twice joins ONE revision: any 200 names the same group.
    const groups = answers.filter(a => a.status === 200).map(a => (a.body.swelloEdit as { groupId?: string } | undefined)?.groupId);
    expect(groups.length, JSON.stringify(answers)).toBeGreaterThanOrEqual(1);
    expect(new Set(groups).size).toBe(1);
    for (const a of answers.filter(a => a.status !== 200)) {
      expect(String(a.body.error)).not.toMatch(/swello/i);
      expect(String(a.body.error)).not.toMatch(SHOUTED_CODE);
    }
    // One new revision of three POSTs, never a duplicate at Swello.
    expect(sim.scheduleCalls).toHaveLength(4);
    expect((await creatorCopy(w.uid, pid)).filter(t => /rescheduled after the posting partner did not take it/.test(t))).toHaveLength(1);
    await expectCleanCopy(w, pid);
  });

  it("variant CREDIT_REFUSED: the new time is saved, nothing sent, and the log says why in words", async () => {
    const w = await useWorld();
    const pid = await refusedGroup(w);
    await drainCredits(w.uid);
    const res = await read(await patch(pid, { scheduledAt: boostedSlot(8 * H).toISOString() }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(String(res.body.error)).toBe(swelloRefusalCopy("CREDIT_REFUSED"));
    expect(sim.scheduleCalls).toHaveLength(1);
    expect((await row(pid)).status).toBe("FAILED");
    const texts = await creatorCopy(w.uid, pid);
    expect(texts.some(t => t.includes(swelloRefusalCopy("CREDIT_REFUSED")))).toBe(true);
    await expectCleanCopy(w, pid);
    // Refund-then-recharge stayed exact: three shares back, nothing charged again.
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("(b) at 21:10 ET a post due 23:00 ET is refused in Eastern time, never a UTC instant", () => {
  const due = () => {
    const now = nextEastern(21, 10, Date.now() + H);
    return { now, at: new Date(now + 110 * M) };
  };
  const expectEastern = (body: Record<string, unknown>) => {
    const error = String(body.error);
    expect(error, error).toContain(" ET");
    expect(error, error).not.toMatch(ISO_INSTANT);
    expect(error, error).not.toMatch(/swello/i);
  };

  it("self-approve of a held never-sent post", async () => {
    const w = await useWorld();
    const { now, at } = due();
    clockAt(now);
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: at, creatorRequireApproval: true });
    const res = await read(await approve(pid));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expectEastern(res.body);
    expect((await row(pid)).status).toBe("PENDING_APPROVAL");
    expect(sim.writes).toEqual([]);
  });

  it("PATCH reschedule of a never-sent post", async () => {
    const w = await useWorld();
    const { now, at } = due();
    clockAt(now);
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(now + 26 * H), creatorRequireApproval: false });
    const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
    expect(res.status).toBe(400);
    expectEastern(res.body);
    expect(sim.writes).toEqual([]);
  });

  it("POST /api/posts (composer save)", async () => {
    const w = await useWorld();
    const { now, at } = due();
    clockAt(now);
    const video = await db.video.create({ data: { id: `${w.prefix}-own`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const res = await read(await createPost(request("/api/posts", "POST", {
      videoId: video.id, description: "Too soon", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval: false,
      accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
      tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
      youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
    })));
    expect(res.status).toBe(400);
    expectEastern(res.body);
    expect(sim.writes).toEqual([]);
  });

  it("POST /api/posts/batch-plan", async () => {
    const w = await useWorld();
    const { now, at } = due();
    clockAt(now);
    const video = await db.video.create({ data: { id: `${w.prefix}-batch`, userId: w.uid, filename: "batch.mp4", storagePath: `${w.prefix}/batch.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const res = await read(await batchPlan(request("/api/posts/batch-plan", "POST", {
      batchRunId: randomUUID(), campaignId: w.cid,
      items: [{ ref: "row-1", videoId: video.id, description: "Batch row", scheduledAt: at.toISOString(), premiumRail: true }],
    })));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expectEastern(res.body);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("(c)+(d) a held 3-account post, one account refused at save, past its approval deadline", () => {
  it("the notice says what came back, two remote-cancel refunds; then the planner row is not frozen and Delete works", async () => {
    const w = await useWorld();
    // The dispatcher sends the accounts in turn and stops at a refusal, so the
    // refused one is the LAST sent (in the item, TikTok): two live, one refused.
    sim.once("POST", accept, SCHEDULE).once("POST", accept, SCHEDULE).once("POST", () => swelloError(400, "account_unschedulable"), SCHEDULE);
    const video = await db.video.create({ data: { id: `${w.prefix}-own`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const at = boostedSlot(5 * H);
    const saved = await read(await createPost(request("/api/posts", "POST", {
      videoId: video.id, description: "Held, one refused", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval: true,
      accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
      tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
      youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
    })));
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const pid = String(saved.body.id);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
    const before = await ledger(w.uid, pid);

    // (c) The deadline: the earliest live jittered time minus 3h, plus the sweep grace.
    const earliest = Math.min(...sim.posts.filter(p => p.status === "queued").map(p => Date.parse(p.scheduled_for)));
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS + APPROVAL_DEADLINE_SWEEP_GRACE_MS + M - Date.now());
    const swept = await cancelHeldBoostedPastDeadline({ userId: w.uid });
    expect(swept).toEqual([{ postId: pid, status: "CANCELLED", refundedCredits: 2 * UNIT }]);
    expect(sim.deleteCalls).toHaveLength(2);
    const added = (await ledger(w.uid, pid)).slice(before.length);
    expect(added.map(r => [r.type, r.credits, r.key.split(":").slice(0, 2).join(":")])).toEqual([["REFUND", UNIT, "swello:remote-cancel"], ["REFUND", UNIT, "swello:remote-cancel"]]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const deadline = (await notices(w.uid)).filter(n => n.title === "Your Boosted post was not approved in time");
    expect(deadline).toHaveLength(1);
    expect(deadline[0].body).toContain(`Your ${2 * UNIT} credits were returned.`);
    await expectCleanCopy(w, pid);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);

    // (d) Two hours before the slot: the planner row and the slideout read the
    // list row. Nothing is at the partner, so nothing is frozen.
    travel(at.getTime() - 2 * H - Date.now());
    const list = await read(await listPosts(request("/api/posts", "GET")));
    expect(list.status).toBe(200);
    const plannerRow = (list.body as unknown as Array<Record<string, unknown>>).find(p => p.id === pid)!;
    expect(plannerRow).toBeDefined();
    expect(boostedFreezeLockReason(plannerRow as Parameters<typeof boostedFreezeLockReason>[0])).toBeNull();
    expect(JSON.stringify(plannerRow)).not.toContain("Our partner already has it");
    // ...and the enabled Delete is one the server honours.
    const gone = await read(await del(pid));
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(sim.deleteCalls).toHaveLength(2);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });

  it("a post still live at the partner inside 3 hours stays frozen (the lock copy is still true there)", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    const at = boostedSlot(5 * H);
    const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    travel(at.getTime() - 2 * H - Date.now());
    const list = await read(await listPosts(request("/api/posts", "GET")));
    const plannerRow = (list.body as unknown as Array<Record<string, unknown>>).find(p => p.id === pid)!;
    expect(boostedFreezeLockReason(plannerRow as Parameters<typeof boostedFreezeLockReason>[0])).toBe(BOOSTED_FREEZE_LOCK_COPY);
  });
});
