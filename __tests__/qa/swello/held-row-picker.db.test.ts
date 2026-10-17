/**
 * The planner row's change-time floor agrees with the server, on the QA
 * database (#1802 gap). The row sends PATCH { scheduledAt } and nothing else.
 * PATCH answers 400 BOOSTED_HELD_MIN_LEAD_TIME under 4h10m whenever that save
 * leaves the post held: held already, or a FAILED post it RE-HOLDS (the
 * never-sent reschedule, the legacy FAILED re-queue, a dead Swello group).
 * For every shape here the row's floor (`inlineRescheduleMinLeadMinutes`, fed
 * the row and campaign as the board loads them) must say "held" exactly when
 * the server refuses 3h30m with that code.
 *
 * Real: the PATCH handler, Prisma on PostgreSQL. Simulated: Swello's HTTP only.
 *
 *   scripts/qa/infra/createdb-lane.sh final_heldrowpicker
 *   QA_LANE=final_heldrowpicker scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=final_heldrowpicker scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/held-row-picker.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { assertQaDatabase, boostedSlot, cleanupWorld, H, M, params, request, seedPost, seedWorld, swelloError, SwelloSim, type World } from "./helpers/boosted-lifecycle";

const fx = vi.hoisted(() => ({ uid: "", brand: "", queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/brand-auth", async (original) => ({ ...(await original<typeof import("@/lib/brand-auth")>()), requireBrandSession: async () => ({ userId: fx.brand, brandId: fx.brand, teamRole: "OWNER", error: null }) }));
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
import { inlineRescheduleMinLeadMinutes } from "@/lib/planner/inline-reschedule";
import { HELD_BOOSTED_MIN_LEAD_MINUTES } from "@/lib/scheduling/lead-time";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
function soonInWindow(lead: number): Date {
  const gap = boostedSlot(lead).getTime() - Date.now();
  if (gap > lead + 5 * M) travel(gap - lead);
  return boostedSlot(lead);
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
  expect(sim.unexpected).toEqual([]);
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupWorld(world); await db.$disconnect(); });

async function useWorld(options: { brand?: boolean } = {}) {
  world = await seedWorld(sim, options);
  fx.uid = world.uid; fx.brand = world.brand ?? "";
  return world;
}

/** What the row's calendar would say, from the row and campaign as the board loads them. */
async function pickerSaysHeld(pid: string): Promise<boolean> {
  const post = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, select: { status: true, premiumRail: true, campaignId: true, creatorRequireApproval: true } });
  const campaign = post.campaignId
    ? await db.campaign.findUniqueOrThrow({ where: { id: post.campaignId }, select: { id: true, brandId: true, requireApproval: true, approvalMode: true, brand: { select: { orgType: true } } } })
    : null;
  return inlineRescheduleMinLeadMinutes(post, campaign) === HELD_BOOSTED_MIN_LEAD_MINUTES;
}

/** The row's own save at now+3h30: clear of 3h, inside the held 4h10m. */
async function rowSave(pid: string) {
  return read(await patch(pid, { scheduledAt: soonInWindow(3 * H + 30 * M).toISOString() }));
}

async function expectParity(pid: string, held: boolean) {
  expect(await pickerSaysHeld(pid)).toBe(held);
  const res = await rowSave(pid);
  if (held) {
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
  } else {
    expect(res.body.code, JSON.stringify(res.body)).not.toBe("BOOSTED_HELD_MIN_LEAD_TIME");
  }
}

describe("the row's floor says held exactly when PATCH { scheduledAt } refuses 3h30m as held", () => {
  it.each([
    ["never-sent (SWELLO_PENDING)", "SWELLO_PENDING" as const],
    ["legacy (null transport)", null],
  ])("FAILED %s with the creator's approval flag: re-held, so held", async (_label, publishTransport) => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport, scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: true });
    await expectParity(pid, true);
  });

  it.each([
    ["never-sent (SWELLO_PENDING)", "SWELLO_PENDING" as const],
    ["legacy (null transport)", null],
  ])("FAILED %s without the flag: not held", async (_label, publishTransport) => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport, scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: false });
    await expectParity(pid, false);
  });

  it("FAILED never-sent on a brand-gated campaign, no creator flag: re-held, so held", async () => {
    const w = await useWorld({ brand: true });
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: null });
    await expectParity(pid, true);
  });

  it.each([true, false])("a dead Swello group (FAILED, SWELLO), creator flag %s: re-held exactly when the flag is on", async (flag) => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", () => swelloError(400, "video_too_large"), /^\/v1\/schedule$/);
    expect((await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() })).status).toBe(409);
    if (flag) expect((await patch(pid, { creatorRequireApproval: true })).status).toBe(200);
    expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({ status: "FAILED", publishTransport: "SWELLO", creatorRequireApproval: flag });
    await expectParity(pid, flag);
  });

  it("REJECTED legacy with the flag: a new time alone does not re-queue it, so not held", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport: null, scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: true });
    await db.scheduledPost.update({ where: { id: pid }, data: { status: "REJECTED" } });
    await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "REJECTED" } });
    await expectParity(pid, false);
  });

  it("SCHEDULED never-sent that kept its flag (approved): a new time does not hold it, so not held", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: true });
    await expectParity(pid, false);
  });
});
