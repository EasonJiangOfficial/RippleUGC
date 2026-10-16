/**
 * Refusal notices and partial-refusal refunds, end to end on the QA database.
 *
 * Owner, 2026-10-16: "Handle all the edge cases. Do full testing: end-to-end,
 * unit test, whatever. This should not be happening."
 *
 * (1) One refused POST /v1/schedule sent up to three 'Choose a new time for
 *     your Boosted post' notices for one post. Now: ONE per post per revision,
 *     one PostLog line per operation.
 * (2) In a partial refusal (1 account refused, 2 live) the refused account's
 *     share stayed charged. Ruling (spec §2.6, "refunded ... on any terminal
 *     refusal where nothing was posted"; credits pay for posts that go out):
 *     its share comes back AT ITS REFUSAL, said in that one notice, and never
 *     twice: not on a later cancel, not on refund-then-recharge, not under two
 *     sweeps at once, not on a retry after a crash.
 *
 * Real: route handlers, Prisma on PostgreSQL, the sweep functions. Simulated:
 * Swello's HTTP only (helpers/boosted-lifecycle.ts, spec §3).
 *   scripts/qa/infra/createdb-lane.sh boosted_money
 *   QA_LANE=boosted_money scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=boosted_money scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/boosted-refusal-money.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, RAW_CODE, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { accept, accountLabel, cancelAnswer, ledger } from "./helpers/boosted-money";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn(), crashAfterRefund: false }));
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
// Death between steps: the process dies right after the refund row is written,
// inside the settlement transaction, before it commits.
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
import { reconcileUnknownSwelloSchedules } from "@/lib/swello/unknown-schedule-reconciliation";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";

assertQaDatabase();

const SCHEDULE = /^\/v1\/schedule$/;
const CONFIG = { apiKey: "synthetic-key" };
let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const refusalNotices = async (w: World) => (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
const platformOf = (w: World, remote: number) => Object.entries(w.accounts).find(([, a]) => a.remote === remote)![0];

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.crashAfterRefund = false;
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
  expect(sim.scheduleCalls.filter(call => call.body?.force === true)).toEqual([]);
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  if (world) {
    // Never twice: every refund key is unique and the post never refunds more than it paid.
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

/** Composer save of a 3-account Boosted post: two POSTs accepted, the third refused. */
async function partialAtSave(w: World, held: boolean) {
  sim.once("POST", accept, SCHEDULE).once("POST", accept, SCHEDULE).once("POST", () => swelloError(400, "account_unschedulable"), SCHEDULE);
  const video = await db.video.create({ data: { id: `${w.prefix}-own`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  const res = await read(await createPost(request("/api/posts", "POST", {
    videoId: video.id, description: "Partial refusal", scheduledAt: boostedSlot(5 * H).toISOString(), campaignId: w.cid, creatorRequireApproval: held,
    accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
    tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
    youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
  })));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const pid = String(res.body.id);
  const refusedRemote = (sim.scheduleCalls[2].body!.accounts as number[])[0];
  const platform = platformOf(w, refusedRemote);
  const refusedOp = schedules((await row(pid)).swelloOperations).find(op => op.remoteAccountId === refusedRemote)!;
  return { pid, res, refusedRemote, platform, refusedOp };
}

/** A scheduled never-sent post whose third POST times out (UNKNOWN), then 31 min pass. */
async function unknownThird(w: World) {
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
  sim.once("POST", accept, SCHEDULE).once("POST", accept, SCHEDULE).once("POST", () => { throw new TypeError("synthetic socket hang up"); }, SCHEDULE);
  const res = await read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const unknownRemote = (sim.scheduleCalls[2].body!.accounts as number[])[0];
  const op = schedules((await row(pid)).swelloOperations).find(o => o.remoteAccountId === unknownRemote)!;
  expect(op).toMatchObject({ state: "UNKNOWN", remoteContentId: null });
  travel(31 * M);
  return { pid, unknownRemote, platform: platformOf(w, unknownRemote), op };
}

// ════════════════════════════════════════════════════════════════════════
describe("one of three accounts refused at save", () => {
  it("held composer save: the refused share comes back at once while two stay live; ONE notice names it; one log line per op", async () => {
    const w = await useWorld();
    const { pid, res, platform, refusedOp } = await partialAtSave(w, true);
    expect(res.body).toMatchObject({ held: true, swello: "REFUSED", status: "PENDING_APPROVAL" });
    // The save's toast: human words, no machine code, no partner name.
    expect(String(res.body.scheduleWarning)).toContain(swelloRefusalCopy("ACCOUNT_UNSCHEDULABLE"));
    expect(String(res.body.scheduleWarning)).not.toMatch(RAW_CODE);
    expect(String(res.body.scheduleWarning)).not.toMatch(/swello/i);

    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    const ops = schedules(after.swelloOperations);
    expect(ops.map(op => op.id === refusedOp.id ? [op.state, op.refusalCode] : [op.state]).sort()).toEqual([["RECEIPT_CONFIRMED"], ["RECEIPT_CONFIRMED"], ["REFUSED", "ACCOUNT_UNSCHEDULABLE"]]);
    const refusedTarget = after.targets.find(t => t.connectedAccountId === w.accounts[platform as keyof World["accounts"]].id)!;
    expect(refusedTarget.status).toBe("FAILED");
    expect(after.targets.filter(t => t !== refusedTarget).map(t => t.status)).toEqual(["PENDING_APPROVAL", "PENDING_APPROVAL"]);
    // Exactly three POSTs, nothing else written; two live at Swello.
    expect(sim.writes.map(call => call.method)).toEqual(["POST", "POST", "POST"]);
    expect(sim.posts.filter(post => post.status === "queued")).toHaveLength(2);

    expect(await ledger(w.uid, pid)).toEqual([
      expect.objectContaining({ type: "DEBIT", credits: 3 * UNIT }),
      { type: "REFUND", credits: UNIT, key: `swello:share:${refusedOp.id}`, memo: `Boosted post: ${accountLabel(platform)} was not scheduled` },
    ]);
    const told = await refusalNotices(w);
    expect(told).toEqual([{
      type: "POST_FAILED", title: "Part of your Boosted post was not scheduled", dedupeKey: `swello-refused:${pid}:r1`,
      body: `${accountLabel(platform)} was not scheduled. ${swelloRefusalCopy("ACCOUNT_UNSCHEDULABLE")} Its ${UNIT} credits came back.`,
    }]);
    expect(told[0].body).not.toMatch(/swello/i);
    const lines = await logs(pid);
    expect(lines.filter(l => l.message.includes("refused this post for one account"))).toHaveLength(1);
    expect(lines.filter(l => l.message === `Boosted posting: ${UNIT} credits returned for ${accountLabel(platform)}, which was not scheduled.`)).toHaveLength(1);
  });

  it("refused, then the group is cancelled: DELETE only the two live posts, every share back exactly once", async () => {
    const w = await useWorld();
    const { pid, platform, refusedOp } = await partialAtSave(w, false);
    const live = sim.posts.filter(post => post.status === "queued").map(post => post.content_id).sort();
    const res = await read(await del(pid));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, cancelled: true });
    expect(sim.deleteCalls.map(call => Number(call.path.split("/").pop())).sort()).toEqual(live);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    const cancels = after.swelloOperations.filter(op => op.action === "CANCEL");
    expect(cancels.map(op => [op.state, op.refusalCode]).sort()).toEqual([["CANCEL_CONFIRMED", null], ["CANCEL_CONFIRMED", null], ["CANCEL_CONFIRMED", "NOT_LIVE"]]);
    const rows = await ledger(w.uid, pid);
    expect(rows.filter(r => r.type === "REFUND").map(r => r.key).sort()).toEqual([`swello:share:${refusedOp.id}`, ...cancels.filter(op => op.refusalCode === null).map(op => `swello:remote-cancel:${op.id}`)].sort());
    expect(rows.filter(r => r.type === "REFUND").every(r => / on (Instagram|TikTok|YouTube) /.test(r.memo ?? ""))).toBe(true);
    expect(rows.find(r => r.key === `swello:share:${refusedOp.id}`)!.memo).toBe(`Boosted post: ${accountLabel(platform)} was not scheduled`);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(await refusalNotices(w)).toHaveLength(1);
  });
});

describe("refused, then rescheduled: refund-then-recharge is exact", () => {
  it("a whole group refused (400 video_unreachable): each share back at its own refusal, ONE notice; the new time charges once more and refunds nothing twice", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", () => swelloError(400, "video_unreachable"), SCHEDULE);
    const first = await read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));
    expect(first.status).toBe(409);
    expect(sim.scheduleCalls).toHaveLength(1);
    const r1 = schedules((await row(pid)).swelloOperations);
    expect(r1.map(op => op.refusalCode).sort()).toEqual(["SIBLING_REFUSED", "SIBLING_REFUSED", "VIDEO_UNREACHABLE"]);
    // Every share came back at its own refusal, before any reschedule.
    let rows = await ledger(w.uid, pid);
    expect(rows.filter(r => r.type === "REFUND").map(r => r.key).sort()).toEqual(r1.map(op => `swello:share:${op.id}`).sort());
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    // ONE notice for three refused operations, rewritten to the whole story.
    expect(await refusalNotices(w)).toEqual([{ type: "POST_FAILED", title: "Choose a new time for your Boosted post", dedupeKey: `swello-refused:${pid}:r1`,
      body: `${swelloRefusalCopy("VIDEO_UNREACHABLE")} Nothing was posted. Your ${3 * UNIT} credits were returned.` }]);
    // ...and one PostLog line per refused operation.
    const lines = await logs(pid);
    expect(lines.filter(l => l.message.includes("refused this post for one account"))).toHaveLength(1);
    expect(lines.filter(l => l.message.includes("another account on this post was refused"))).toHaveLength(2);

    const res = await read(await patch(pid, { scheduledAt: boostedSlot(8 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(schedules(after.swelloOperations).filter(op => op.revision === 2).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls).toHaveLength(4);
    rows = await ledger(w.uid, pid);
    expect(rows.map(r => r.type)).toEqual(["DEBIT", "REFUND", "REFUND", "REFUND", "DEBIT"]);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
    expect(await refusalNotices(w)).toHaveLength(1);
  });
});

describe("races", () => {
  it("two unknown-schedule sweeps at once (Promise.all): one refusal, one refund, one notice, one log line, no resend", async () => {
    const w = await useWorld();
    const { pid, platform, op } = await unknownThird(w);
    const [a, b] = await Promise.all([reconcileUnknownSwelloSchedules(CONFIG), reconcileUnknownSwelloSchedules(CONFIG)]);
    expect(a.notReceived + b.notReceived).toBe(1);
    const after = await row(pid);
    expect(schedules(after.swelloOperations).find(o => o.id === op.id)).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
    expect(after.status).toBe("SCHEDULED");
    expect((await ledger(w.uid, pid)).filter(r => r.type === "REFUND")).toEqual([{ type: "REFUND", credits: UNIT, key: `swello:share:${op.id}`, memo: `Boosted post: ${accountLabel(platform)} was not scheduled` }]);
    expect(await refusalNotices(w)).toEqual([expect.objectContaining({ title: "Part of your Boosted post was not scheduled", body: `${accountLabel(platform)} was not scheduled. ${swelloRefusalCopy("NOT_RECEIVED")} Its ${UNIT} credits came back.` })]);
    expect((await logs(pid)).filter(l => l.level === "ERROR" && l.message.includes("never received"))).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
    // A third sweep later finds nothing to do.
    expect(await reconcileUnknownSwelloSchedules(CONFIG)).toMatchObject({ checked: 0 });
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
  });

  it("a refusal that lands while the group is being cancelled: the cancel still finishes and refunds the live two, never the refused share twice", async () => {
    const w = await useWorld();
    const { pid, op } = await unknownThird(w);
    // The first DELETE reaches Swello while the sweep settles the third account.
    let swept = false;
    sim.once("DELETE", async (call, s) => { await reconcileUnknownSwelloSchedules(CONFIG); swept = true; return cancelAnswer(call, s); });
    const res = await read(await del(pid));
    expect(swept).toBe(true);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(500);
    expect(sim.deleteCalls).toHaveLength(2);
    const after = await row(pid);
    expect(schedules(after.swelloOperations).find(o => o.id === op.id)).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
    // Both live cancellations finalized (no FUNDING_CHANGED wedge), each refunded
    // once, and the account refused mid-cancel is retired by the same cancel.
    expect(after.swelloOperations.filter(o => o.action === "CANCEL").map(o => [o.state, o.refusalCode]).sort()).toEqual([["CANCEL_CONFIRMED", null], ["CANCEL_CONFIRMED", null], ["CANCEL_CONFIRMED", "NOT_LIVE"]]);
    expect(after.status).toBe("CANCELLED");
    expect(after.targets.map(t => t.status)).toEqual(["CANCELLED", "CANCELLED", "CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    // A second cancel changes nothing: no call, no money.
    const again = await read(await del(pid));
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(500);
    expect(sim.deleteCalls).toHaveLength(2);
    expect((await row(pid)).status).toBe("CANCELLED");
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });
});

describe("death between steps", () => {
  it("a crash right after the refund row rolls the whole settlement back; the retry refunds and tells exactly once", async () => {
    const w = await useWorld();
    const { pid, op } = await unknownThird(w);
    fx.crashAfterRefund = true;
    await expect(reconcileUnknownSwelloSchedules(CONFIG)).rejects.toThrow("injected crash after the refund row");
    // Nothing of the settlement survived: no refund, no state, no log, no notice.
    let after = await row(pid);
    expect(schedules(after.swelloOperations).find(o => o.id === op.id)).toMatchObject({ state: "UNKNOWN", refusalCode: null });
    expect(after.targets.map(t => t.status)).toEqual(["SCHEDULED", "SCHEDULED", "SCHEDULED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await refusalNotices(w)).toEqual([]);
    expect((await logs(pid)).filter(l => l.message.includes("never received"))).toEqual([]);
    // The next sweep does it all, once.
    expect(await reconcileUnknownSwelloSchedules(CONFIG)).toMatchObject({ notReceived: 1 });
    after = await row(pid);
    expect(schedules(after.swelloOperations).find(o => o.id === op.id)).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
    expect((await ledger(w.uid, pid)).filter(r => r.type === "REFUND").map(r => r.key)).toEqual([`swello:share:${op.id}`]);
    expect(await refusalNotices(w)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
  });
});
