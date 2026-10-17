/**
 * Cancel loops left after #1805 (lib/swello/remote-cancellation.ts,
 * lib/swello/approval-deadline.ts). Real routes, real sweeps, real PostgreSQL;
 * only Swello's HTTP is simulated (helpers/boosted-lifecycle.ts).
 *
 *   (a) a DELETE proven while its target is already off the schedule or
 *       already posted is settled once (one PostLog), never retried every tick;
 *   (b) a DELETE answered with no known outcome (a 409, rows that are not this
 *       post) is re-sent a few times, then settled CANCEL_UNKNOWN with one
 *       ERROR alert on the operation;
 *   (c) K16: a pristine take-off whose notice failed is announced once later.
 *
 *   scripts/qa/infra/createdb-lane.sh final_cancelloops
 *   QA_LANE=final_cancelloops scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=final_cancelloops scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/final-cancelloops.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, targetStatuses, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { cleanupEdge, contentPath, ledgerKeys, networkTimeout, seedPostOn } from "./helpers/edge-cancel";

const fx = vi.hoisted(() => ({ uid: "", brand: "", admin: "", queue: vi.fn(), sheet: vi.fn(), alert: vi.fn(), failDeadlineNotice: 0 }));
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
// The deadline notice can be made to fail (the inbox write lost), once per count.
vi.mock("@/lib/notification-service", async (original) => {
  const real = await original<typeof import("@/lib/notification-service")>();
  return { ...real, createNotification: async (input: Parameters<typeof real.createNotification>[0]) => {
    if (input.dedupeKey?.startsWith("swello-approval-deadline:") && fx.failDeadlineNotice > 0) { fx.failDeadlineNotice--; return { ok: false as const, error: "synthetic inbox failure" }; }
    return real.createNotification(input);
  } };
});
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { recoverSwelloCancellations } from "@/lib/swello/remote-cancellation";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { APPROVAL_DEADLINE_LEAD_MS, APPROVAL_DEADLINE_RETRY_MS, cancelHeldBoostedPastDeadline, SWELLO_MAX_JITTER_MS } from "@/lib/swello/approval-deadline";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const cancelByCreator = async (pid: string) => read(await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })));
const deletesOf = (contentId: number) => sim.deleteCalls.filter(call => call.path === `/v1/schedule/${contentId}`);
const refundsOf = async (w: World, pid: string) => (await ledgerKeys(w.uid, pid)).filter(entry => entry.type === "REFUND");
const total = (rows: Array<{ credits: number }>) => Math.round(rows.reduce((sum, r) => sum + r.credits, 0) * 100) / 100;
const cancels = async (pid: string) => (await row(pid)).swelloOperations.filter(op => op.action === "CANCEL");
const NOT_IN_TIME = "Your Boosted post was not approved in time";
const ok = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

/** A Boosted post at Swello and receipt-confirmed on `platforms`; held unless `held: false`. */
async function atSwello(w: World, platforms: Parameters<typeof seedPostOn>[1], held = true) {
  const { pid } = await seedPostOn(w, platforms, { status: held ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: held });
  const res = await read(await patchPost(request(`/api/posts/${pid}`, "PATCH", { scheduledAt: boostedSlot(5 * H).toISOString() }), params({ id: pid })));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(schedules((await row(pid)).swelloOperations).every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
  expect(await money(w, pid)).toEqual({ charged: platforms.length * UNIT, refunded: 0 });
  return pid;
}

function pastDeadline() {
  const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
  travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 61_000);
}

async function ticks(w: World, n: number) {
  for (let tick = 0; tick < n; tick++) {
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    travel(2 * M);
  }
}

async function expectNoSwelloCopy(w: World, pid: string) {
  for (const n of await notices(w.uid)) expect(`${n.title} ${n.body}`).not.toMatch(/swello/i);
  for (const l of await logs(pid)) expect(l.message).not.toMatch(/swello/i);
}

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.alert.mockReset(); fx.failDeadlineNotice = 0;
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
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  await cleanupEdge(world);
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupEdge(world); await cleanupWorld(world); await db.$disconnect(); });

async function useWorld() {
  world = await seedWorld(sim);
  fx.uid = world.uid; fx.brand = world.brand ?? ""; fx.admin = world.admin;
  return world;
}

