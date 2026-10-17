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
import { assertCreditInvariant, postCreditEntryInTx } from "@/lib/credits/ledger";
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
import { POST } from "@/app/api/posts/route";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
import { PREMIUM_POST_CREDITS } from "@/lib/scheduling/hooks";
import { handleApprovalDecision } from "@/lib/messaging";
const params = Promise.resolve({ id: pid });
const request = (body: unknown, suffix = "") => new NextRequest(`http://localhost/api/posts/${pid}${suffix}`, { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const ttId = "swello-patch-9912";
const accountDefaults = { mode: "SWELLO_ACCOUNT_DEFAULTS" };
const selectedSound = "https://www.tiktok.com/music/synthetic-1234567890";
// Spec §2.1 (2203c385a): a Swello settings save now SELECTS a held Boosted post
// for Swello (it is scheduled there at once; the 2-minute pending sweep submits
// it), so a later Ripple settings save on that row is transport-owned. Prove
// the selection, then hand the never-sent row back to Ripple so the next save
// exercises the settings path again.
async function handBackHeldSelection() {
  expect(await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } })).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.swelloOperation.count({ where: { scheduledPostId: pid } })).toBe(0);
  await db.scheduledPost.update({ where: { id: pid }, data: { publishTransport: null } });
}
it("TikTok replacement account never inherits another account's sound", async () => {
  await tikTokFixture();
  const replacement = "swello-patch-9913";
  await db.connectedAccount.update({ where: { id: replacement }, data: { platform: "TIKTOK" } });
  await db.swelloAccountMapping.update({ where: { id: `${replacement}-map` }, data: { platform: "TIKTOK" } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true, tiktokSoundUrl: selectedSound } });
  const response = await PATCH(request({ postToAccountIds: [replacement], tiktokSettings: { [replacement]: accountDefaults } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: replacement } })).toMatchObject({ swelloUseAccountDefaults: true, tiktokSoundUrl: null });
});
it.each([false, true])("TikTok sound omission preserves the same account, retarget=%s", async retarget => {
  await tikTokFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true, tiktokSoundUrl: selectedSound } });
  const response = await PATCH(request({ ...(retarget ? { postToAccountIds: [ttId] } : {}), tiktokSettings: { [ttId]: accountDefaults } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ tiktokSoundUrl: selectedSound });
  await handBackHeldSelection();
  const clearSound = await PATCH(request({ tiktokSettings: { [ttId]: { ...accountDefaults, soundUrl: null } } }), { params });
  expect(clearSound.status, JSON.stringify(await clearSound.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ tiktokSoundUrl: null, swelloUseAccountDefaults: true });
});
it("TikTok retarget refuses a sound changed after its carryover read", async () => {
  await tikTokFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true, tiktokSoundUrl: selectedSound } });
  const original = appDb.postTarget.findMany.bind(appDb.postTarget);
  let changed = false;
  const spy = vi.spyOn(appDb.postTarget, "findMany").mockImplementation((async (args: any) => {
    const result = await original(args);
    if (!changed && args.where?.connectedAccount?.platform === "TIKTOK") {
      changed = true;
      await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { tiktokSoundUrl: null } });
    }
    return result;
  }) as typeof appDb.postTarget.findMany);
  try {
    expect((await PATCH(request({ postToAccountIds: [ttId] }), { params })).status).toBe(409);
    expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ tiktokSoundUrl: null });
  } finally { spy.mockRestore(); }
});
const youtubeDefaults = { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Explicit YouTube title", madeForKids: false };
const instagramChoice = (facebookCrosspost: boolean) => ({ mode: "SWELLO", facebookCrosspost });
async function heldInstagram() {
  await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: mid }, data: { facebookLinked: true } });
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL", igTrialReelType: "manual" } });
}
it.each([false,true].flatMap(choice => ["footage", "campaign"].map(action => ({ choice, action }))))("explicit IG=$choice plus $action action refuses before all writes", async ({ choice, action }) => {
  await heldInstagram();
  const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } });
  const revisions = await db.postRevisionEvent.count({ where: { scheduledPostId: pid } });
  const response = await PATCH(request({ instagramSettings: { [ttId]: instagramChoice(choice) }, ...(action === "footage" ? { footageAction: "REQUEST_REVISION" } : { campaignId: "synthetic-other-campaign" }) }), { params });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: action === "footage" ? "Save Swello posting settings separately from a footage workflow action." : "Save Swello posting settings after moving this post to its campaign." });
  expect(await db.scheduledPost.findUnique({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } })).toEqual(before);
  expect(await db.postRevisionEvent.count({ where: { scheduledPostId: pid } })).toBe(revisions);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it.each([false, true].flatMap(choice => ["dispatch off", "key absent"].map(mode => ({ choice, mode }))))("brand approval for Instagram choice=$choice with $mode keeps Swello ownership and no debit", async ({ choice, mode }) => {
  await heldInstagram();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { igFacebookCrosspost: choice } });
  vi.stubEnv(mode === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", mode === "dispatch off" ? "false" : "");
  const result = await handleApprovalDecision(pid, null, "APPROVED", admin, "Synthetic reviewer");
  expect(result.success, JSON.stringify(result)).toBe(true);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits)).toBe(10);
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
it.each([false, true].flatMap(choice => [false, true].flatMap(firstTargets => ["dispatch off", "key absent"].map(mode => ({ choice, firstTargets, mode })))))("Instagram ready retarget choice=$choice first=$firstTargets with $mode never charges or falls back", async ({ choice, firstTargets, mode }) => {
  await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: mid }, data: { facebookLinked: true } });
  if (firstTargets) await db.postTarget.deleteMany({ where: { scheduledPostId: pid } });
  vi.stubEnv(mode === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", mode === "dispatch off" ? "false" : "");
  const response = await PATCH(request({ postToAccountIds: [ttId], instagramSettings: { [ttId]: instagramChoice(choice) } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits)).toBe(10);
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
it("Instagram linked capability is rechecked after waiting for the owner lock", async () => {
  await heldInstagram();
  let held!: () => void, release!: () => void;
  const locked = new Promise<void>(resolve => { held = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writer = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
    held(); await gate;
    await tx.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { facebookLinked: false } });
  });
  await locked;
  const patch = PATCH(request({ instagramSettings: { [ttId]: instagramChoice(true) } }), { params });
  await new Promise(resolve => setTimeout(resolve, 40));
  release(); await writer;
  expect((await patch).status).toBe(409);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ igFacebookCrosspost: null });
});
it.each([false, true])("mixed explicit Instagram/YouTube settings rollback and retry, fail=%s", async fail => {
  await youTubeFixture();
  const igId = "swello-patch-9913";
  await db.swelloAccountMapping.update({ where: { id: `${igId}-map` }, data: { facebookLinked: true } });
  const before = await db.scheduledPost.findUnique({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } });
  const original = appDb.$transaction.bind(appDb);
  const spy = fail ? vi.spyOn(appDb, "$transaction").mockImplementation(((callback: any, options: any) => original(async tx => {
    const update = tx.postTarget.update.bind(tx.postTarget);
    tx.postTarget.update = ((args: any) => {
      if (args.data.igFacebookCrosspost !== undefined) throw new Error("synthetic later Instagram target failure");
      return update(args);
    }) as typeof tx.postTarget.update;
    return callback(tx);
  }, options)) as typeof appDb.$transaction) : null;
  const body = { description: "atomic Instagram", youtubeSettings: { [ttId]: youtubeDefaults }, instagramSettings: { [igId]: instagramChoice(true) } };
  try { expect((await PATCH(request(body), { params })).status).toBe(fail ? 500 : 200); }
  finally { spy?.mockRestore(); }
  const after = await db.scheduledPost.findUnique({ where: { id: pid }, include: { targets: { orderBy: { id: "asc" } } } });
  if (fail) {
    expect(after).toEqual(before);
    expect((await PATCH(request(body), { params })).status).toBe(200);
  }
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: igId } })).toMatchObject({ igFacebookCrosspost: true });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
});
it.each([false, true].flatMap(choice => ["enabled", "dispatch off", "key absent"].map(mode => ({ choice, mode }))))("Instagram POST crosspost=$choice with $mode retains transport and charges only one authorized IG target", async ({ choice, mode }) => {
  await db.swelloAccountMapping.updateMany({ where: { creatorMappingId: mid }, data: { facebookLinked: true } });
  if (mode !== "enabled") vi.stubEnv(mode === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", mode === "dispatch off" ? "false" : "");
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "explicit Instagram", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: false, premiumRail: true, instagramSettings: { [ttId]: instagramChoice(choice) } }) }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  expect(await db.scheduledPost.findUnique({ where: { id: body.id }, include: { targets: true } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null, targets: [{ igFacebookCrosspost: choice }] });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  if (mode === "enabled") {
    const authorized = await authorizeSwelloSchedule({ userId: uid, scheduledPostId: body.id, revision: 1, transport: "SWELLO" });
    expect(authorized.operationIds).toHaveLength(1);
    const operation = await db.swelloOperation.findUniqueOrThrow({ where: { id: authorized.operationIds[0] } });
    expect(operation.requestBody).toMatchObject({ facebook_crosspost: choice, accounts: [9912] });
    expect(JSON.stringify(operation.authorizationSnapshot)).toContain(`"facebookCrosspost":${choice}`);
    expect(await claimAuthorizedSwelloSchedule(operation.id, uid)).toBeTruthy();
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    expect((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber()).toBe(choice ? 9 : 10 - PREMIUM_POST_CREDITS);
  } else expect((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber()).toBe(10);
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
});
it.each([false, true])("Boosted Instagram strips native trial across Swello consent=%s and later native saves", async choice => {
  await heldInstagram();
  expect((await PATCH(request({ instagramSettings: { [ttId]: instagramChoice(choice) } }), { params })).status).toBe(200);
  await handBackHeldSelection();
  expect((await PATCH(request({ postToAccountIds: [ttId] }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ igFacebookCrosspost: choice, igTrialReelType: null });
  await handBackHeldSelection();
  expect((await PATCH(request({ instagramSettings: { [ttId]: { trialReel: true, trialReelType: "performance" } } }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ igFacebookCrosspost: null, igTrialReelType: null });
});
it.each([false, true])("Instagram held consent=%s survives lost mapping without fallback or debit on release", async choice => {
  await heldInstagram();
  // Keep only this target; unrelated retained Trial Reel would correctly refuse authorization.
  expect((await PATCH(request({ postToAccountIds: [ttId], instagramSettings: { [ttId]: instagramChoice(choice) } }), { params })).status).toBe(200);
  await db.swelloCreatorMapping.update({ where: { id: mid }, data: { revokedAt: new Date() } });
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  expect((await PATCH(request({ creatorRequireApproval: false }), { params })).status).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
});
it.each([false, null])("Instagram Facebook-on refuses current linked=%s without partial settings writes", async linked => {
  await heldInstagram();
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { facebookLinked: linked } });
  const before = await db.scheduledPost.findUniqueOrThrow({ where: { id: pid } });
  expect((await PATCH(request({ description: "must rollback", instagramSettings: { [ttId]: instagramChoice(true) } }), { params })).status).toBe(409);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toEqual(before);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ igFacebookCrosspost: null });
});
it.each([null, false, true])("Instagram carryover refuses a concurrent change from %s", async beforeChoice => {
  await heldInstagram();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { igFacebookCrosspost: beforeChoice } });
  const original = appDb.postTarget.findMany.bind(appDb.postTarget);
  let changed = false;
  const spy = vi.spyOn(appDb.postTarget, "findMany").mockImplementation((async (args: any) => {
    const result = await original(args);
    if (!changed && args.where?.connectedAccount?.platform === "INSTAGRAM") {
      changed = true;
      await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { igFacebookCrosspost: beforeChoice === null ? false : null } });
    }
    return result;
  }) as typeof appDb.postTarget.findMany);
  try { expect((await PATCH(request({ postToAccountIds: [ttId] }), { params })).status).toBe(409); }
  finally { spy.mockRestore(); }
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ igFacebookCrosspost: beforeChoice === null ? false : null });
});
async function youTubeFixture() {
  await db.connectedAccount.update({ where: { id: ttId }, data: { platform: "YOUTUBE" } });
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { platform: "YOUTUBE" } });
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL" } });
}
it("YouTube account-only retarget refuses a title changed after its carryover read", async () => {
  await youTubeFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true, youtubeTitle: "Old title", youtubeMadeForKids: false } });
  const original = appDb.postTarget.findMany.bind(appDb.postTarget);
  let changed = false;
  const spy = vi.spyOn(appDb.postTarget, "findMany").mockImplementation((async (args: any) => {
    const result = await original(args);
    if (!changed && args.where?.connectedAccount?.platform === "YOUTUBE") {
      changed = true;
      await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { youtubeTitle: "Concurrent title" } });
    }
    return result;
  }) as typeof appDb.postTarget.findMany);
  try { expect((await PATCH(request({ postToAccountIds: [ttId] }), { params })).status).toBe(409); }
  finally { spy.mockRestore(); }
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ youtubeTitle: "Concurrent title" });
});
it.each(["enabled", "dispatch off", "key absent"])("explicit YouTube POST uses provider consent with %s", async disabled => {
  await youTubeFixture();
  if (disabled !== "enabled") vi.stubEnv(disabled === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", disabled === "dispatch off" ? "false" : "");
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "explicit YouTube", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: false, premiumRail: true, youtubeSettings: { [ttId]: youtubeDefaults } }) }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  expect(await db.scheduledPost.findUnique({ where: { id: body.id } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  if (disabled === "enabled") {
    const authorized = await authorizeSwelloSchedule({ userId: uid, scheduledPostId: body.id, revision: 1, transport: "SWELLO" });
    const operation = await db.swelloOperation.findUniqueOrThrow({ where: { id: authorized.operationIds[0] } });
    expect(operation.requestBody).toMatchObject({ title: youtubeDefaults.title });
    expect(JSON.stringify(operation.authorizationSnapshot)).toContain('"swelloUseAccountDefaults":true');
    expect(await claimAuthorizedSwelloSchedule(operation.id, uid)).toBeTruthy();
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
  }
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
});
it("YouTube held consent stays pending without a charge after mapping revocation", async () => {
  await youTubeFixture();
  expect((await PATCH(request({ youtubeSettings: { [ttId]: youtubeDefaults } }), { params })).status).toBe(200);
  await db.swelloCreatorMapping.update({ where: { id: mid }, data: { revokedAt: new Date() } });
  expect((await PATCH(request({ creatorRequireApproval: false }), { params })).status).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  await expect(authorizeSwelloSchedule({ userId: uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" })).rejects.toBeTruthy();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
it("YouTube consent is never inferred for a newly selected account", async () => {
  await youTubeFixture();
  expect((await PATCH(request({ youtubeSettings: { [ttId]: youtubeDefaults } }), { params })).status).toBe(200);
  await handBackHeldSelection();
  const otherId = "swello-patch-9913";
  await db.connectedAccount.update({ where: { id: otherId }, data: { platform: "YOUTUBE" } });
  await db.swelloAccountMapping.update({ where: { id: `${otherId}-map` }, data: { platform: "YOUTUBE" } });
  expect((await PATCH(request({ postToAccountIds: [otherId] }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: otherId } })).toMatchObject({ swelloUseAccountDefaults: false });
});
it("YouTube settings saves preserve native choices, carry only same-account consent, and native writes revoke it", async () => {
  await youTubeFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { youtubePrivacy: "private", youtubeCategoryId: "22", youtubeMadeForKids: true } });
  expect((await PATCH(request({ youtubeSettings: { [ttId]: youtubeDefaults } }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: true, youtubePrivacy: "private", youtubeCategoryId: "22", youtubeMadeForKids: false });
  await handBackHeldSelection();
  expect((await PATCH(request({ postToAccountIds: [ttId] }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: true, youtubeTitle: youtubeDefaults.title, youtubePrivacy: "private", youtubeCategoryId: "22" });
  await handBackHeldSelection();
  expect((await PATCH(request({ youtubeSettings: { [ttId]: { title: "Native again", privacy: "unlisted", categoryId: "10", madeForKids: true } } }), { params })).status).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: false, youtubePrivacy: "unlisted", youtubeCategoryId: "10", youtubeMadeForKids: true });
});
async function tikTokFixture() {
  await db.connectedAccount.update({ where: { id: ttId }, data: { platform: "TIKTOK" } });
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { platform: "TIKTOK" } });
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PENDING_APPROVAL" } });
}
it.each([undefined, null, selectedSound])("TikTok POST stores explicit defaults and sound %s on a held mapped target", async soundUrl => {
  await tikTokFixture();
  // Spec §2.1 (2203c385a): a held Boosted post is scheduled with Swello at
  // save, so the POST submits it once, still held and Swello-selected.
  let submitted: { status: string; publishTransport: string | null } | null = null;
  edges.submit.mockImplementationOnce(async ({ scheduledPostId }: { scheduledPostId: string }) => {
    submitted = await db.scheduledPost.findUniqueOrThrow({ where: { id: scheduledPostId }, select: { status: true, publishTransport: true } });
    return { status: "PENDING_CONFIRMATION", operations: [] };
  });
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "new fixture", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: true, premiumRail: true, tiktokSettings: { [ttId]: { ...accountDefaults, soundUrl } } }) }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: body.id, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: true, tiktokSoundUrl: soundUrl ?? null });
  expect(edges.submit).toHaveBeenCalledTimes(1);
  expect(edges.submit).toHaveBeenCalledWith({ userId: uid, scheduledPostId: body.id });
  expect(submitted).toEqual({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING" });
  expect(body).toMatchObject({ held: true, swello: "PENDING_CONFIRMATION" });
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
it.each(["INSTAGRAM", "YOUTUBE"] as const)("mapped %s ready POST defers funding until Swello authorization", async platform => {
  await db.connectedAccount.update({ where: { id: ttId }, data: { platform } });
  await db.swelloAccountMapping.update({ where: { id: `${ttId}-map` }, data: { platform } });
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "non-consent ready", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: false, premiumRail: true, ...(platform === "YOUTUBE" ? { youtubeSettings: { [ttId]: { title: "Fixture title", privacy: "public", madeForKids: false, categoryId: "22" } } } : {}) }) }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  expect(await db.scheduledPost.findUnique({ where: { id: body.id } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(Number((await db.creditAccount.findUnique({ where: { userId: uid } }))?.balanceCredits)).toBe(10);
  const authorization = authorizeSwelloSchedule({ userId: uid, scheduledPostId: body.id, revision: 1, transport: "SWELLO" });
  if (platform === "INSTAGRAM") {
    expect(await authorization).toMatchObject({ operationIds: [expect.any(String)], replayed: false });
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    expect(Number((await db.creditAccount.findUnique({ where: { userId: uid } }))?.balanceCredits)).toBe(9.5);
  } else {
    await expect(authorization).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
    expect(Number((await db.creditAccount.findUnique({ where: { userId: uid } }))?.balanceCredits)).toBe(10);
  }
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
});
it.each(["dispatch off", "key absent"])("TikTok publish-ready POST retains Swello ownership with %s", async disabled => {
  await tikTokFixture();
  if (disabled === "dispatch off") vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  else vi.stubEnv("SWELLO_API_KEY", "");
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "ready fixture", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: false, premiumRail: true, tiktokSettings: { [ttId]: accountDefaults } }) }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  expect(await db.scheduledPost.findUnique({ where: { id: body.id } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(Number((await db.creditAccount.findUnique({ where: { userId: uid } }))?.balanceCredits)).toBe(10);
});
it("TikTok held release retains explicit Swello ownership with dispatch disabled", async () => {
  await tikTokFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true } });
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  const response = await PATCH(request({ creatorRequireApproval: false }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it.each([["dispatch off", false], ["key absent", false], ["dispatch off", true], ["key absent", true]] as const)("ready TikTok target save defers debit with %s, first targets=%s", async (disabled, firstTargets) => {
  await tikTokFixture();
  await db.scheduledPost.update({ where: { id: pid }, data: { status: "SCHEDULED", creatorRequireApproval: false } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "SCHEDULED" } });
  if (firstTargets) await db.postTarget.deleteMany({ where: { scheduledPostId: pid } });
  vi.stubEnv(disabled === "dispatch off" ? "SWELLO_SCHEDULE_DISPATCH_ENABLED" : "SWELLO_API_KEY", disabled === "dispatch off" ? "false" : "");
  const response = await PATCH(request({ postToAccountIds: [ttId], tiktokSettings: { [ttId]: accountDefaults } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
  expect(Number((await db.creditAccount.findUnique({ where: { userId: uid } }))?.balanceCredits)).toBe(10);
  expect(Number((await db.creditLedgerEntry.aggregate({ where: { userId: uid }, _sum: { amountCredits: true } }))._sum.amountCredits)).toBe(10);
  await assertCreditInvariant((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).id);
  expect(edges.queue).not.toHaveBeenCalled(); expect(edges.sheet).not.toHaveBeenCalled();
});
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
    expect(after?.targets.find(t => t.connectedAccountId === ttId)?.swelloUseAccountDefaults).toBe(true);
    expect(after?.targets.find(t => t.connectedAccountId !== ttId)?.igTrialReelType).toBeNull();
  }
});
it("TikTok POST refuses revoked mapping without creating or charging", async () => {
  await tikTokFixture();
  await db.swelloCreatorMapping.update({ where: { id: mid }, data: { revokedAt: new Date() } });
  const response = await POST(new NextRequest("http://localhost/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ videoId: vid, campaignId: cid, accountIds: [ttId], description: "refused fixture", scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), creatorRequireApproval: true, premiumRail: true, tiktokSettings: { [ttId]: accountDefaults } }) }));
  expect(response.status, JSON.stringify(await response.json())).toBe(409);
  expect(await db.scheduledPost.count({ where: { userId: uid } })).toBe(1);
  expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits)).toBe(10);
});
it("TikTok settings-only PATCH stores consent and native settings revoke it", async () => {
  await tikTokFixture();
  let response = await PATCH(request({ tiktokSettings: { [ttId]: { ...accountDefaults, soundUrl: selectedSound } } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: true });
  await handBackHeldSelection();
  response = await PATCH(request({ tiktokSettings: { [ttId]: { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: false, allowDuet: false, allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false } } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: false, tiktokAllowComment: false, tiktokSoundUrl: null });
});
it("TikTok account-only retarget carries explicit consent", async () => {
  await tikTokFixture();
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { swelloUseAccountDefaults: true } });
  const response = await PATCH(request({ postToAccountIds: [ttId] }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } })).toMatchObject({ swelloUseAccountDefaults: true });
});
it("TikTok consent rechecks a mapping revoked while waiting for the user lock", async () => {
  await tikTokFixture();
  let held!: () => void, release!: () => void;
  const locked = new Promise<void>(resolve => { held = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writer = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
    held(); await gate;
    await tx.swelloCreatorMapping.update({ where: { id: mid }, data: { revokedAt: new Date() } });
  });
  await locked;
  const patch = PATCH(request({ tiktokSettings: { [ttId]: accountDefaults } }), { params });
  await new Promise(resolve => setTimeout(resolve, 40));
  release(); await writer;
  const response = await patch;
  expect(response.status, JSON.stringify(await response.json())).toBe(409);
  expect((await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } }))!.swelloUseAccountDefaults).toBeNull();
});
it.each(["native", "revoked", "nonboosted", "disclosure"])("TikTok PATCH refuses %s mode and preserves parent", async reason => {
  await tikTokFixture();
  if (reason === "native") await db.connectedAccount.update({ where: { id: ttId }, data: { provider: "POST_FOR_ME" } });
  if (reason === "revoked") await db.swelloCreatorMapping.update({ where: { id: mid }, data: { revokedAt: new Date() } });
  if (reason === "nonboosted") await db.scheduledPost.update({ where: { id: pid }, data: { premiumRail: false } });
  if (reason === "disclosure") await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: ttId }, data: { tiktokIsBrandedContent: true } });
  const response = await PATCH(request({ description: "must roll back", tiktokSettings: { [ttId]: accountDefaults } }), { params });
  expect(response.status, JSON.stringify(await response.json())).toBe(409);
  expect(await db.scheduledPost.findUnique({ where: { id: pid } })).toMatchObject({ description: "fixture" });
  expect((await db.postTarget.findFirst({ where: { scheduledPostId: pid, connectedAccountId: ttId } }))!.swelloUseAccountDefaults).toBeNull();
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
