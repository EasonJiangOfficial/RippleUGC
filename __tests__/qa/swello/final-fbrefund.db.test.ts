/**
 * K14 follow-up (final Boosted batch, severity money). #1805 refunds the
 * Facebook unit of an Instagram target when Swello skips its cross-post, but
 * only from the dispatcher's and the confirmation's own HTTP reply. A receipt
 * adopted LATER never refunded it, and a refund that threw was never retried:
 *   - a forced resend (409 needs_confirmation -> confirm) that timed out but landed;
 *   - a 2xx that failed the receipt match, adopted later by reconciliation;
 *   - a 2xx whose receipt confirm failed, confirmed later by receipt reconciliation.
 * Now every path that adopts a receipt records the skip on the operation
 * (facebookSkip OWED) with the receipt, the refund settles it under the same
 * ledger key (swello:facebook-skip:<op>), and the receipt-reconciliation tick
 * retries whatever is still owed.
 *
 * Owner: "Handle all the edge cases. Do full testing." Spec docs/specs/2026-10-16-boosted-swello-overhaul.md §2.6, §3.
 * Real: route handlers, Prisma on PostgreSQL, the sweeps. Simulated: Swello's HTTP only.
 *   scripts/qa/infra/createdb-lane.sh final_fbrefund
 *   QA_LANE=final_fbrefund scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=final_fbrefund scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/final-fbrefund.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, H, M, money, needsConfirmation, notices, params, request, row,
  schedules, seedPost, seedWorld, type SimCall, SwelloSim, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { accept, accountLabel, ledger } from "./helpers/boosted-money";
import { acceptFacebook, cleanupFacebookWorld, facebookOn, routeInstagram } from "./helpers/edge-fbbilling";
import { networkTimeout } from "./helpers/edge-cancel";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn(), crashFacebookRefund: 0, failConfirm: false }));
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
// The next `crashFacebookRefund` Facebook refunds die inside their transaction,
// after the ledger row is written, before commit.
vi.mock("@/lib/credits/refund", async (original) => {
  const real = await original<typeof import("@/lib/credits/refund")>();
  return { ...real, refundCreditsInTx: async (...args: Parameters<typeof real.refundCreditsInTx>) => {
    const result = await real.refundCreditsInTx(...args);
    if (fx.crashFacebookRefund > 0 && args[1].idempotencyKey.startsWith("swello:facebook-skip:")) { fx.crashFacebookRefund--; throw new Error("injected crash after the Facebook refund row"); }
    return result;
  } };
});
// The dispatcher's own receipt confirm fails once: the receipt stays pending
// for the GET pass (receipt reconciliation).
vi.mock("@/lib/swello/operation-journal", async (original) => {
  const real = await original<typeof import("@/lib/swello/operation-journal")>();
  return { ...real, confirmSwelloScheduleReceipt: (...args: Parameters<typeof real.confirmSwelloScheduleReceipt>) => {
    if (fx.failConfirm) { fx.failConfirm = false; return Promise.reject(new Error("injected receipt confirm failure")); }
    return real.confirmSwelloScheduleReceipt(...args);
  } };
});

import { DELETE as deletePost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as confirmPost } from "@/app/api/posts/[id]/swello/confirm/route";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { refundOwedFacebookCrossposts } from "@/lib/swello/remote-cancellation";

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
const facebookSkip = async (opId: string) => (await db.swelloOperation.findUniqueOrThrow({ where: { id: opId }, select: { facebookSkip: true } })).facebookSkip;
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
/** The one ledger row a skipped Facebook unit may ever make. */
const oneFacebookRefund = (opId: string) => [{ type: "REFUND", credits: UNIT, key: `swello:facebook-skip:${opId}`, memo: expect.stringContaining(accountLabel("INSTAGRAM")) }];

/** Swello commits the post exactly as a 200 would, then the reply is lost. */
const landsThenTimesOut = (word?: boolean) => (call: SimCall, s: SwelloSim) => {
  const post = s.commit(call.body!);
  if (word !== undefined) Object.assign(post, { facebook_crosspost: word });
  return networkTimeout();
};
/** A real 2xx that fails the dispatcher's receipt match (requested_for moved a
 * minute), saying facebook_crosspost false. Swello did write the post. */