// ════════════════════════════════════════════════════════════════════════
describe("(a) a proven DELETE on a target that already left the schedule is settled once, never retried every tick", () => {
  it("Swello cancelled account A itself (status sync: FAILED, share back); the creator's Delete confirms A without a second refund, one PostLog, the post CANCELLED, no tick re-finalizes it", async () => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM", "TIKTOK"], false);
    const [a, b] = sim.posts;
    a.status = "cancelled";
    travel(2 * M);
    await syncSwelloPostStatuses();
    const synced = await row(pid);
    expect(synced.targets.find(t => t.connectedAccountId === w.accounts.INSTAGRAM.id)!.status).toBe("FAILED");
    expect(await refundsOf(w, pid)).toEqual([expect.objectContaining({ key: `swello:share:${schedules(synced.swelloOperations).find(op => op.remoteContentId === a.content_id)!.id}`, credits: UNIT })]);

    const res = await cancelByCreator(pid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ cancelled: true });
    expect((await cancels(pid)).map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(b.status).toBe("cancelled");
    // A's share came back once (at the failure); B's at its cancel. Nothing twice.
    const refunds = await refundsOf(w, pid);
    expect(refunds.map(entry => entry.key).filter(key => key.startsWith("swello:remote-cancel:"))).toHaveLength(1);
    expect(new Set(refunds.map(entry => entry.key)).size).toBe(refunds.length);
    expect(total(refunds)).toBe(2 * UNIT);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 2 * UNIT });
    expect((await logs(pid)).filter(l => /already off the schedule/.test(l.message))).toHaveLength(1);

    const before = sim.deleteCalls.length;
    await ticks(w, 3);
    expect(await recoverSwelloCancellations({ userId: w.uid })).toEqual([]);
    expect(sim.deleteCalls.length).toBe(before);
    expect((await logs(pid)).filter(l => /already off the schedule/.test(l.message))).toHaveLength(1);
    expect(total(await refundsOf(w, pid))).toBe(2 * UNIT);
    await expectNoSwelloCopy(w, pid);
  });

  it("account A already posted, its DELETE answered 404 not_found (proof: cancelled): settled CANCEL_UNCHANGED with no refund and one WARN; B cancelled and refunded once; never retried", async () => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM", "TIKTOK"], false);
    const [a, b] = sim.posts;
    Object.assign(a, { status: "posted", posted_at: new Date(Date.now() - M).toISOString(), url: "https://www.instagram.com/reel/ABCdef123/" });
    travel(2 * M);
    await syncSwelloPostStatuses();
    expect((await row(pid)).targets.find(t => t.connectedAccountId === w.accounts.INSTAGRAM.id)!.status).toBe("PUBLISHED");

    sim.once("DELETE", () => swelloError(404, "not_found"), contentPath(a.content_id));
    const res = await cancelByCreator(pid);
    // One account went out: the Delete is partial, said in words, never a 500 or TARGET_CHANGED.
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).not.toBe("SWELLO_CANCEL_TARGET_CHANGED");
    const rows = await cancels(pid);
    expect(rows.find(op => op.remoteContentId === a.content_id)).toMatchObject({ state: "CANCEL_UNCHANGED", refusalCode: "ALREADY_PUBLISHED" });
    expect(rows.find(op => op.remoteContentId === b.content_id)!.state).toBe("CANCEL_CONFIRMED");
    const refunds = await refundsOf(w, pid);
    expect(refunds).toHaveLength(1);
    expect(refunds[0].key).toBe(`swello:remote-cancel:${rows.find(op => op.remoteContentId === b.content_id)!.id}`);
    expect(total(refunds)).toBe(UNIT);
    const published = (await row(pid)).targets.find(t => t.connectedAccountId === w.accounts.INSTAGRAM.id)!;
    expect(published).toMatchObject({ status: "PUBLISHED", providerPostId: a.id });
    expect((await logs(pid)).filter(l => l.level === "WARN" && /already posted/.test(l.message))).toHaveLength(1);

    const before = sim.deleteCalls.length;
    await ticks(w, 3);
    expect(sim.deleteCalls.length).toBe(before);
    expect(await recoverSwelloCancellations({ userId: w.uid })).toEqual([]);
    // A second Delete is answered from the settled rows, not by re-finalizing.
    expect((await cancelByCreator(pid)).body.code).not.toBe("SWELLO_CANCEL_TARGET_CHANGED");
    expect((await logs(pid)).filter(l => /already posted/.test(l.message))).toHaveLength(1);
    expect(total(await refundsOf(w, pid))).toBe(UNIT);
    await expectNoSwelloCopy(w, pid);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("(b) a deadline DELETE answered with no known outcome is bounded: 3 tries, then CANCEL_UNKNOWN and one ERROR alert on the operation", () => {
  const conflict = () => swelloError(409, "conflict");
  const foreignRows = (contentId: number) => () => ok({ data: { object: "cancellation", content_id: contentId, changed: [{ id: "instagram_999", platform: "instagram", status: "cancelled" }], unchanged: [], warnings: [] } });
  it.each([
    ["409 conflict", (_contentId: number) => conflict],
    ["409 needs_confirmation", (_contentId: number) => () => swelloError(409, "needs_confirmation")],
    ["2xx rows that are not this post", foreignRows],
  ] as const)("%s on every DELETE: sent exactly 3 times over 8 ticks; nothing refunded; the post stays held", async (_label, answer) => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    pastDeadline();
    for (let i = 0; i < 8; i++) sim.once("DELETE", answer(a.content_id), contentPath(a.content_id));
    await ticks(w, 8);
    expect(deletesOf(a.content_id)).toHaveLength(3);
    const [cancel] = await cancels(pid);
    expect(cancel).toMatchObject({ state: "CANCEL_UNKNOWN", refusalCode: "REFUSED:UNCLEAR_ANSWER" });
    const alerts = fx.alert.mock.calls.filter(([input]) => input?.code === "BOOSTED_CANCEL_UNRESOLVED");
    expect(alerts).toHaveLength(1);
    expect(alerts[0][0]).toMatchObject({ severity: "ERROR", entityType: "SwelloOperation", entityId: cancel.id });
    expect(await refundsOf(w, pid)).toEqual([]);
    expect((await row(pid)).status).toBe("PENDING_APPROVAL");
    expect(await recoverSwelloCancellations({ userId: w.uid })).toEqual([]);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toEqual([]);
  });

  it("a timeout between unclear answers keeps the count: 409, timeout, 409, 409 -> 4 DELETEs, then it stops", async () => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    pastDeadline();
    sim.once("DELETE", conflict, contentPath(a.content_id)).once("DELETE", networkTimeout, contentPath(a.content_id));
    for (let i = 0; i < 6; i++) sim.once("DELETE", conflict, contentPath(a.content_id));
    await ticks(w, 8);
    expect(deletesOf(a.content_id)).toHaveLength(4);
    expect((await cancels(pid))[0]).toMatchObject({ state: "CANCEL_UNKNOWN", refusalCode: "REFUSED:UNCLEAR_ANSWER" });
    expect(fx.alert.mock.calls.filter(([input]) => input?.code === "BOOSTED_CANCEL_UNRESOLVED")).toHaveLength(1);
  });

  it("two unclear answers, then Swello cancels it: confirmed, refunded once, no alert", async () => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    pastDeadline();
    sim.once("DELETE", conflict, contentPath(a.content_id)).once("DELETE", foreignRows(a.content_id), contentPath(a.content_id));
    await ticks(w, 5);
    expect(deletesOf(a.content_id)).toHaveLength(3);
    expect(a.status).toBe("cancelled");
    expect((await cancels(pid)).map(op => op.state)).toEqual(["CANCEL_CONFIRMED"]);
    expect(total(await refundsOf(w, pid))).toBe(UNIT);
    expect(fx.alert.mock.calls.filter(([input]) => input?.code === "BOOSTED_CANCEL_UNRESOLVED")).toEqual([]);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toHaveLength(1);
  });

  it("race: two sweeps at once after an unclear answer re-send the DELETE once (row lock + lease)", async () => {
    const w = await useWorld();
    const pid = await atSwello(w, ["INSTAGRAM"]);
    const [a] = sim.posts;
    pastDeadline();
    sim.once("DELETE", conflict, contentPath(a.content_id));
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    travel(2 * M);
    const both = await Promise.all([cancelHeldBoostedPastDeadline({ userId: w.uid }), cancelHeldBoostedPastDeadline({ userId: w.uid })]);
    expect(both.flat().filter(result => result.status === "ERROR")).toEqual([]);
    expect(deletesOf(a.content_id)).toHaveLength(2);
    expect((await cancels(pid)).map(op => op.state)).toEqual(["CANCEL_CONFIRMED"]);
    expect(total(await refundsOf(w, pid))).toBe(UNIT);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("(c) K16: a pristine take-off whose notice failed is announced once by a later tick", () => {
  it("never sent, past its deadline, the notice fails: credits back at once; after the backoff one notice and one PostLog; no third", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: at });
    await authorizeSwelloSchedule({ userId: w.uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    travel(at.getTime() - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    fx.failDeadlineNotice = 1;
    expect(await cancelHeldBoostedPastDeadline({ userId: w.uid })).toEqual([{ postId: pid, status: "ERROR" }]);
    const off = await row(pid);
    expect(off.status).toBe("PENDING_APPROVAL");
    expect(targetStatuses(off)).toEqual(["CANCELLED"]);
    expect(await refundsOf(w, pid)).toEqual([{ type: "REFUND", key: `swello:pristine-cancel:${pid}`, credits: 3 * UNIT }]);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toEqual([]);
    expect((await logs(pid)).filter(l => l.message.startsWith("Boosted posting: approval deadline passed."))).toEqual([]);

    travel(APPROVAL_DEADLINE_RETRY_MS + M);
    expect(await cancelHeldBoostedPastDeadline({ userId: w.uid })).toEqual([{ postId: pid, status: "CANCELLED", refundedCredits: 3 * UNIT }]);
    const told = (await notices(w.uid)).filter(n => n.title === NOT_IN_TIME);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`Your ${3 * UNIT} credits were returned`);
    expect((await logs(pid)).filter(l => l.message.startsWith("Boosted posting: approval deadline passed."))).toHaveLength(1);

    travel(APPROVAL_DEADLINE_RETRY_MS + M);
    expect(await cancelHeldBoostedPastDeadline({ userId: w.uid })).toEqual([]);
    expect((await notices(w.uid)).filter(n => n.title === NOT_IN_TIME)).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(sim.writes).toEqual([]);
    await expectNoSwelloCopy(w, pid);
  });
});
