/**
 * Snapchat + Instagram trial reels on Boosted posting, end to end on the QA
 * database (SPEC-boosted-snapchat-trialreel, owner 2026-10-18: "implament this
 * stuff for boosted", "dont stop until everythng is fully debugged and working").
 *
 * D2' Snapchat costs 0.5 like every platform (owner 2026-10-19, overruling
 *     D2's "free"): its share is 0.5, debited at authorization, refunded once
 *     when Swello refuses it or the creator cancels.
 * D5  A trial reel the account cannot post is refused before any send, for
 *     that Instagram target alone; never billed; the rest of the post goes.
 * D6  Swello's trial_reel_daily_cap / trial_reel_not_eligible fails ONLY that
 *     Instagram target, even when it is dispatched first: every sibling still
 *     sends, the refused share comes back once, one notice, and the post ends
 *     PARTIALLY_PUBLISHED when the siblings publish.
 *
 * Real: Prisma on PostgreSQL, authorization, dispatch, claim, status sync.
 * Simulated: Swello's HTTP only (helpers/boosted-lifecycle.ts).
 *   scripts/qa/infra/createdb-lane.sh <lane>
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/boosted-snapchat-trialreel.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, RAW_CODE, request, row, schedules, seedPost, seedWorld, swelloError, SwelloSim, UNIT, type World } from "./helpers/boosted-lifecycle";
import { accept, ledger } from "./helpers/boosted-money";

const fx = vi.hoisted(() => ({ uid: "", sessionUser: null as null | { id: string; adminRole: string } }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
// The real admin gate (lib/admin-auth.ts) runs; only the NextAuth session is supplied.
vi.mock("next-auth", async (original) => ({ ...(await original<typeof import("next-auth")>()), getServerSession: async () => (fx.sessionUser ? { user: fx.sessionUser } : null) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: vi.fn() }));

vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn(), getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { submitReadySwelloPost } from "@/lib/swello/ready-post";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "@/lib/swello/refusal-copy";
import { DELETE as deletePost } from "@/app/api/posts/[id]/route";
import { POST as adminSnapchatRefund } from "@/app/api/admin/posts/[id]/snapchat-refund/route";
import { resetBoostedLimitsCache } from "@/lib/swello/capabilities";
import { loadSwelloTargetDetails } from "@/lib/swello/target-schedule";

assertQaDatabase();

const SCHEDULE = /^\/v1\/schedule$/;
let sim: SwelloSim;
let world: World | null = null;
type Snap = { id: string; remote: number };

beforeEach(() => {
  resetBoostedLimitsCache();
  fx.sessionUser = null;
  sim = new SwelloSim();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.useRealTimers();
  expect(sim.unexpected).toEqual([]);
  if (world) {
    const rows = await db.creditLedgerEntry.findMany({ where: { userId: world.uid, type: "REFUND" }, select: { idempotencyKey: true } });
    expect(new Set(rows.map(r => r.idempotencyKey)).size).toBe(rows.length);
  }
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupWorld(world); await db.$disconnect(); });

/** The seeded world plus a Swello-mapped Snapchat account (Kent's @kenthustles shape). */
async function useWorld(trialReelEligible: boolean | null): Promise<World & { snap: Snap }> {
  const w = await seedWorld(sim);
  world = w;
  fx.uid = w.uid;
  const remote = w.accounts.YOUTUBE.remote + 10;
  const id = `${w.prefix}-snapchat`;
  const creatorMap = await db.swelloCreatorMapping.findFirstOrThrow({ where: { creatorUserId: w.uid } });
  await db.connectedAccount.create({ data: { id, userId: w.uid, campaignId: w.cid, platform: "SNAPCHAT", platformUserId: `partner:swello:${remote}`, providerAccountId: String(remote), provider: "PARTNER", username: "fixture_snapchat", accessToken: "" } });
  await db.swelloAccountMapping.create({ data: { creatorMappingId: creatorMap.id, connectedAccountId: id, remoteAccountId: remote, platform: "SNAPCHAT", schedulable: true, observedAt: new Date() } });
  sim.accounts.set(remote, { platform: "snapchat", username: "fixture_snapchat" });
  // cleanupWorld walks every account in `accounts`.
  (w.accounts as Record<string, { id: string; remote: number }>).SNAPCHAT = { id, remote };
  await db.swelloAccountMapping.update({ where: { connectedAccountId: w.accounts.INSTAGRAM.id }, data: { trialReelEligible } });
  return { ...w, snap: { id, remote } };
}

