/**
 * Owner, 2026-10-16: "I already approved it but it went back into this state",
 * "even when I try to schedule ahead it gives me this problem" (409
 * POST_TRANSPORT_OWNED). Seeds the measured production shapes of a self-held
 * boosted post and drives the REAL route handlers against PostgreSQL. Only the
 * session, side channels (queue, pubsub, Sheets) and Swello HTTP are mocked.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma as db } from "@/lib/prisma";
import { grantCycleCredits } from "@/lib/credits/cycle";

const fx = vi.hoisted(() => ({ uid: "", queue: vi.fn(), sheet: vi.fn(), stacks: [] as string[] }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));
// Record where every PostTransportOwnedError is constructed.
vi.mock("@/lib/swello/post-mutation-policy", async (original) => {
  const real = await original<typeof import("@/lib/swello/post-mutation-policy")>();
  class PostTransportOwnedError extends real.PostTransportOwnedError {
    constructor() { super(); fx.stacks.push(new Error().stack ?? ""); }
  }
  return { ...real, PostTransportOwnedError };
});

import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { PATCH } from "@/app/api/posts/[id]/route";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.startsWith("/ripplev2_qa")) throw Error("Requires a disposable local QA database");

const H = 3_600_000;
let prefix: string, uid: string, editor: string, admin: string, cid: string, vid: string, pid: string;
const accounts: Record<string, { id: string; remote: number }> = {};
const swelloPosts: Array<Record<string, unknown>> = [];
const fetcher = vi.fn<typeof fetch>(async (input, init) => {
  const href = String(input instanceof Request ? input.url : input);
  if (!href.startsWith("https://api.swello.ai/v1/schedule")) return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  const body = JSON.parse(String(init?.body));
  const remote = body.accounts[0];
  const platform = Object.entries(accounts).find(([, a]) => a.remote === remote)![0].toLowerCase();
  swelloPosts.push(body);
  return new Response(JSON.stringify({ data: { object: "schedule", content_id: 4000 + swelloPosts.length, video: { url: body.video_url, bytes: 100, source_url: null }, warnings: [],
    posts: [{ id: `${platform}_${swelloPosts.length}`, platform, account: "fixture", account_id: remote, status: "queued", scheduled_for: body.scheduled_for, requested_for: body.scheduled_for, jitter_minutes: 0, post_date: body.scheduled_for.slice(0, 10) }] } }), { status: 200 });
});

async function seed(post: { status: "PENDING_APPROVAL" | "FAILED" | "SCHEDULED"; publishTransport: string | null; scheduledAt: Date }) {
  const platforms = ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const;
  for (const [i, platform] of platforms.entries()) accounts[platform] = { id: `${prefix}-${platform}`, remote: 1_700_000_000 + Math.floor(Math.random() * 100_000_000) + i };
  await db.user.createMany({ data: [
    { id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "MAX", stripeSubscriptionId: "synthetic", trialDecisionMade: true },
    { id: editor, email: `${editor}@example.invalid`, role: "CREATOR" },
    { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" },
  ] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Higgsfield fixture", fulfilment: "BOOSTED" } });
  const creatorMap = await db.swelloCreatorMapping.create({ data: { creatorUserId: uid, campaignId: cid, remoteCreatorId: accounts.INSTAGRAM.remote - 7, verifiedByUserId: admin } });
  for (const platform of platforms) {
    const a = accounts[platform];
    await db.connectedAccount.create({ data: { id: a.id, userId: uid, campaignId: cid, platform, platformUserId: `partner:swello:${a.remote}`, providerAccountId: String(a.remote), provider: "PARTNER", username: `fixture_${platform.toLowerCase()}`, accessToken: "" } });
    await db.swelloAccountMapping.create({ data: { creatorMappingId: creatorMap.id, connectedAccountId: a.id, remoteAccountId: a.remote, platform, schedulable: true, observedAt: new Date() } });
  }
  // The accepted editor cut: a Video row the EDITOR owns.
  await db.video.create({ data: { id: vid, userId: editor, filename: "cut.mp4", storagePath: `${prefix}/cut.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: {
    id: pid, userId: uid, campaignId: cid, videoId: vid, editedVideoId: vid, description: "2099 format", scheduledAt: post.scheduledAt,
    status: post.status, publishTransport: post.publishTransport, premiumRail: true, creatorRequireApproval: true,
    creativePhase: "FEEDBACK", editorState: "DONE", editorDeliveredAt: new Date(Date.now() - 24 * H), editedByUserId: editor,
  } });
  const targetStatus = post.status;
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: accounts.INSTAGRAM.id, status: targetStatus } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: accounts.TIKTOK.id, status: targetStatus, swelloUseAccountDefaults: true } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: accounts.YOUTUBE.id, status: targetStatus, swelloUseAccountDefaults: true, youtubeMadeForKids: false } });
  await grantCycleCredits({ userId: uid, plan: "MAX", cycleKey: prefix });
}

async function cleanup() {
  if (!uid) return;
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.postLog.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { userId: uid } });
  await db.swelloAccountMapping.deleteMany({ where: { connectedAccountId: { in: Object.values(accounts).map(a => a.id) } } });
  await db.swelloCreatorMapping.deleteMany({ where: { creatorUserId: uid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  // Credit ledger rows are append-only; their synthetic owners stay in the lane.
}

const approve = () => selfApprove(new NextRequest(`http://localhost/api/posts/${pid}/self-approve`, { method: "POST" }), { params: Promise.resolve({ id: pid }) });
const reschedule = (scheduledAt: Date) => PATCH(new NextRequest(`http://localhost/api/posts/${pid}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ scheduledAt: scheduledAt.toISOString() }) }), { params: Promise.resolve({ id: pid }) });
const row = () => db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: { select: { status: true } }, swelloOperations: { select: { state: true } } } });
const throwSites = () => fx.stacks.map(s => s.split("\n").find(l => l.includes("app/api/") || l.includes("lib/") && !l.includes("post-mutation-policy"))?.trim());

beforeEach(async () => {
  prefix = `qa-boosted-approve-${randomUUID()}`;
  uid = `${prefix}-creator`; editor = `${prefix}-editor`; admin = `${prefix}-admin`; cid = `${prefix}-campaign`; vid = `${prefix}-video`; pid = `${prefix}-post`;
  fx.uid = uid; fx.stacks.length = 0; swelloPosts.length = 0;
  fx.queue.mockReset(); fx.sheet.mockReset(); fetcher.mockClear();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubGlobal("fetch", fetcher);
});
afterEach(async () => {
  // A boosted row is never handed to a legacy rail.
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  await cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanup(); await db.$disconnect(); });

describe("held boosted post (PENDING_APPROVAL, transport NULL, accepted editor cut)", () => {
  it("Approve with a future time >= 3h reaches Swello", async () => {
    await seed({ status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + 6 * H) });
    const res = await approve();
    const body = await res.json();
    const after = await row();
    console.log("[repro] future approve", res.status, JSON.stringify(body), after.status, after.publishTransport, after.swelloOperations.length, throwSites());
    expect(res.status).toBe(200);
    expect(after.status).toBe("SCHEDULED");
    expect(after.publishTransport).toBe("SWELLO");
    expect(after.swelloOperations).toHaveLength(3);
    expect(swelloPosts).toHaveLength(3);
  });

  it.each([["past-due", -1 * H], ["under 3 hours away", 1 * H]])("Approve on a %s time says to pick a new time and leaves the post held", async (_label, offset) => {
    await seed({ status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + offset) });
    const before = await row();
    const res = await approve();
    const body = await res.json();
    const after = await row();
    console.log("[repro] past approve", res.status, JSON.stringify(body), after.status, after.publishTransport, after.swelloOperations.length, throwSites());
    expect(res.status).toBe(400);
    expect(body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expect(body.error).toMatch(/new time/i);
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(after.publishTransport).toBeNull();
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.targets.every(t => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(swelloPosts).toHaveLength(0);
  });

  it("schedule ahead (PATCH { scheduledAt } >= 3h) saves the time and keeps the hold", async () => {
    await seed({ status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + 6 * H) });
    const next = new Date(Date.now() + 26 * H);
    const res = await reschedule(next);
    const body = await res.json();
    const after = await row();
    console.log("[repro] held reschedule", res.status, JSON.stringify(body).slice(0, 300), after.status, after.publishTransport, after.scheduledAt.toISOString(), throwSites());
    expect(res.status).toBe(200);
    expect(after.scheduledAt.getTime()).toBe(next.getTime());
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(after.publishTransport).toBeNull();
    expect(after.targets.every(t => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(swelloPosts).toHaveLength(0);
    // ... and Approve then sends it.
    const approved = await approve();
    expect(approved.status).toBe(200);
    expect((await row()).swelloOperations).toHaveLength(3);
  });
});

describe("FAILED never-sent boosted post (SWELLO_PENDING, 0 operations)", () => {
  it("schedule ahead re-holds it for the creator's approval and keeps every invariant", async () => {
    await seed({ status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H) });
    const next = new Date(Date.now() + 26 * H);
    const res = await reschedule(next);
    const body = await res.json();
    const after = await row();
    console.log("[repro] failed reschedule", res.status, JSON.stringify(body).slice(0, 300), after.status, after.publishTransport, after.scheduledAt.toISOString(), throwSites());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ rescheduled: true, held: true });
    expect(after.scheduledAt.getTime()).toBe(next.getTime());
    expect(after.status).toBe("PENDING_APPROVAL");
    expect(after.targets.every(t => t.status === "PENDING_APPROVAL")).toBe(true);
    const approved = await approve();
    expect(approved.status).toBe(200);
    expect((await row()).swelloOperations).toHaveLength(3);
  });

  it("a too-soon reschedule is refused and the row keeps SWELLO_PENDING", async () => {
    await seed({ status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H) });
    const res = await reschedule(new Date(Date.now() + 1 * H));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("BOOSTED_MIN_LEAD_TIME");
    const after = await row();
    expect(after.status).toBe("FAILED");
    expect(after.publishTransport).toBe("SWELLO_PENDING");
  });
});

describe("SCHEDULED never-sent boosted post (SWELLO_PENDING, 0 operations: an approved post whose submit was BLOCKED)", () => {
  it("schedule ahead saves the time, keeps it approved, and sends it to Swello", async () => {
    await seed({ status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 1 * H) });
    const next = new Date(Date.now() + 26 * H);
    const res = await reschedule(next);
    const body = await res.json();
    const after = await row();
    console.log("[repro] scheduled-pending reschedule", res.status, JSON.stringify(body).slice(0, 300), after.status, after.publishTransport, after.scheduledAt.toISOString(), throwSites());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ rescheduled: true, swello: "RECEIPT_PENDING" });
    expect(after.scheduledAt.getTime()).toBe(next.getTime());
    expect(after.status).toBe("SCHEDULED");
    expect(after.publishTransport).toBe("SWELLO");
    expect(after.swelloOperations).toHaveLength(3);
    expect(swelloPosts).toHaveLength(3);
  });

  it("a too-soon reschedule is refused and the row keeps SWELLO_PENDING", async () => {
    await seed({ status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 1 * H) });
    const res = await reschedule(new Date(Date.now() + 2 * H));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("BOOSTED_MIN_LEAD_TIME");
    const after = await row();
    expect(after.status).toBe("SCHEDULED");
    expect(after.publishTransport).toBe("SWELLO_PENDING");
    expect(swelloPosts).toHaveLength(0);
  });

  it("a non-schedule edit is still refused as transport-owned", async () => {
    await seed({ status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 6 * H) });
    const res = await PATCH(new NextRequest(`http://localhost/api/posts/${pid}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ scheduledAt: new Date(Date.now() + 26 * H).toISOString(), description: "changed" }) }), { params: Promise.resolve({ id: pid }) });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("POST_TRANSPORT_OWNED");
    expect((await row()).publishTransport).toBe("SWELLO_PENDING");
  });
});
