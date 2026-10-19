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
import { assertQaDatabase, boostedSlot, cleanupWorld, H, M, money, notices, params, RAW_CODE, request, row, schedules, seedPost, seedWorld, swelloError, SwelloSim, UNIT, type World } from "./helpers/boosted-lifecycle";
import { accept, ledger } from "./helpers/boosted-money";

const fx = vi.hoisted(() => ({ uid: "" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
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

assertQaDatabase();

const SCHEDULE = /^\/v1\/schedule$/;
let sim: SwelloSim;
let world: World | null = null;
type Snap = { id: string; remote: number };

beforeEach(() => {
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