/** IG (trial reel, no Facebook) + TikTok + YouTube + Snapchat, ready to send. */
async function trialReelPost(w: World & { snap: Snap }, platforms: { snapchatOnly?: boolean } = {}) {
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: boostedSlot(5 * H), creatorRequireApproval: false });
  if (platforms.snapchatOnly) await db.postTarget.deleteMany({ where: { scheduledPostId: pid } });
  else await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: w.accounts.INSTAGRAM.id }, data: { swelloTrialReel: true, igFacebookCrosspost: false } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: w.snap.id, status: "SCHEDULED" } });
  return pid;
}
const target = (post: Awaited<ReturnType<typeof row>>, accountId: string) => post.targets.find(t => t.connectedAccountId === accountId)!;
const refusals = async (w: World) => (await notices(w.uid)).filter(n => n.type === "POST_FAILED");

describe("D6: Swello refuses the trial reel, dispatched FIRST", () => {
  it("only that Instagram target fails; TikTok, YouTube and Snapchat send and publish; one refund, one notice, PARTIALLY_PUBLISHED", async () => {
    const w = await useWorld(true);
    const pid = await trialReelPost(w);
    sim.once("POST", (call, s) => (call.body!.accounts as number[])[0] === w.accounts.INSTAGRAM.remote ? swelloError(400, "trial_reel_daily_cap") : accept(call, s), SCHEDULE);
    const result = await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });

    // The trial reel op is the group's first, and Swello saw it first.
    expect((sim.scheduleCalls[0].body!.accounts as number[])[0]).toBe(w.accounts.INSTAGRAM.remote);
    expect(sim.scheduleCalls[0].body).toMatchObject({ trial_reel: true, facebook_crosspost: false });
    for (const call of sim.scheduleCalls.slice(1)) expect(call.body).not.toHaveProperty("trial_reel");
    expect(sim.scheduleCalls.map(c => (c.body!.accounts as number[])[0]).sort()).toEqual([w.accounts.INSTAGRAM.remote, w.accounts.TIKTOK.remote, w.accounts.YOUTUBE.remote, w.snap.remote].sort());
    expect(result).toMatchObject({ status: "REFUSED", reason: "TRIAL_REEL_DAILY_CAP" });

    let after = await row(pid);
    const ops = schedules(after.swelloOperations);
    const igOp = ops.find(op => op.remoteAccountId === w.accounts.INSTAGRAM.remote)!;
    expect(ops.map(op => op.id).sort()[0]).toBe(igOp.id);
    expect(igOp).toMatchObject({ state: "REFUSED", refusalCode: "TRIAL_REEL_DAILY_CAP" });
    expect(ops.filter(op => op !== igOp).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(ops.some(op => op.refusalCode === "SIBLING_REFUSED")).toBe(false);
    expect(target(after, w.accounts.INSTAGRAM.id).status).toBe("FAILED");
    expect(after.status).toBe("SCHEDULED");

    // Money: IG 0.5 + TikTok 0.5 + YouTube 0.5 + Snapchat 0.5 charged once; the
    // refused Instagram share back once, under its share key.
    expect(await ledger(w.uid, pid)).toEqual([
      expect.objectContaining({ type: "DEBIT", credits: 4 * UNIT }),
      expect.objectContaining({ type: "REFUND", credits: UNIT, key: `swello:share:${igOp.id}` }),
    ]);
    const told = await refusals(w);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Part of your Boosted post was not scheduled", dedupeKey: `swello-refused:${pid}:r1` });
    expect(told[0].body).toContain(swelloRefusalCopy("TRIAL_REEL_DAILY_CAP"));
    expect(told[0].body).not.toMatch(RAW_CODE);

    // The siblings publish: the post rolls up PARTIALLY_PUBLISHED.
    const postedAt = new Date(Date.now() - 5 * M).toISOString();
    for (const post of sim.posts) Object.assign(post, { status: "posted", posted_at: postedAt, url: post.platform === "snapchat" ? "https://www.snapchat.com/spotlight/SyntheticSpot1?share_id=x" : post.platform === "youtube" ? "https://www.youtube.com/shorts/abcdefghijk" : null });
    // Kent's six queued Snapchat rows (live 2026-10-19) sit in the same feed.
    for (const n of [61, 62, 63, 64, 65, 66]) sim.foreign.push({ object: "post", id: `snapchat_${n}`, platform: "snapchat", account: "kenthustles", account_id: 747, content_id: 19626 + n, status: "queued", scheduled_for: new Date().toISOString(), requested_for: new Date().toISOString(), caption: "not ours", url: null, posted_at: null, stats: null, failure_reason: null });
    const writes = sim.writes.length;
    await syncSwelloPostStatuses();
    after = await row(pid);
    expect(after.status).toBe("PARTIALLY_PUBLISHED");
    expect(after.targets.map(t => [t.connectedAccountId, t.status]).sort()).toEqual([
      [w.accounts.INSTAGRAM.id, "FAILED"], [w.accounts.TIKTOK.id, "PUBLISHED"], [w.accounts.YOUTUBE.id, "PUBLISHED"], [w.snap.id, "PUBLISHED"],
    ].sort());
    const snapOp = schedules(after.swelloOperations).find(op => op.remoteAccountId === w.snap.remote)!;
    expect(snapOp).toMatchObject({ remoteStatus: "posted", remoteUrl: "https://www.snapchat.com/spotlight/SyntheticSpot1" });
    expect(sim.writes).toHaveLength(writes);
    const live = (await notices(w.uid)).filter(n => n.type === "POST_PUBLISHED");
    expect(live.find(n => n.title === "Your Boosted post is live on Snapchat")?.body).toBe("Your Boosted post went out on Snapchat. Snapchat may limit reach on some videos, so it may not show on the page.");
    expect(live.find(n => n.title === "Your Boosted post is live on TikTok")?.body).toBe("Your Boosted post went out on TikTok.");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(await refusals(w)).toHaveLength(1);
  });
});

