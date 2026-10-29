import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn(async () => "https://storage.example.invalid/recovery.mp4") }));
// #1754 enforces Swello's live 08:00-02:00 ET posting window on every write and
// send path. These fixtures post at "now + N days", so for six hours a night they
// fell outside it and failed with BOOSTED_OUTSIDE_POSTING_WINDOW. An open window
// keeps this suite about authorization; the window rule is covered by
// boosted-slot-guard.test.ts. It also stops the capabilities read reaching the network.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));
import { prisma as appDb } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
const db = makeTestPrisma();
const uid = "swello-patch-owner", admin = "swello-patch-admin", cid = "swello-patch-campaign", pid = "swello-patch-post", vid = "swello-patch-video", mid = "swello-patch-map";
async function clear() {
  await db.swelloOperation.deleteMany({ where: { scheduledPost: { userId: uid } } });
  await db.scheduledPost.deleteMany({ where: { userId: uid } });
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
const ttId = "swello-patch-9912";
const accountDefaults = { mode: "SWELLO_ACCOUNT_DEFAULTS" };
const youtubeDefaults = { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Explicit YouTube title", madeForKids: false };
async function youTubeFixture() {
  await db.connectedAccount.update({ where: { id: ttId }, data: { platform: "YOUTUBE" } });
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { platform: "YOUTUBE" } });
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL" } });
}
async function tikTokFixture() {
  await db.connectedAccount.update({ where: { id: ttId }, data: { platform: "TIKTOK" } });
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { platform: "TIKTOK" } });
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL" } });
}
// Both halves are live. A failure on a later target leaves the whole post
// untouched. A successful save on a held Boosted row (premiumRail, null
// transport) is still accepted and stores the description and the Instagram
// trial-reel choice, but BOOSTED POSTING HAS ENDED (#1834): the Swello
// account-defaults intent is hard-off on the save path, so it is NOT stored
// (it used to be), and the row gains no transport.
it.each([["TIKTOK", false], ["TIKTOK", true], ["YOUTUBE", false], ["YOUTUBE", true]] as const)("mixed %s/Instagram settings are atomic, injected failure=%s", async (platform, fail) => {
  if (platform === "TIKTOK") await tikTokFixture(); else await youTubeFixture();
  const before = await db.scheduledPost.findUnique({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } });
  const original = appDb.$transaction.bind(appDb);
  const spy = fail ? vi.spyOn(appDb, "$transaction").mockImplementation(((callback: any, options: any) => original(async tx => {
    const update = tx.postTarget.update.bind(tx.postTarget);
    tx.postTarget.update = ((args: any) => {
      if (args.data.igTrialReelType !== undefined) throw new Error("synthetic later target failure");
      return update(args);
    }) as typeof tx.postTarget.update;
    return callback(tx);
  }, options)) as typeof appDb.$transaction) : null;
  try {
    const response = await PATCH(request({ description: "mixed update", ...(platform === "TIKTOK" ? { tiktokSettings: { [ttId]: accountDefaults } } : { youtubeSettings: { [ttId]: youtubeDefaults } }), instagramSettings: { "swello-patch-9913": { trialReel: false, trialReelType: "manual" } } }), { params });
    expect(response.status, JSON.stringify(await response.json())).toBe(fail ? 500 : 200);
  } finally { spy?.mockRestore(); }
  const after = await db.scheduledPost.findUnique({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } });
  if (fail) expect(after).toEqual(before);
  else {
    expect(after?.description).toBe("mixed update");
    expect(after?.publishTransport).toBeNull();
    expect(after?.targets.find(t => t.connectedAccountId === ttId)?.swelloUseAccountDefaults).toBeNull();
    expect(after?.targets.find(t => t.connectedAccountId !== ttId)?.igTrialReelType).toBeNull();
    expect(edges.submit).not.toHaveBeenCalled(); expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  }
});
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
// BOOSTED POSTING HAS ENDED (#1834). PATCH used to select Swello for a
// Boosted row (one winner, one 409). It now refuses every verb that would
// release or move a Boosted row with 410 BOOSTED_RETIRED, and nothing is
// submitted, queued or handed to the Sheet.
it("concurrent reschedules of a Boosted post are both refused BOOSTED_RETIRED with no transport selected", async () => {
  const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
  const replies = await Promise.all([2, 3].map(days => PATCH(request({ scheduledAt: new Date(Date.now() + days * 86_400_000).toISOString() }), { params })));
  expect(replies.map(reply => reply.status)).toEqual([410, 410]);
  for (const reply of replies) expect(await reply.json()).toMatchObject({ code: "BOOSTED_RETIRED" });
  expect(edges.submit).not.toHaveBeenCalled();
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({ scheduledAt: before.scheduledAt, publishTransport: null, publishJobId: null, publishHandoff: null });
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid } })).toBe(0);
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
