/**
 * K14 (edge hunt 2026-10-17, severity money): an Instagram target with the
 * Facebook cross-post is charged 2 units (lib/swello/billing-allocation.ts).
 * When Swello skips Facebook - the creator confirms a facebook_not_linked
 * warning, or a receipt says facebook_crosspost false - the Facebook unit
 * comes back ONCE, named on the ledger, said in one notice (never "Swello"),
 * and nothing else about the group changes: siblings still send, and a later
 * cancel returns the rest, never more than was paid.
 *
 * Owner: "Handle all the edge cases." Spec docs/specs/2026-10-16-boosted-swello-overhaul.md §2.6, §3.
 * Real: route handlers, Prisma on PostgreSQL, the sweeps. Simulated: Swello's HTTP only.
 *   scripts/qa/infra/createdb-lane.sh edge_fbbilling
 *   QA_LANE=edge_fbbilling scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=edge_fbbilling scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/edge-fbbilling.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, H, logs, money, needsConfirmation, notices, params, RAW_CODE, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { buildSwelloBillingAllocation, facebookUnitCredits } from "@/lib/swello/billing-allocation";
import { accountLabel, ledger } from "./helpers/boosted-money";
import { acceptFacebook, cleanupFacebookWorld, facebookOn, routeInstagram } from "./helpers/edge-fbbilling";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn(), crashAfterFacebookRefund: false }));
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
// Death between steps: the process dies right after the Facebook refund row is
// written, inside its transaction, before it commits.
vi.mock("@/lib/credits/refund", async (original) => {
  const real = await original<typeof import("@/lib/credits/refund")>();
  return { ...real, refundCreditsInTx: async (...args: Parameters<typeof real.refundCreditsInTx>) => {
    const result = await real.refundCreditsInTx(...args);
    if (fx.crashAfterFacebookRefund && args[1].idempotencyKey.startsWith("swello:facebook-skip:")) { fx.crashAfterFacebookRefund = false; throw new Error("injected crash after the Facebook refund row"); }
    return result;
  } };
});

import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as confirmPost } from "@/app/api/posts/[id]/swello/confirm/route";
import { recoverSwelloIntents } from "@/lib/swello/recover-intents";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { refundSkippedFacebookCrosspost } from "@/lib/swello/remote-cancellation";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
const confirm = (pid: string, op: { id: string; version: number }) =>
  confirmPost(request(`/api/posts/${pid}/swello/confirm`, "POST", { operationId: op.id, expectedVersion: op.version, acknowledged: true }), params({ id: pid }));
const instagramOp = async (w: World, pid: string) => schedules((await row(pid)).swelloOperations).find(op => op.remoteAccountId === w.accounts.INSTAGRAM.remote)!;
const refunds = async (w: World, pid: string) => (await ledger(w.uid, pid)).filter(entry => entry.type === "REFUND");
const skipNotices = async (w: World) => (await notices(w.uid)).filter(n => n.dedupeKey?.startsWith("swello-facebook-skip:"));

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.crashAfterFacebookRefund = false;
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  if (world) {
    // Never twice, never more than was paid.
    const rows = await db.creditLedgerEntry.findMany({ where: { userId: world.uid, type: "REFUND" }, select: { idempotencyKey: true } });
    expect(new Set(rows.map(r => r.idempotencyKey)).size).toBe(rows.length);
    for (const post of await db.scheduledPost.findMany({ where: { userId: world.uid }, select: { id: true } })) {
      const paid = await money(world, post.id);
      expect(paid.refunded).toBeLessThanOrEqual(paid.charged);
    }
  }
  await cleanupFacebookWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupFacebookWorld(world); await db.$disconnect(); });

/** A never-sent Boosted post whose Instagram target bills its Facebook cross-post. */
async function facebookPost(options: { only?: boolean; linked?: boolean } = {}) {
  const w = world = await seedWorld(sim);
  fx.uid = w.uid;
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
  await facebookOn(w, pid, options);
  return { w, pid };
}
/** The real door: PATCH { scheduledAt } on a never-sent post sends it. */
const send = async (pid: string) => read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));