describe("D5: the account cannot post trial reels", () => {
  it("refused before any send and never billed; the other three still send", async () => {
    const w = await useWorld(false);
    const pid = await trialReelPost(w);
    const result = await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    expect(sim.scheduleCalls.map(c => (c.body!.accounts as number[])[0]).sort()).toEqual([w.accounts.TIKTOK.remote, w.accounts.YOUTUBE.remote, w.snap.remote].sort());
    expect(result).toMatchObject({ status: "REFUSED", reason: "TRIAL_REEL_NOT_ELIGIBLE", message: `Boosted posting: ${swelloRefusalCopyNoCredits("TRIAL_REEL_NOT_ELIGIBLE")}` });
    const after = await row(pid);
    const ops = schedules(after.swelloOperations);
    const igOp = ops.find(op => op.remoteAccountId === w.accounts.INSTAGRAM.remote)!;
    expect(igOp).toMatchObject({ state: "REFUSED", refusalCode: "TRIAL_REEL_NOT_ELIGIBLE", firstAttemptAt: null });
    expect(ops.filter(op => op !== igOp).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(target(after, w.accounts.INSTAGRAM.id).status).toBe("FAILED");
    // TikTok + YouTube + Snapchat: Instagram priced 0. No refund row.
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: 3 * UNIT })]);
    const told = await refusals(w);
    expect(told).toHaveLength(1);
    // Never charged, so it never says the credits came back (AUTH-NOTICE).
    expect(told[0].body).toContain(swelloRefusalCopyNoCredits("TRIAL_REEL_NOT_ELIGIBLE"));
    expect(told[0].body).not.toMatch(/credit/i);
  });
});