const mismatchedSkip = async (call: SimCall, s: SwelloSim) => {
  const body = await accept(call, s).json();
  body.data.posts[0].requested_for = new Date(Date.parse(body.data.posts[0].requested_for) + M).toISOString();
  body.data.posts[0].facebook_crosspost = false;
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.crashFacebookRefund = 0; fx.failConfirm = false;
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

/** A never-sent Boosted post whose only target, Instagram, bills its Facebook cross-post (2 units). */
async function facebookPost(options: { only?: boolean } = { only: true }) {
  const w = world = await seedWorld(sim);
  fx.uid = w.uid;
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
  await facebookOn(w, pid, options);
  return { w, pid };
}
/** The real door: PATCH { scheduledAt } on a never-sent post sends it. */
const send = async (pid: string) => read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));

describe("a forced resend that timed out but landed: adopted later, its Facebook unit comes back once", () => {
  it("facebook_not_linked confirmed, reply lost: nothing at the confirm; the reconciliation tick adopts the post and refunds 0.5 once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), landsThenTimesOut());
    expect((await send(pid)).status).toBe(202);
    const op = await instagramOp(w, pid);
    expect(await read(await confirm(pid, op))).toEqual({ status: 200, body: { status: "UNKNOWN" } });
    expect(sim.scheduleCalls).toHaveLength(2);
    expect((await instagramOp(w, pid)).state).toBe("UNKNOWN");
    expect(await refunds(w, pid)).toEqual([]);

    travel(31 * M);
    await runSwelloReceiptReconciliation();
    const adopted = await instagramOp(w, pid);
    expect(adopted).toMatchObject({ state: "RECEIPT_PENDING", remotePostId: sim.posts[0].id, facebookSkip: "SETTLED" });
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    const told = await skipNotices(w);
    expect(told).toHaveLength(1);
    expect(`${told[0].title} ${told[0].body}`).not.toMatch(/swello/i);

    // Later ticks confirm the receipt and refund nothing more, and never resend.
    travel(6 * M);
    await runSwelloReceiptReconciliation();
    travel(6 * M);
    await runSwelloReceiptReconciliation();
    expect((await instagramOp(w, pid)).state).toBe("RECEIPT_CONFIRMED");
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await skipNotices(w)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(2);
  });

  it("the adopted feed row says facebook_crosspost true: the warning is outweighed, nothing is refunded", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), landsThenTimesOut(true));
    expect((await send(pid)).status).toBe(202);
    expect((await read(await confirm(pid, await instagramOp(w, pid)))).body).toEqual({ status: "UNKNOWN" });
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_PENDING", facebookSkip: null });
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });
    expect(await skipNotices(w)).toEqual([]);
  });

  it("a warning not about Facebook, reply lost, silent feed row: nothing is refunded", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("posts_too_close"), landsThenTimesOut());
    expect((await send(pid)).status).toBe(202);
    expect((await read(await confirm(pid, await instagramOp(w, pid)))).body).toEqual({ status: "UNKNOWN" });
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_PENDING", facebookSkip: null });
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });
  });

  it("the forced reply lands but its refund throws: the receipt stands, the next tick refunds once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, () => needsConfirmation("facebook_not_linked"), acceptFacebook(false));
    expect((await send(pid)).status).toBe(202);
    const op = await instagramOp(w, pid);
    fx.crashFacebookRefund = 1;
    expect((await read(await confirm(pid, op))).body).toEqual({ status: "RECEIPT_PENDING" });
    expect(fx.crashFacebookRefund).toBe(0);
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_CONFIRMED", facebookSkip: "OWED" });
    expect(await refunds(w, pid)).toEqual([]);
    await runSwelloReceiptReconciliation();
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await facebookSkip(op.id)).toBe("SETTLED");
    await runSwelloReceiptReconciliation();
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    expect(await skipNotices(w)).toHaveLength(1);
  });
});