describe("K14: a Facebook cross-post Swello skips gives its unit back once", () => {
  it("forced confirmation of facebook_not_linked: one 0.5 refund naming the Instagram account; a repeated confirm adds nothing", async () => {
    const { w, pid } = await facebookPost({ only: true });
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), acceptFacebook(false));
    const saved = await send(pid);
    expect(saved.status, JSON.stringify(saved.body)).toBe(202);
    expect(sim.scheduleCalls[0].body).toMatchObject({ facebook_crosspost: true });
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });
    const op = await instagramOp(w, pid);
    expect(op).toMatchObject({ state: "CONFIRMATION_REQUIRED" });

    expect(await read(await confirm(pid, op))).toEqual({ status: 200, body: { status: "RECEIPT_PENDING" } });
    expect(sim.scheduleCalls).toHaveLength(2);
    expect(sim.scheduleCalls[1].body).toMatchObject({ force: true, facebook_crosspost: true });
    // The confirmation path again: it answers from the attempt, sends nothing, refunds nothing.
    expect((await read(await confirm(pid, op))).body).toEqual({ status: "RECEIPT_PENDING" });
    expect(sim.scheduleCalls).toHaveLength(2);

    expect(await refunds(w, pid)).toEqual([{ type: "REFUND", credits: UNIT, key: `swello:facebook-skip:${op.id}`, memo: expect.stringContaining(accountLabel("INSTAGRAM")) }]);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    expect((await instagramOp(w, pid)).state).toBe("RECEIPT_CONFIRMED");
    const told = await skipNotices(w);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(accountLabel("INSTAGRAM"));
    expect(told[0].body).toMatch(/Facebook cross-post/);
    expect(told[0].body).toMatch(/skipped/);
    expect(told[0].body).toMatch(new RegExp(`${UNIT} credits? for Facebook (was|were) returned`));
    expect(`${told[0].title} ${told[0].body}`).not.toMatch(/swello/i);
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect((await logs(pid)).filter(l => /Facebook cross-post/.test(l.message))).toHaveLength(1);
    expect((await logs(pid)).every(l => !/swello/i.test(l.message))).toBe(true);
  });

  it("variant: a plain 200 receipt with facebook_crosspost false gives the same one refund, and every sibling still goes out", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    const saved = await send(pid);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ swello: "RECEIPT_PENDING" });
    // The Instagram send (and its refund) precedes at least one sibling claim:
    // that claim must count the Facebook refund, not read it as drift.
    expect((sim.scheduleCalls[0].body!.accounts as number[])[0]).toBe(w.accounts.INSTAGRAM.remote);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(schedules((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    const op = await instagramOp(w, pid);
    expect(await refunds(w, pid)).toEqual([{ type: "REFUND", credits: UNIT, key: `swello:facebook-skip:${op.id}`, memo: expect.stringContaining(accountLabel("INSTAGRAM")) }]);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(await skipNotices(w)).toHaveLength(1);
    // Later sweeps never refund it again.
    await recoverSwelloIntents({ userId: w.uid });
    await runSwelloReceiptReconciliation();
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("confirm with siblings waiting: the refund lands, the siblings still send, and a cancel returns the rest, never the Facebook unit twice", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), acceptFacebook(false));
    expect((await send(pid)).status).toBe(202);
    const op = await instagramOp(w, pid);
    expect(op.state).toBe("CONFIRMATION_REQUIRED");
    expect((await read(await confirm(pid, op))).body).toEqual({ status: "RECEIPT_PENDING" });
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    await recoverSwelloIntents({ userId: w.uid });
    expect(schedules((await row(pid)).swelloOperations).map(o => o.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls.filter(call => call.body?.force !== true)).toHaveLength(3);

    const cancelled = await read(await del(pid));
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await row(pid)).status).toBe("CANCELLED");
    expect(sim.deleteCalls).toHaveLength(3);
    // Instagram: 0.5 back at its receipt, 0.5 at the cancel. TikTok and YouTube: 0.5 each.
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 4 * UNIT });
    const instagramRefunds = (await refunds(w, pid)).filter(entry => entry.memo?.includes(accountLabel("INSTAGRAM")));
    expect(instagramRefunds.map(entry => entry.credits)).toEqual([UNIT, UNIT]);
  });

  it.each([
    ["a plain receipt that keeps the cross-post", acceptFacebook(true), undefined],
    ["a plain receipt that does not say", acceptFacebook(undefined), undefined],
    ["a forced receipt that keeps the cross-post after the warning", () => needsConfirmation("facebook_not_linked"), acceptFacebook(true)],
    ["a forced receipt after a warning that is not about Facebook", () => needsConfirmation("posts_too_close"), acceptFacebook(undefined)],
  ] as const)("%s refunds nothing", async (_name, instagram, forced) => {
    const { w, pid } = await facebookPost({ only: true });
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, instagram, forced);
    const saved = await send(pid);
    if (saved.status === 202) expect((await read(await confirm(pid, await instagramOp(w, pid)))).body).toEqual({ status: "RECEIPT_PENDING" });
    expect((await instagramOp(w, pid)).state).toBe("RECEIPT_CONFIRMED");
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });
    expect(await skipNotices(w)).toEqual([]);
  });

  it("a forced receipt that does not say, after facebook_not_linked: the confirmed warning is the evidence, one refund", async () => {
    const { w, pid } = await facebookPost({ only: true });
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), acceptFacebook(undefined));
    expect((await send(pid)).status).toBe(202);
    expect((await read(await confirm(pid, await instagramOp(w, pid)))).body).toEqual({ status: "RECEIPT_PENDING" });
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    expect(await skipNotices(w)).toHaveLength(1);
  });

  it("an Instagram target already downgraded at authorization (no linked Page) paid 1 unit, so a skipped receipt refunds nothing", async () => {
    const { w, pid } = await facebookPost({ only: true, linked: false });
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    expect((await send(pid)).status).toBe(200);
    expect(sim.scheduleCalls[0].body).toMatchObject({ facebook_crosspost: false });
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    expect(await skipNotices(w)).toEqual([]);
  });

  it("race: two refund passes at once (Promise.all) refund once", async () => {
    const { w, pid } = await facebookPost({ only: true });
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(undefined));
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    // A receipt id this operation does not hold, or another creator, is not evidence.
    expect(await refundSkippedFacebookCrosspost({ userId: w.uid, operationId: op.id, remotePostId: "instagram_not_this_one" })).toBe(0);
    expect(await refundSkippedFacebookCrosspost({ userId: `${w.uid}-someone-else`, operationId: op.id, remotePostId: op.remotePostId! })).toBe(0);
    expect(await refunds(w, pid)).toEqual([]);
    expect((await logs(pid)).filter(l => /Facebook cross-post/.test(l.message))).toEqual([]);
    const both = await Promise.all([0, 1].map(() => refundSkippedFacebookCrosspost({ userId: w.uid, operationId: op.id, remotePostId: op.remotePostId! })));
    expect(both.sort()).toEqual([0, UNIT]);
    expect(await refunds(w, pid)).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    expect(await skipNotices(w)).toHaveLength(1);
  });

  it("injected throw after the refund row: the refund rolls back alone; the receipt and the siblings stand; a retry refunds once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.crashAfterFacebookRefund = true;
    const saved = await send(pid);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(fx.crashAfterFacebookRefund).toBe(false);
    expect(schedules((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });
    expect(await skipNotices(w)).toEqual([]);
    expect((await logs(pid)).filter(l => /Facebook cross-post/.test(l.message))).toEqual([]);
    const op = await instagramOp(w, pid);
    expect(await refundSkippedFacebookCrosspost({ userId: w.uid, operationId: op.id, remotePostId: op.remotePostId! })).toBe(UNIT);
    expect(await refundSkippedFacebookCrosspost({ userId: w.uid, operationId: op.id, remotePostId: op.remotePostId! })).toBe(0);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
  });

  it("a cancel that already returned the whole Instagram share leaves no Facebook unit to return, while siblings still hold credits", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(undefined));
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    // Only Instagram's cancel lands; Swello has locked TikTok and YouTube.
    for (let i = 0; i < 3; i++) {
      sim.once("DELETE", (call, s) => s.posts.find(post => post.content_id === Number(call.path.split("/").pop()))?.platform === "instagram" ? s.defaultAnswer(call) : swelloError(423, "locked"), /^\/v1\/schedule\/\d+$/);
    }
    await del(pid);
    const cancels = (await row(pid)).swelloOperations.filter(o => o.action === "CANCEL");
    expect(cancels.find(o => o.accountMappingId === op.accountMappingId)?.state).toBe("CANCEL_CONFIRMED");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 2 * UNIT });
    expect(await refundSkippedFacebookCrosspost({ userId: w.uid, operationId: op.id, remotePostId: op.remotePostId! })).toBe(0);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 2 * UNIT });
    expect((await logs(pid)).filter(l => /Facebook cross-post/.test(l.message))).toEqual([]);
  });
});