describe("Snapchat costs 0.5 credits (owner 2026-10-19)", () => {
  it("a Snapchat-only post debits 0.5 at authorization; Swello's refusal refunds that 0.5 exactly once", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    sim.once("POST", () => swelloError(400, "video_unreachable"), SCHEDULE);
    const result = await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    expect(result).toMatchObject({ status: "REFUSED", reason: "VIDEO_UNREACHABLE" });
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(sim.scheduleCalls[0].body).toEqual(expect.objectContaining({ accounts: [w.snap.remote] }));
    const after = await row(pid);
    const [op] = schedules(after.swelloOperations);
    expect(op.authorizationSnapshot).toMatchObject({ credit: { required: UNIT, billing: { targetCredits: { [op.accountMappingId]: UNIT } } } });
    expect(after.status).toBe("FAILED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    // A second pass settles nothing again: still one refund.
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid }).catch(() => undefined);
    await syncSwelloPostStatuses();
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect((await ledger(w.uid, pid)).filter(e => e.type === "REFUND")).toHaveLength(1);
    expect(await refusals(w)).toHaveLength(1);
  });

  it("a Snapchat-only post that Swello accepts is RECEIPT_CONFIRMED with one 0.5 debit", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    expect(await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid })).toMatchObject({ status: "RECEIPT_PENDING" });
    expect(schedules((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED"]);
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: UNIT })]);
  });

  it("the creator cancels an accepted Snapchat-only post: its 0.5 comes back exactly once", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    const res = await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
    await syncSwelloPostStatuses();
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
// Owner 2026-10-19: "if the post doesnt land on snaphcat refund the credits to
// the person". Live the same day: all six Snapchat posts in Swello's feed sat
// "queued", late: true, 1-3 days past scheduled_for, never marked failed.
const NOT_LANDED = "Snapchat didn't post this one. The credits for it are back.";
/** Move Date only (Prisma's timers stay real). */
const travelTo = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(ms); };
const snapPost = () => sim.posts.find(post => post.platform === "snapchat")!;
const snapOp = async (pid: string, w: World & { snap: Snap }) => schedules((await row(pid)).swelloOperations).find(op => op.remoteAccountId === w.snap.remote)!;
const failedNotices = async (w: World) => (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
const asAdmin = (w: World) => { fx.sessionUser = { id: w.admin, adminRole: "ADMIN" }; };
const refundAsAdmin = async (pid: string, targetId: string) => { const res = await adminSnapchatRefund(request(`/api/admin/posts/${pid}/snapchat-refund`, "POST", { targetId }), params({ id: pid })); return { status: res.status, body: await res.json() as Record<string, unknown> }; };

/** IG + TikTok + YouTube + Snapchat, all accepted by Swello and queued. */
async function sentPost(w: World & { snap: Snap }) {
  const pid = await trialReelPost(w);
  expect(await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid })).toMatchObject({ status: "RECEIPT_PENDING" });
  expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });
  return pid;
}
const staleAt = (hours = 24) => Date.parse(snapPost().scheduled_for) + hours * H + 5 * M;

describe("R1: Swello reports the Snapchat target failed or cancelled", () => {
  it.each([["failed", "stale"], ["cancelled", null]] as const)("%s (%s): its 0.5 comes back exactly once, siblings untouched", async (status, reason) => {
    const w = await useWorld(true);
    const pid = await sentPost(w);
    Object.assign(snapPost(), { status, failure_reason: reason });
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    let after = await row(pid);
    expect(target(after, w.snap.id).status).toBe("FAILED");
    for (const id of [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id]) expect(target(after, id).status).toBe("SCHEDULED");
    const op = await snapOp(pid, w);
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: 4 * UNIT }), expect.objectContaining({ type: "REFUND", credits: UNIT, key: `swello:share:${op.id}` })]);
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    after = await row(pid);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(await failedNotices(w)).toHaveLength(1);
    // Our own stale rule never fires on a row Swello already settled.
    travelTo(staleAt(30));
    await syncSwelloPostStatuses();
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(sim.deleteCalls).toEqual([]);
  });
});