describe("a 2xx whose receipt match fails: adopted later, its Facebook unit comes back once", () => {
  it("the dispatcher's match fails (UNKNOWN), the reply said facebook_crosspost false: owed, refunded when reconciliation adopts the post", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, mismatchedSkip);
    const saved = await send(pid);
    expect(saved.status, JSON.stringify(saved.body)).not.toBe(500);
    const op = await instagramOp(w, pid);
    expect(op).toMatchObject({ state: "UNKNOWN", remotePostId: null, facebookSkip: "OWED" });
    // Owed is not paid before a receipt holds: the sweep leaves it alone.
    expect(await refundOwedFacebookCrossposts()).toEqual({ checked: 0, refunded: 0 });
    expect(await refunds(w, pid)).toEqual([]);

    travel(31 * M);
    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_PENDING", remotePostId: sim.posts[0].id, facebookSkip: "SETTLED" });
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    travel(6 * M);
    await runSwelloReceiptReconciliation();
    expect((await instagramOp(w, pid)).state).toBe("RECEIPT_CONFIRMED");
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(sim.scheduleCalls).toHaveLength(1);
  });

  it("the mismatched reply names another post's reference: its facebook_crosspost false is not owed, and adopting the silent row refunds nothing", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, async (call, s) => {
      const body = await accept(call, s).json();
      body.data.posts[0].client_reference = "someone-elses-reference";
      body.data.posts[0].facebook_crosspost = false;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const saved = await send(pid);
    expect(saved.status, JSON.stringify(saved.body)).not.toBe(500);
    expect(await instagramOp(w, pid)).toMatchObject({ state: "UNKNOWN", remotePostId: null, facebookSkip: null });

    travel(31 * M);
    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_PENDING", remotePostId: sim.posts[0].id, facebookSkip: null });
    expect(await refunds(w, pid)).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 0 });
    expect(sim.scheduleCalls).toHaveLength(1);
  });

  it("the receipt confirm fails and the refund throws: the next tick confirms the receipt and refunds once; later ticks add nothing", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.failConfirm = true; fx.crashFacebookRefund = 1;
    expect((await send(pid)).status).toBe(200);
    expect(fx.failConfirm).toBe(false);
    expect(fx.crashFacebookRefund).toBe(0);
    const op = await instagramOp(w, pid);
    expect(op).toMatchObject({ state: "RECEIPT_PENDING", facebookSkip: "OWED" });
    expect(await refunds(w, pid)).toEqual([]);

    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_CONFIRMED", facebookSkip: "SETTLED" });
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    await runSwelloReceiptReconciliation();
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: UNIT });
    expect(await skipNotices(w)).toHaveLength(1);
  });

  it("the reply was silent, the confirm failed, the feed row says facebook_crosspost false: receipt reconciliation owes it and refunds once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(undefined));
    fx.failConfirm = true;
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    expect(op).toMatchObject({ state: "RECEIPT_PENDING", facebookSkip: null });
    expect(await refunds(w, pid)).toEqual([]);
    Object.assign(sim.posts[0], { facebook_crosspost: false });
    await runSwelloReceiptReconciliation();
    expect(await instagramOp(w, pid)).toMatchObject({ state: "RECEIPT_CONFIRMED", facebookSkip: "SETTLED" });
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
  });
});

describe("the owed refund: exactly once, and never on top of a refund that already returned it", () => {
  it("race: two sweeps at once (Promise.all) refund once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.crashFacebookRefund = 1;
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    expect(await facebookSkip(op.id)).toBe("OWED");
    const both = await Promise.all([refundOwedFacebookCrossposts(), refundOwedFacebookCrossposts()]);
    expect(both.map(result => result.refunded).sort()).toEqual([0, UNIT]);
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await skipNotices(w)).toHaveLength(1);
  });

  it("a refund that keeps throwing stays owed and is tried every tick until it lands, once", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.crashFacebookRefund = 3;
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    await runSwelloReceiptReconciliation();
    await runSwelloReceiptReconciliation();
    expect(fx.crashFacebookRefund).toBe(0);
    expect(await facebookSkip(op.id)).toBe("OWED");
    expect(await refunds(w, pid)).toEqual([]);
    await runSwelloReceiptReconciliation();
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await facebookSkip(op.id)).toBe("SETTLED");
  });

  it("the creator cancels before the retry: the cancel returns the whole share, the tick settles the owed unit with no second refund", async () => {
    const { w, pid } = await facebookPost();
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.crashFacebookRefund = 1;
    expect((await send(pid)).status).toBe(200);
    const op = await instagramOp(w, pid);
    expect(await facebookSkip(op.id)).toBe("OWED");
    const cancelled = await read(await del(pid));
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 2 * UNIT });
    await runSwelloReceiptReconciliation();
    expect(await facebookSkip(op.id)).toBe("SETTLED");
    expect(await money(w, pid)).toEqual({ charged: 2 * UNIT, refunded: 2 * UNIT });
    expect((await refunds(w, pid)).map(entry => entry.key)).toEqual([expect.stringMatching(/^swello:remote-cancel:/)]);
    expect(await skipNotices(w)).toEqual([]);
  });

  it("siblings: the owed Instagram unit is retried while TikTok and YouTube still hold their credits", async () => {
    const { w, pid } = await facebookPost({});
    routeInstagram(sim, w.accounts.INSTAGRAM.remote, acceptFacebook(false));
    fx.crashFacebookRefund = 1;
    expect((await send(pid)).status).toBe(200);
    expect(schedules((await row(pid)).swelloOperations).map(o => o.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });
    await runSwelloReceiptReconciliation();
    const op = await instagramOp(w, pid);
    expect(await refunds(w, pid)).toEqual(oneFacebookRefund(op.id));
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
  });
});