describe("integration: a Facebook unit back at the receipt, then Swello fails the Instagram post (K14 + K5)", () => {
  it("status sync returns only the rest of the Instagram share, never that unit twice; a cancel of the siblings then settles every credit once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
    Object.assign(sim.posts.find(post => post.platform === "instagram")!, { status: "failed", failure_reason: "account_unavailable" });
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    try {
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await syncSwelloPostStatuses();
      const after = await row(pid);
      expect(after.targets.find(t => t.connectedAccountId === w.accounts.INSTAGRAM.id)!.status).toBe("FAILED");
      const instagram = (await refunds(w, pid)).filter(entry => entry.key.endsWith(op.id));
      expect(instagram.map(entry => [entry.key, entry.credits]).sort()).toEqual([[`swello:facebook-skip:${op.id}`, UNIT], [`swello:share:${op.id}`, UNIT]]);
      expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 2 * UNIT });
      // A second read of the same failure returns nothing more.
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await syncSwelloPostStatuses();
      expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 2 * UNIT });
      // The creator cancels the rest: the funding check counts both Instagram keys exactly once.
      const cancelled = await read(await del(pid));
      expect(cancelled.status, JSON.stringify(cancelled.body)).not.toBe(500);
      expect((await row(pid)).swelloOperations.filter(o => o.action === "CANCEL" && o.state === "CANCEL_CONFIRMED").length).toBeGreaterThanOrEqual(2);
      expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 4 * UNIT });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("K14: which stamps charged a Facebook unit", () => {
  const targets = [
    { accountMappingId: "ig", platform: "INSTAGRAM", facebookCrosspost: true },
    { accountMappingId: "ig-only", platform: "INSTAGRAM", facebookCrosspost: false },
    { accountMappingId: "tt", platform: "TIKTOK" },
  ];
  it("only a per-target (v3) stamp whose Instagram target asked for Facebook", () => {
    const billing = buildSwelloBillingAllocation(targets);
    const v3 = { required: 4 * UNIT, billing };
    expect(["ig", "ig-only", "tt", "missing"].map(id => facebookUnitCredits(v3, targets, id))).toEqual([UNIT, 0, 0, 0]);
    // Legacy (one unit per target) and exempt stamps never priced Facebook.
    expect(facebookUnitCredits({ required: 3 * UNIT }, targets, "ig")).toBe(0);
    expect(facebookUnitCredits({ exempt: true, required: 0 }, targets, "ig")).toBe(0);
    // A stamp whose allocation does not match its targets is not trusted.
    expect(facebookUnitCredits({ required: 3 * UNIT, billing }, targets, "ig")).toBe(0);
  });
});