describe("R2: a Snapchat target still not out 24h after its time is settled NOT LANDED", () => {
  it("+23h untouched; +24h FAILED with the copy, one 0.5 refund, one notice, a DELETE; siblings stay; a second run pays nothing", async () => {
    const w = await useWorld(true);
    const pid = await sentPost(w);
    const op = await snapOp(pid, w);
    travelTo(staleAt(23));
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("SCHEDULED");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });

    travelTo(staleAt(24));
    await syncSwelloPostStatuses();
    let after = await row(pid);
    expect(target(after, w.snap.id).status).toBe("FAILED");
    // Every non-Snapchat target is just as late and untouched.
    for (const id of [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id]) expect(target(after, id).status).toBe("SCHEDULED");
    expect(after.status).toBe("SCHEDULED");
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: 4 * UNIT }), expect.objectContaining({ type: "REFUND", credits: UNIT, key: `swello:share:${op.id}` })]);
    const told = await failedNotices(w);
    expect(told).toEqual([expect.objectContaining({ title: "Your Boosted post did not go out on Snapchat", body: NOT_LANDED, dedupeKey: `swello-failed:${op.id}` })]);
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect((await logs(pid)).map(l => l.message)).toContain(NOT_LANDED);
    // Best-effort cancel of the Snapchat content only.
    expect(sim.deleteCalls.map(call => call.path)).toEqual([`/v1/schedule/${snapPost().content_id}`]);
    expect(snapPost().status).toBe("cancelled");
    expect((await logs(pid)).some(l => /taken off the posting partner's schedule/.test(l.message))).toBe(true);
    // The post page carries the sentence and the refund for this target.
    const detail = (await loadSwelloTargetDetails([{ id: pid, userId: w.uid, campaignId: w.cid, publishTransport: after.publishTransport }])).get(pid)!.get(w.snap.id)!;
    expect(detail).toMatchObject({ providerNote: NOT_LANDED, shareRefunded: true });
    expect((await loadSwelloTargetDetails([{ id: pid, userId: w.uid, campaignId: w.cid, publishTransport: after.publishTransport }])).get(pid)!.get(w.accounts.TIKTOK.id)).not.toHaveProperty("providerNote");

    // Run twice (and once more after Swello's own "cancelled" echo): no double refund.
    for (let i = 0; i < 2; i++) { travelTo(Date.now() + 2 * M); await syncSwelloPostStatuses(); }
    after = await row(pid);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(await failedNotices(w)).toHaveLength(1);
    expect(sim.deleteCalls).toHaveLength(1);
    expect((await snapOp(pid, w)).refusalCode).toBe("SNAPCHAT_NOT_LANDED");
  });

  it("Swello's live stale_after_hours wins over 24: at +25h of a 48h window nothing settles", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    travelTo(staleAt(25));
    sim.once("GET", () => new Response(JSON.stringify({ data: { limits: { spacing_warning_hours: 6, min_lead_hours: 2, max_days_out: 120, posting_window_et: { open: "08:00", close: "02:00" }, timezone: "America/New_York", stale_after_hours: 48 } } }), { status: 200, headers: { "content-type": "application/json" } }), /^\/v1\/capabilities$/);
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("SCHEDULED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    expect(sim.calls.some(call => call.path === "/v1/capabilities")).toBe(true);
  });

  it("a locked cancel (423) is logged and still refunds; if Swello then posts it, it is PUBLISHED, still refunded, never re-charged", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    sim.once("DELETE", () => swelloError(423, "locked"), /^\/v1\/schedule\/\d+$/);
    travelTo(staleAt());
    await syncSwelloPostStatuses();
    let after = await row(pid);
    expect(target(after, w.snap.id).status).toBe("FAILED");
    expect(after.status).toBe("FAILED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect(sim.deleteCalls).toHaveLength(1);
    expect(snapPost().status).toBe("queued");
    expect(await logs(pid)).toContainEqual(expect.objectContaining({ level: "WARN", message: expect.stringContaining("could not be taken off the posting partner's schedule (it is locked)") }));
    expect(await failedNotices(w)).toHaveLength(1);

    // Swello posts it anyway.
    Object.assign(snapPost(), { status: "posted", posted_at: new Date(Date.now() - M).toISOString(), url: "https://www.snapchat.com/spotlight/SyntheticSpot2" });
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    after = await row(pid);
    expect(target(after, w.snap.id).status).toBe("PUBLISHED");
    expect(after.status).toBe("PUBLISHED");
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: UNIT }), expect.objectContaining({ type: "REFUND", credits: UNIT })]);
    expect(await logs(pid)).toContainEqual(expect.objectContaining({ level: "WARN", message: expect.stringContaining("went out after all, after its credits were returned. They stay returned.") }));
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect(sim.deleteCalls).toHaveLength(1);
  });

  it("a Snapchat target posted in time is untouched, however late the sync runs", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    travelTo(Date.parse(snapPost().scheduled_for) + 10 * M);
    Object.assign(snapPost(), { status: "posted", posted_at: new Date(Date.now() - 5 * M).toISOString() });
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("PUBLISHED");
    travelTo(staleAt(30));
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("PUBLISHED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    expect(sim.deleteCalls).toEqual([]);
    expect(await failedNotices(w)).toEqual([]);
  });
});

