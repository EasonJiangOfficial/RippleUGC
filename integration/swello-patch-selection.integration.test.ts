import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/recovery.mp4") }));
import { prisma as appDb } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
const db = makeTestPrisma();
const uid = "swello-patch-owner", admin = "swello-patch-admin", cid = "swello-patch-campaign", pid = "swello-patch-post", vid = "swello-patch-video", mid = "swello-patch-map";
async function clear() {
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: pid } });
  await db.scheduledPost.deleteMany({ where: { id: pid } });
  await db.video.deleteMany({ where: { id: vid } });
  await db.swelloAccountMapping.deleteMany({ where: { creatorMappingId: mid } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: mid } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { id: cid } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, admin] } } });
}
beforeEach(async () => {
  vi.clearAllMocks(); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN", plan: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "PATCH fixture", fulfilment: "BOOSTED" } });
  await db.swelloCreatorMapping.create({ data: { id: mid, creatorUserId: uid, campaignId: cid, remoteCreatorId: 9911, verifiedByUserId: admin } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "final.mp4", storagePath: "fixtures/recovery.mp4", sizeBytes: 1000, mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: { id: pid, userId: uid, campaignId: cid, videoId: vid, description: "fixture", premiumRail: true, scheduledAt: new Date(Date.now() + 86_400_000) } });
  for (const remoteId of [9912, 9913]) {
    const id = `swello-patch-${remoteId}`;
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteId}`, username: `fixture${remoteId}`, provider: "PARTNER", accessToken: "", providerAccountId: String(remoteId) } });
    await db.swelloAccountMapping.create({ data: { id: `${id}-map`, creatorMappingId: mid, connectedAccountId: id, remoteAccountId: remoteId, platform: "INSTAGRAM", schedulable: true, observedAt: new Date() } });
    await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: id } });
  }
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); await db.$disconnect(); await appDb.$disconnect(); vi.unstubAllEnvs(); });

const edges = vi.hoisted(() => ({ submit: vi.fn(), queue: vi.fn(), remove: vi.fn(), sheet: vi.fn(), actor: "swello-patch-owner" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: edges.actor, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: edges.submit }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: edges.queue, getJob: edges.remove }, cancelWarmupJobs: vi.fn(), cancelPostReminderJob: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: edges.sheet, fetchHandoffSheetRows: async () => ({ ok: true, value: [] }) }));
vi.mock("@/lib/notification-service", () => ({ notifyEditorsRevisionRequested: vi.fn(), notifyEditorsVideoHandedOff: vi.fn(), notifyVaVideoScheduled: vi.fn(), createNotification: vi.fn() }));
import { NextRequest } from "next/server";
import { PATCH, DELETE } from "@/app/api/posts/[id]/route";
const params = Promise.resolve({ id: pid });
const request = (body: unknown, suffix = "") => new NextRequest(`http://localhost/api/posts/${pid}${suffix}`, { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
beforeEach(() => {
  edges.actor = uid;
  edges.submit.mockImplementation(async () => {
    const post = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
    expect(post.publishTransport).toBe("SWELLO_PENDING");
    expect(post.status).toBe("SCHEDULED");
    expect(post.publishJobId).toBeNull(); expect(post.publishHandoff).toBeNull();
    // The coordinator is invoked after the source transaction commits.
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${cid} FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${pid} FOR UPDATE NOWAIT`;
    });
    return { status: "PENDING_CONFIRMATION" };
  });
});
it.each(["release", "reschedule"])("PATCH %s selects mapped transport before any legacy claim on real PG", async mode => {
  if (mode === "release") {
    await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
    await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL" } });
  }
  const res = await PATCH(request(mode === "release" ? { creatorRequireApproval: false } : { scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }), { params });
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  expect(edges.submit).toHaveBeenCalledTimes(1);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  expect(body.publishTransport).toBe("SWELLO_PENDING"); expect(body.scheduleWarning).toContain("not confirmed");
});
it.each(["PATCH", "DELETE"])("%s soft-cancels pending row and preserves owned media", async method => {
  await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO_PENDING" } });
  const res = method === "PATCH" ? await PATCH(request({ status: "CANCELLED" }), { params }) : await DELETE(request({}), { params });
  expect(res.status, JSON.stringify(await res.json())).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO_PENDING", videoId: vid });
  expect(await db.video.count({ where: { id: vid } })).toBe(1);
  expect(edges.remove).not.toHaveBeenCalled(); expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
it("DELETE emptyOnly refuses filmed pending rows before cancellation", async () => {
  await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO_PENDING" } });
  expect((await DELETE(request({}, "?emptyOnly=1"), { params })).status).toBe(403);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).status).toBe("SCHEDULED");
});
it("foreign owner cannot release, reschedule or cancel the row", async () => {
  edges.actor = admin;
  expect((await PATCH(request({ scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }), { params })).status).toBe(404);
  expect((await DELETE(request({}), { params })).status).toBe(404);
  expect(edges.submit).not.toHaveBeenCalled();
});
it("concurrent reschedules select one owner without a competing legacy claim", async () => {
  const replies = await Promise.all([2, 3].map(days => PATCH(request({ scheduledAt: new Date(Date.now() + days * 86_400_000).toISOString() }), { params })));
  expect(replies.map(reply => reply.status).sort()).toEqual([200, 409]);
  expect(edges.submit).toHaveBeenCalledTimes(1);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
});
it.each(["video", "staged clip"])("emptyOnly DELETE rechecks concurrent %s attachment under its locks", async kind => {
  await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: "SWELLO_PENDING", videoId: null } });
  let writerEntered!: () => void, finishWriter!: () => void, initialRead!: () => void;
  const entered = new Promise<void>(resolve => { writerEntered = resolve; });
  const finish = new Promise<void>(resolve => { finishWriter = resolve; });
  const read = new Promise<void>(resolve => { initialRead = resolve; });
  const originalRead = appDb.scheduledPost.findFirst.bind(appDb.scheduledPost);
  const spy = vi.spyOn(appDb.scheduledPost, "findFirst").mockImplementationOnce((...args) => {
    const result = originalRead(...args);
    void result.then(() => initialRead());
    return result;
  });
  const writer = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${pid} FOR UPDATE`;
    if (kind === "video") await tx.scheduledPost.update({ where: { id: pid }, data: { videoId: vid } });
    else await tx.postEditAsset.create({ data: { scheduledPostId: pid, kind: "VIDEO", storagePath: "fixtures/new-clip.mp4", filename: "new-clip.mp4", contentType: "video/mp4", sizeBytes: 1000 } });
    writerEntered(); await finish;
  });
  await entered;
  const deletion = DELETE(request({}, "?emptyOnly=1"), { params });
  try { await read; } finally { finishWriter(); }
  await writer;
  try {
    expect((await deletion).status).toBe(403);
    expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ status: "SCHEDULED", videoId: kind === "video" ? vid : null, publishTransport: "SWELLO_PENDING" });
  } finally { spy.mockRestore(); }
});
