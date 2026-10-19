/**
 * A boosted UGC deal whose plan stops covering it, end to end on the QA database.
 *
 * Owner, 2026-10-19, to a creator asking if a lapsed Pro loses the boosted deal:
 * "naw it'll just be there but u cant post more vids unless u switch it back to
 * normal campaign".
 *
 *   (1) the deal stays BOOSTED with its accounts, posts and history;
 *   (2) no new Boosted post goes out on it, at any door;
 *   (3) the creator can switch it to normal posting, then posts normally;
 *   (4) the block says why and offers both ways out.
 * And when the plan comes back, the deal works again with no action.
 *
 * Real: route handlers, the daily charge sweep, the Swello send path, Prisma on
 * PostgreSQL. Simulated: Swello's HTTP (helpers/boosted-lifecycle.ts).
 *
 *   scripts/qa/infra/createdb-lane.sh plan_lapse
 *   QA_LANE=plan_lapse scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/boosted-plan-lapse.db.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, heldSlot, params, request, seedPost, seedWorld, SwelloSim, type World,
} from "./helpers/boosted-lifecycle";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
// The creator is not an admin: the boost route's admin gate answers 403.
vi.mock("@/lib/admin-auth", async (original) => ({ ...(await original<typeof import("@/lib/admin-auth")>()), requireAdmin: async () => ({ error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }) }));
vi.mock("@/lib/rate-limit", async (original) => ({ ...(await original<typeof import("@/lib/rate-limit")>()), checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { POST as createPost } from "@/app/api/posts/route";
import { PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { POST as batchPlan } from "@/app/api/posts/batch-plan/route";
import { DELETE as switchToNormal, GET as boostPreview } from "@/app/api/campaigns/[id]/boost/route";
import { GET as listCampaigns } from "@/app/api/campaigns/route";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import { BOOSTED_DEAL_UNCOVERED_MESSAGE } from "@/lib/plan/boosted-campaigns";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;
const read = async (res: Response) => {
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
};
const setPlan = (uid: string, plan: "PRO" | "LITE" | "MAX") => db.user.update({ where: { id: uid }, data: { plan } });
const fulfilment = async (cid: string) => (await db.campaign.findUniqueOrThrow({ where: { id: cid }, select: { fulfilment: true } })).fulfilment;
async function useWorld(plan: "PRO" | "LITE" = "PRO") {
  world = await seedWorld(sim);
  fx.uid = world.uid;
  await setPlan(world.uid, plan);
  await db.campaign.update({ where: { id: world.cid }, data: { boostedAt: new Date(Date.now() - 30 * 24 * H) } });
  return world;
}
async function boostedSave(w: World, at = boostedSlot(26 * H)) {
  const vid = `${w.prefix}-v-${randomUUID().slice(0, 6)}`;
  const video = await db.video.create({ data: { id: vid, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/${vid}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  return read(await createPost(request("/api/posts", "POST", {
    videoId: video.id, description: "Boosted after a plan change", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval: false,
    accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
    tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
    youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
  })));
}

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  await cleanupWorld(world);
  world = null;
});

describe("PRO → LITE with one boosted UGC deal", () => {
  it("(1) the sweep keeps the deal BOOSTED, with its accounts and history, and charges nothing", async () => {
    const w = await useWorld("LITE");
    const held = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: boostedSlot(30 * H) });

    await runBoostedCampaignCharges();

    // RED BEFORE 2026-10-19: fulfilment NORMAL and boostedAt null.
    expect(await fulfilment(w.cid)).toBe("BOOSTED");
    expect((await db.campaign.findUniqueOrThrow({ where: { id: w.cid } })).boostedAt).not.toBeNull();
    expect(await db.connectedAccount.count({ where: { campaignId: w.cid } })).toBe(3);
    expect(await db.scheduledPost.count({ where: { id: held.pid } })).toBe(1);
    const notices = await db.notification.findMany({ where: { userId: w.uid, type: "BOOSTED_CAMPAIGN_SUSPENDED" } });
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain(BOOSTED_DEAL_UNCOVERED_MESSAGE);
  });

  it("(2)+(4) every door refuses a NEW Boosted post with the one sentence, and nothing reaches Swello", async () => {
    const w = await useWorld("LITE");

    // Composer / planner create: refused BEFORE any write.
    const before = await db.scheduledPost.count({ where: { userId: w.uid } });
    const created = await boostedSave(w);
    expect(created.status).toBe(403);
    expect(created.body).toMatchObject({ error: BOOSTED_DEAL_UNCOVERED_MESSAGE, code: "BOOSTED_DEAL_UNCOVERED", upgradeRequired: true, switchToNormalHref: `/campaigns/${w.cid}` });
    expect(await db.scheduledPost.count({ where: { userId: w.uid } })).toBe(before);

    // Planner reschedule of a saved, never-sent Boosted post.
    const pending = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: boostedSlot(30 * H) });
    const moved = await read(await patchPost(request(`/api/posts/${pending.pid}`, "PATCH", { scheduledAt: boostedSlot(50 * H).toISOString() }), params({ id: pending.pid })));
    expect(moved.status).toBe(403);
    expect(moved.body.error).toBe(BOOSTED_DEAL_UNCOVERED_MESSAGE);

    // Batch plan.
    const batch = await read(await batchPlan(request("/api/posts/batch-plan", "POST", {
      batchRunId: randomUUID(), campaignId: w.cid,
      items: [{ ref: "row-1", description: "Batch row", scheduledAt: boostedSlot(26 * H).toISOString(), premiumRail: true }],
    })));
    expect(batch.status).toBe(403);
    expect(batch.body.error).toBe(BOOSTED_DEAL_UNCOVERED_MESSAGE);

    // Approval of a held Boosted post.
    const heldPost = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: heldSlot() });
    const approved = await read(await selfApprove(request(`/api/posts/${heldPost.pid}/self-approve`, "POST"), params({ id: heldPost.pid })));
    expect(approved.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(approved.body)).toContain(BOOSTED_DEAL_UNCOVERED_MESSAGE);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: heldPost.pid } })).status).toBe("PENDING_APPROVAL");

    // The send path (Drive retry, the same choke point the dispatcher uses).
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.scheduleCalls).toEqual([]);
  });

  it("(3) the creator switches the deal to normal posting, and can then post normally", async () => {
    const w = await useWorld("LITE");
    const own = await db.connectedAccount.create({ data: { id: `${w.prefix}-own-ig`, userId: w.uid, campaignId: w.cid, platform: "INSTAGRAM", platformUserId: `${w.prefix}-own-ig`, username: "own_ig", accessToken: "synthetic-token", provider: "POSTFORME", providerAccountId: `${w.prefix}-pfm` } });

    const preview = await read(await boostPreview(request(`/api/campaigns/${w.cid}/boost`, "GET"), params({ id: w.cid })));
    expect(preview.body).toMatchObject({ boosted: true, boostedPostingCovered: false });

    const switched = await read(await switchToNormal(request(`/api/campaigns/${w.cid}/boost`, "DELETE"), params({ id: w.cid })));
    // RED BEFORE 2026-10-19: 403 ADMIN_ONLY.
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    expect(await fulfilment(w.cid)).toBe("NORMAL");
    // Partner-run accounts leave the deal; the creator's own account stays.
    expect((await db.connectedAccount.findMany({ where: { campaignId: w.cid }, select: { id: true } })).map(a => a.id)).toEqual([own.id]);

    const video = await db.video.create({ data: { id: `${w.prefix}-normal-video`, userId: w.uid, filename: "normal.mp4", storagePath: `${w.prefix}/normal.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const normal = await read(await createPost(request("/api/posts", "POST", {
      videoId: video.id, description: "Normal posting on LITE", scheduledAt: new Date(Date.now() + 2 * H).toISOString(), campaignId: w.cid, accountIds: [own.id], premiumRail: false,
    })));
    expect(normal.status, JSON.stringify(normal.body)).toBe(201);
    expect(sim.scheduleCalls).toEqual([]);
  });
});

describe("the plan comes back", () => {
  it("LITE → PRO: the same deal is covered again with no action, and a Boosted post goes to Swello", async () => {
    const w = await useWorld("LITE");
    await runBoostedCampaignCharges();
    expect((await boostedSave(w)).status).toBe(403);

    await setPlan(w.uid, "PRO");
    const list = await read(await listCampaigns(request("/api/campaigns", "GET")));
    const deal = (list.body as unknown as Array<{ id: string; boostedPostingCovered: boolean | null }>).find(c => c.id === w.cid);
    expect(deal?.boostedPostingCovered).toBe(true);

    const res = await boostedSave(w);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await fulfilment(w.cid)).toBe("BOOSTED");
    expect(sim.scheduleCalls.length).toBeGreaterThan(0);
  });

  it("a covered deal stays one-way: the creator cannot switch it to normal", async () => {
    const w = await useWorld("PRO");
    const res = await read(await switchToNormal(request(`/api/campaigns/${w.cid}/boost`, "DELETE"), params({ id: w.cid })));
    expect(res.status).toBe(403);
    expect(await fulfilment(w.cid)).toBe("BOOSTED");
  });
});