describe("R3: an admin refunds a Snapchat target's credits (limited reach)", () => {
  it("posted but hidden: the admin refunds 0.5 once; statuses stay; the log names the admin", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    Object.assign(snapPost(), { status: "posted", posted_at: new Date(Date.now() - M).toISOString() });
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    const snapTarget = target(await row(pid), w.snap.id);
    expect(snapTarget.status).toBe("PUBLISHED");
    asAdmin(w);
    expect(await refundAsAdmin(pid, snapTarget.id)).toEqual({ status: 200, body: { status: "REFUNDED", credits: UNIT } });
    const after = await row(pid);
    expect(after.status).toBe("PUBLISHED");
    expect(target(after, w.snap.id).status).toBe("PUBLISHED");
    const op = await snapOp(pid, w);
    expect(await ledger(w.uid, pid)).toEqual([expect.objectContaining({ type: "DEBIT", credits: UNIT }), expect.objectContaining({ type: "REFUND", credits: UNIT, key: `swello:share:${op.id}` })]);
    expect(await logs(pid)).toContainEqual(expect.objectContaining({ message: `Boosted posting: Ripple support (admin ${w.admin}) returned the ${UNIT} credits for @fixture_snapchat on Snapchat.` }));
    expect(await refundAsAdmin(pid, snapTarget.id)).toEqual({ status: 200, body: { status: "ALREADY_REFUNDED", credits: 0 } });
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect((await loadSwelloTargetDetails([{ id: pid, userId: w.uid, campaignId: w.cid, publishTransport: after.publishTransport }])).get(pid)!.get(w.snap.id)).toMatchObject({ shareRefunded: true, providerNote: null });
  });

  it("R2 then admin: the admin's refund pays nothing", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    travelTo(staleAt());
    await syncSwelloPostStatuses();
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    asAdmin(w);
    expect(await refundAsAdmin(pid, target(await row(pid), w.snap.id).id)).toEqual({ status: 200, body: { status: "ALREADY_REFUNDED", credits: 0 } });
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
  });

  it("a Snapchat target not posted yet is refused (NOT_POSTED) and nothing moves; R2 later refunds it once", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    asAdmin(w);
    expect(await refundAsAdmin(pid, target(await row(pid), w.snap.id).id)).toMatchObject({ status: 409, body: { code: "NOT_POSTED" } });
    expect(target(await row(pid), w.snap.id).status).toBe("SCHEDULED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: 0 });
    travelTo(staleAt());
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("FAILED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
    expect(await failedNotices(w)).toEqual([expect.objectContaining({ body: NOT_LANDED })]);
  });

  it("a non-admin is forbidden and nothing moves; a non-Snapchat target is refused", async () => {
    const w = await useWorld(true);
    const pid = await sentPost(w);
    const snapTarget = target(await row(pid), w.snap.id);
    fx.sessionUser = { id: w.uid, adminRole: "USER" };
    expect((await refundAsAdmin(pid, snapTarget.id)).status).toBe(403);
    fx.sessionUser = null;
    expect((await refundAsAdmin(pid, snapTarget.id)).status).toBe(401);
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });
    asAdmin(w);
    expect(await refundAsAdmin(pid, target(await row(pid), w.accounts.TIKTOK.id).id)).toMatchObject({ status: 400, body: { code: "NOT_SNAPCHAT" } });
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 0 });
  });
});

// Review 2026-10-19 (F1/F2): a share returned on a schedule still live at Swello
// (admin limited-reach refund, or R2 whose DELETE met the lock) must not read
// as funding drift, or the creator can never cancel the rest of the post.
describe("a returned Snapchat share never blocks cancelling the siblings", () => {
  const deleteAs = async (pid: string) => { const res = await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })); return { status: res.status, body: await res.clone().text() }; };
  const siblings = (w: World & { snap: Snap }) => [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id];

  it("F1: admin refunds the posted Snapchat share, then the creator cancels IG/TikTok/YouTube: 200, each share back once, 2 of 2 returned", async () => {
    const w = await useWorld(true);
    const pid = await sentPost(w);
    Object.assign(snapPost(), { status: "posted", posted_at: new Date(Date.now() - M).toISOString() });
    travelTo(Date.now() + 2 * M);
    await syncSwelloPostStatuses();
    const snapTarget = target(await row(pid), w.snap.id);
    expect(snapTarget.status).toBe("PUBLISHED");
    asAdmin(w);
    expect((await refundAsAdmin(pid, snapTarget.id)).body).toEqual({ status: "REFUNDED", credits: UNIT });
    const res = await deleteAs(pid);
    // The posted Snapchat target cannot be taken off (the usual partial answer);
    // before the fix this was 409 SWELLO_CANCEL_FUNDING_CHANGED with nothing back.
    expect(JSON.parse(res.body), res.body).toMatchObject({ code: "SWELLO_CANCEL_PARTIAL", cancelledCount: 3 });
    const after = await row(pid);
    for (const id of siblings(w)) expect(target(after, id).status).toBe("CANCELLED");
    expect(target(after, w.snap.id).status).toBe("PUBLISHED");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 4 * UNIT });
    expect(schedules(after.swelloOperations).length).toBe(4);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL" && op.state !== "CANCEL_CONFIRMED" && op.remoteAccountId !== w.snap.remote)).toEqual([]);
  });

  it("F2: R2 settles Snapchat while its DELETE is locked (423), then the creator cancels the rest: 200, nothing paid twice", async () => {
    const w = await useWorld(true);
    const pid = await sentPost(w);
    sim.once("DELETE", () => swelloError(423, "locked"), /^\/v1\/schedule\/\d+$/);
    travelTo(staleAt());
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("FAILED");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: UNIT });
    expect(snapPost().status).toBe("queued");
    const res = await deleteAs(pid);
    expect(res.status, res.body).toBe(200);
    const after = await row(pid);
    for (const id of siblings(w)) expect(target(after, id).status).toBe("CANCELLED");
    // The creator cancelled the whole post: its DELETE now took Snapchat off too.
    expect(target(after, w.snap.id).status).toBe("CANCELLED");
    expect(after.status).toBe("CANCELLED");
    expect(await money(w, pid)).toEqual({ charged: 4 * UNIT, refunded: 4 * UNIT });
    // Settled not landed and still queued at Swello: a dead schedule, so a
    // later edit or reschedule leaves it off the post.
    const { isDeadSwelloSchedule } = await import("@/lib/swello/errors");
    const op = await snapOp(pid, w);
    expect(op).toMatchObject({ refusalCode: "SNAPCHAT_NOT_LANDED" });
    expect(isDeadSwelloSchedule({ ...op, remoteStatus: "queued" }, [])).toBe(true);
    expect(isDeadSwelloSchedule({ ...op, remoteStatus: "posted" }, [])).toBe(false);
  });
});

describe("F3/F4: the not-landed sentence matches the money, and a feed row without scheduled_for still settles", () => {
  it("an exempt (unfunded) Snapchat post is settled with 'Nothing was charged', never 'the credits are back'", async () => {
    const w = await useWorld(null);
    await db.user.update({ where: { id: w.uid }, data: { adminRole: "ADMIN" } });
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    expect(await money(w, pid)).toEqual({ charged: 0, refunded: 0 });
    travelTo(staleAt());
    await syncSwelloPostStatuses();
    const after = await row(pid);
    expect(target(after, w.snap.id).status).toBe("FAILED");
    const uncharged = "Snapchat didn't post this one. Nothing was charged for it.";
    expect(await failedNotices(w)).toEqual([expect.objectContaining({ body: uncharged })]);
    const messages = (await logs(pid)).map(l => l.message);
    expect(messages).toContain(uncharged);
    expect(messages).not.toContain(NOT_LANDED);
    expect((await loadSwelloTargetDetails([{ id: pid, userId: w.uid, campaignId: w.cid, publishTransport: after.publishTransport }])).get(pid)!.get(w.snap.id)).toMatchObject({ providerNote: "Snapchat didn't post this one.", shareRefunded: false });
  });

  it("Swello's row carries no scheduled_for: Ripple's time + 24h still settles it", async () => {
    const w = await useWorld(null);
    const pid = await trialReelPost(w, { snapchatOnly: true });
    await submitReadySwelloPost({ userId: w.uid, scheduledPostId: pid });
    const at = (await row(pid)).scheduledAt!.getTime();
    delete (snapPost() as { scheduled_for?: string }).scheduled_for;
    travelTo(at + 24 * H + 5 * M);
    await syncSwelloPostStatuses();
    expect(target(await row(pid), w.snap.id).status).toBe("FAILED");
    expect(await money(w, pid)).toEqual({ charged: UNIT, refunded: UNIT });
  });
});
