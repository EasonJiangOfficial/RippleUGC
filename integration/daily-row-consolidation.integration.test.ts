import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
import { lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";
import { claimDriveSlotInTx, deleteWatchFolderInTx } from "@/lib/drive/folder-queue";
const h = vi.hoisted(() => ({ client: null as any }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return h.client; } }));
import { ensureDailyRows } from "@/lib/posts/ensure-daily-rows";
const db = makeTestPrisma();
const importer = makeTestPrisma();
const prefix = `daily-move-${process.pid}-${Date.now()}`;
let sequence = 0;
let userId: string;
let campaignId: string;
let folder: Awaited<ReturnType<typeof db.driveWatchFolder.create>>;
const day = "2030-06-01";
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
beforeEach(async () => {
  userId = `${prefix}-${++sequence}`;
  campaignId = `${userId}-source`;
  await db.user.create({ data: { id: userId, email: `${userId}@ripple.test` } });
  await db.campaign.create({ data: { id: campaignId, userId, name: "Source", dailyVideos: 1 } });
  const account = await db.connectedAccount.create({ data: { userId, campaignId, platform: "INSTAGRAM", platformUserId: userId, username: "qa", accessToken: "qa-token" } });
  folder = await db.driveWatchFolder.create({ data: { userId, campaignId, folderId: "first", folderName: "First", isActive: true, postToAccountIds: [account.id], createdAt: new Date("2029-12-31T00:00:00Z") } });
  h.client = db;
});
afterEach(async () => { h.client = db; await db.user.deleteMany({ where: { id: userId } }); });
afterAll(async () => { await Promise.all([db.$disconnect(), importer.$disconnect()]); });
const generate = () => ensureDailyRows({ userId, today: day, tzOffsetMinutes: 0 });
it("rejects an archived source captured in a stale list, including retry", async () => {
  const snapshot = latch();
  const resume = latch();
  let once = true;
  h.client = db.$extends({ query: { campaign: { async findMany({ args, query }) {
    const rows = await query(args);
    if (once) { once = false; snapshot.resolve(); await resume.promise; }
    return rows;
  } } } });
  const running = generate();
  await snapshot.promise;
  await importer.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${campaignId} FOR UPDATE`;
    await tx.campaign.update({ where: { id: campaignId }, data: { archivedAt: new Date() } });
  });
  resume.resolve();
  expect(await running).toEqual({ created: 0 });
  expect(await generate()).toEqual({ created: 0 });
  expect(await db.scheduledPost.count({ where: { campaignId } })).toBe(0);
});
it("serializes concurrent import before deficit counting and does not regrow a filled slot", async () => {
  const locked = latch();
  const release = latch();
  const importing = importer.$transaction(async tx => {
    await lockDriveImportSettingsInTx(tx, folder);
    await tx.scheduledPost.create({ data: { userId, campaignId, driveWatchFolderId: folder.id, description: "Imported", scheduledAt: new Date(`${day}T09:00:00Z`), status: "SCHEDULED" } });
    locked.resolve();
    await release.promise;
  }, { timeout: 15000 });
  await locked.promise;
  const generating = generate();
  try {
    // Observe the actual waiting row lock rather than infer it from a sleep.
    await vi.waitFor(async () => {
      const waiting = await db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "User"%FOR UPDATE%'`;
      expect(waiting[0].count).toBeGreaterThan(0);
    }, { timeout: 5000, interval: 20 });
  } finally { release.resolve(); }
  await importing;
  expect(await generating).toEqual({ created: 0 });
  expect(await generate()).toEqual({ created: 0 });
  expect(await db.scheduledPost.count({ where: { campaignId } })).toBe(1);
});
it("stamps sole-folder shells, and a second folder no longer leaves a shell unassigned (F1)", async () => {
  expect(await generate()).toEqual({ created: 1 });
  expect((await db.scheduledPost.findFirstOrThrow({ where: { campaignId } })).driveWatchFolderId).toBe(folder.id);
  await db.scheduledPost.deleteMany({ where: { campaignId } });
  await db.driveWatchFolder.create({ data: { userId, campaignId, folderId: "second", folderName: "Second", createdAt: new Date("2030-01-01T00:00:00Z") } });
  expect(await generate()).toEqual({ created: 1 });
  // Was NULL before F1: claimable by neither folder on a two-folder deal.
  expect((await db.scheduledPost.findFirstOrThrow({ where: { campaignId } })).driveWatchFolderId).toBe(folder.id);
});

it("generation first keeps its sole-folder provenance through a waiting consolidation", async () => {
  const ready = latch();
  const release = latch();
  let reads = 0;
  h.client = db.$extends({ query: { campaign: { async findMany({ args, query }) {
    const rows = await query(args);
    if (++reads === 2) { ready.resolve(); await release.promise; }
    return rows;
  } } } });
  const destinationId = `${campaignId}-destination`;
  await importer.campaign.create({ data: { id: destinationId, userId, name: "Destination" } });
  const generating = generate();
  await ready.promise;
  const moving = importer.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    for (const id of [campaignId, destinationId].sort()) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${id} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "DriveWatchFolder" WHERE id=${folder.id} FOR UPDATE`;
    await tx.campaign.update({ where: { id: campaignId }, data: { archivedAt: new Date() } });
    await tx.driveWatchFolder.update({ where: { id: folder.id }, data: { campaignId: destinationId } });
    await tx.scheduledPost.updateMany({ where: { campaignId }, data: { campaignId: destinationId } });
  }, { timeout: 15000 });
  try {
    await vi.waitFor(async () => {
      const waiting = await db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "User"%FOR UPDATE%'`;
      expect(waiting[0].count).toBeGreaterThan(0);
    }, { timeout: 5000, interval: 20 });
  } finally { release.resolve(); }
  expect(await generating).toEqual({ created: 1 });
  await moving;
  const row = await db.scheduledPost.findFirstOrThrow({ where: { userId } });
  expect(row.campaignId).toBe(destinationId);
  expect(row.driveWatchFolderId).toBe(folder.id);
  expect(await db.scheduledPost.count({ where: { campaignId } })).toBe(0);
});

// ── F1: multi-folder deals get a folder on every shell ──────────────────────
let added = 0;
async function addFolder(name: string, data: { isActive?: boolean } = {}) {
  const account = await db.connectedAccount.create({ data: { userId, campaignId, platform: "TIKTOK", platformUserId: `${userId}-${name}`, username: name, accessToken: "qa-token" } });
  return db.driveWatchFolder.create({ data: { userId, campaignId, folderId: name, folderName: name, isActive: true, postToAccountIds: [account.id], createdAt: new Date(Date.UTC(2030, 0, 1, 0, ++added)), ...data } });
}
async function split(where: object = {}) {
  const rows = await db.scheduledPost.groupBy({ by: ["driveWatchFolderId"], where: { campaignId, ...where }, _count: true });
  return Object.fromEntries(rows.map(r => [String(r.driveWatchFolderId), r._count]));
}
const shell = (scheduledAt: string, data: object = {}) =>
  db.scheduledPost.create({ data: { userId, campaignId, description: "", scheduledAt: new Date(scheduledAt), status: "SCHEDULED", ...data } });
const folderOf = async (id: string) => (await db.scheduledPost.findUniqueOrThrow({ where: { id } })).driveWatchFolderId;
async function waitForUserLockWaiter() {
  await vi.waitFor(async () => {
    const waiting = await db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM "User"%FOR UPDATE%'`;
    expect(waiting[0].count).toBeGreaterThan(0);
  }, { timeout: 5000, interval: 20 });
}

it("deals the deal's (master-synced) target across two folders, re-runs stably, and each folder claims only its own shells", async () => {
  const masterId = `${userId}-master`;
  await db.campaign.create({ data: { id: masterId, userId, name: "Master", isMaster: true, dailyVideos: 5 } });
  await db.campaign.update({ where: { id: campaignId }, data: { masterCampaignId: masterId } });
  const second = await addFolder("second");
  // Target 5 per DEAL (the master's), never 5 per folder or the replica's stale 1.
  expect(await generate()).toEqual({ created: 5 });
  expect(await split()).toEqual({ [folder.id]: 3, [second.id]: 2 });
  expect(await generate()).toEqual({ created: 0 });
  expect(await split()).toEqual({ [folder.id]: 3, [second.id]: 2 });
  const secondShell = await db.scheduledPost.findFirstOrThrow({ where: { campaignId, driveWatchFolderId: second.id } });
  const claim = (f: typeof folder) => db.$transaction(tx => claimDriveSlotInTx(tx, f, { where: { id: secondShell.id, videoId: null }, data: { description: "Planned caption" } }));
  expect((await claim(await db.driveWatchFolder.findUniqueOrThrow({ where: { id: folder.id } }))).count).toBe(0);
  expect((await claim(second)).count).toBe(1);
  expect(await folderOf(secondShell.id)).toBe(second.id);
});

it("repairs today-and-later untouched auto shells across the ACTIVE folders and leaves every other row alone", async () => {
  const second = await addFolder("second");
  const paused = await addFolder("paused", { isActive: false });
  const today = await shell(`${day}T10:00:00Z`);
  // Rows the creator wrote on are never dealt a folder: Drive fills them by
  // caption, inside one folder's scope, so a guessed folder is a wrong pin
  // for good. A dangling one only loses the dead id.
  const typed = await shell(`${day}T11:00:00Z`, { description: "Typed caption" });
  const typedDangling = await shell("2030-06-02T15:00:00Z", { description: "Plan two", driveWatchFolderId: "deleted-folder" });
  const filming = await shell("2030-06-02T16:00:00Z", { creativePhase: "FILMING" });
  const tomorrow1 = await shell("2030-06-02T09:00:00Z");
  const tomorrow2 = await shell("2030-06-02T13:00:00Z", { driveWatchFolderId: "deleted-folder" });
  const past = await shell("2030-05-31T09:00:00Z");
  const cancelled = await shell("2030-06-03T09:00:00Z", { status: "CANCELLED" });
  const onPaused = await shell("2030-06-03T10:00:00Z", { driveWatchFolderId: paused.id });
  const targeted = await shell("2030-06-03T11:00:00Z");
  await db.postTarget.create({ data: { scheduledPostId: targeted.id, connectedAccountId: second.postToAccountIds[0] } });
  const video = await db.video.create({ data: { userId, filename: "clip.mp4", storagePath: `${userId}/clip.mp4`, sizeBytes: 1, mimeType: "video/mp4" } });
  const withVideo = await shell("2030-06-03T12:00:00Z", { videoId: video.id });
  // dailyVideos 1, and today already holds two rows: nothing to create.
  expect(await generate()).toEqual({ created: 0 });
  expect(await folderOf(today.id)).toBe(folder.id);
  expect([await folderOf(tomorrow1.id), await folderOf(tomorrow2.id)]).toEqual([folder.id, second.id]);
  for (const row of [typed, typedDangling, filming, past, cancelled, targeted, withVideo]) expect(await folderOf(row.id)).toBeNull();
  expect(await folderOf(onPaused.id)).toBe(paused.id);
  // The repaired today row now sits in its folder's queue and fills by caption.
  const fill = await db.$transaction(tx => claimDriveSlotInTx(tx, folder, { where: { id: today.id, videoId: null }, data: { hashtags: "#filled" } }));
  expect(fill.count).toBe(1);
});

it("a folder deleted after it was dealt shells: the deal's sole folder can claim them again", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 2 } });
  expect(await generate()).toEqual({ created: 2 });
  expect(await split()).toEqual({ [folder.id]: 1, [second.id]: 1 });
  // A future row the creator captioned on the second folder's share.
  const planned = await shell("2030-06-03T09:00:00Z", { description: "Plan two", driveWatchFolderId: second.id });
  // A raw folder delete (rows left pinned, as DELETE did before it released them):
  // the daily-row run is the backstop that clears the dead id.
  await db.driveWatchFolder.delete({ where: { id: second.id } });
  expect(await generate()).toEqual({ created: 0 });
  expect(await split()).toEqual({ [folder.id]: 1, null: 2 });
  const sole = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: folder.id } });
  const orphaned = await db.scheduledPost.findMany({ where: { campaignId, driveWatchFolderId: null }, select: { id: true } });
  expect(orphaned.map(r => r.id)).toContain(planned.id);
  for (const { id } of orphaned) {
    const claim = await db.$transaction(tx => claimDriveSlotInTx(tx, sole, { where: { id, videoId: null }, data: { hashtags: "#filled" } }));
    expect(claim.count).toBe(1);
  }
});

async function claimable(f: { id: string }, ids: string[]) {
  const live = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: f.id } });
  for (const id of ids) {
    const claim = await db.$transaction(tx => claimDriveSlotInTx(tx, live, { where: { id, videoId: null }, data: { hashtags: "#filled" } }));
    expect(claim.count, id).toBe(1);
  }
}

it("DELETE hands a folder's unfilled rows straight back: the sole folder claims them with no daily-row run in between", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 2 } });
  expect(await generate()).toEqual({ created: 2 });
  const dealt = (await db.scheduledPost.findFirstOrThrow({ where: { campaignId, driveWatchFolderId: second.id } })).id;
  const planned = await shell("2030-06-03T09:00:00Z", { description: "Plan two", driveWatchFolderId: second.id });
  const overdue = await shell("2030-05-20T09:00:00Z", { driveWatchFolderId: second.id });
  const video = await db.video.create({ data: { userId, filename: "clip.mp4", storagePath: `${userId}/clip.mp4`, sizeBytes: 1, mimeType: "video/mp4" } });
  const filled = await shell("2030-06-04T09:00:00Z", { driveWatchFolderId: second.id, videoId: video.id });
  await db.$transaction(tx => deleteWatchFolderInTx(tx, second));
  expect(await db.driveWatchFolder.count({ where: { id: second.id } })).toBe(0);
  // The worker imports before anyone opens the planner: no ensureDailyRows here.
  for (const id of [dealt, planned.id, overdue.id]) expect(await folderOf(id)).toBeNull();
  await claimable(folder, [dealt, planned.id, overdue.id]);
  // A filled row keeps where its video came from.
  expect(await folderOf(filled.id)).toBe(second.id);
});

it("DELETE on a deal that no longer generates rows (daily target 0) still hands them back", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 2 } });
  expect(await generate()).toEqual({ created: 2 });
  const dealt = (await db.scheduledPost.findFirstOrThrow({ where: { campaignId, driveWatchFolderId: second.id } })).id;
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 0 } });
  await db.$transaction(tx => deleteWatchFolderInTx(tx, second));
  // Ineligible: the daily-row run filters this deal out before its own clear.
  expect(await generate()).toEqual({ created: 0 });
  expect(await folderOf(dealt)).toBeNull();
  await claimable(folder, [dealt]);
});

it("a sole folder deleted and replaced: the new folder can claim the old folder's open rows", async () => {
  expect(await generate()).toEqual({ created: 1 });
  const planned = await shell("2030-06-03T09:00:00Z", { description: "Plan", driveWatchFolderId: folder.id });
  await db.driveWatchFolder.delete({ where: { id: folder.id } });
  expect(await generate()).toEqual({ created: 0 });
  expect(await split()).toEqual({ null: 2 });
  const replacement = await addFolder("replacement");
  for (const id of [planned.id, (await db.scheduledPost.findFirstOrThrow({ where: { campaignId, scheduledAt: { lt: new Date("2030-06-02T00:00:00Z") } } })).id]) {
    const claim = await db.$transaction(tx => claimDriveSlotInTx(tx, replacement, { where: { id, videoId: null }, data: { hashtags: "#filled" } }));
    expect(claim.count).toBe(1);
  }
});

it("reads the folder set only after the owner lock: a folder added and a folder paused while it waits both count", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 4 } });
  const locked = latch();
  const release = latch();
  let third = "";
  const holding = importer.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${campaignId} FOR UPDATE`;
    await tx.driveWatchFolder.update({ where: { id: second.id }, data: { isActive: false } });
    third = (await tx.driveWatchFolder.create({ data: { userId, campaignId, folderId: "third", folderName: "Third", isActive: true, createdAt: new Date("2031-01-01T00:00:00Z") } })).id;
    locked.resolve();
    await release.promise;
  }, { timeout: 15000 });
  await locked.promise;
  const generating = generate();
  try { await waitForUserLockWaiter(); } finally { release.resolve(); }
  await holding;
  expect(await generating).toEqual({ created: 4 });
  expect(await split()).toEqual({ [folder.id]: 2, [third]: 2 });
});

it("two generators at once create the deal's target once, with the same split", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 5 } });
  const results = await Promise.all([generate(), generate(), ensureDailyRows({ userId, today: day, tzOffsetMinutes: 0 })]);
  expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(5);
  expect(await split()).toEqual({ [folder.id]: 3, [second.id]: 2 });
});

it("a failure after the repair rolls the repair back too, and a retry converges", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 3 } });
  const orphan = await shell(`${day}T08:00:00Z`);
  const fn = `qa_refuse_${sequence}_${process.pid}`;
  await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa insert refused'; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON "ScheduledPost" FOR EACH ROW WHEN (NEW."campaignId" = '${campaignId}') EXECUTE FUNCTION ${fn}()`);
  try {
    await expect(generate()).rejects.toThrow(/qa insert refused/);
    expect(await folderOf(orphan.id)).toBeNull();
    expect(await db.scheduledPost.count({ where: { campaignId } })).toBe(1);
  } finally {
    await db.$executeRawUnsafe(`DROP TRIGGER ${fn} ON "ScheduledPost"`);
    await db.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
  }
  expect(await generate()).toEqual({ created: 2 });
  expect(await folderOf(orphan.id)).toBe(folder.id);
  expect(await split()).toEqual({ [folder.id]: 2, [second.id]: 1 });
});

it("buckets repaired shells by the caller's New York day on the fall-back Sunday", async () => {
  const second = await addFolder("second");
  await db.campaign.update({ where: { id: campaignId }, data: { dailyVideos: 2 } });
  // 2030-11-03 is the America/New_York fall-back Sunday; after 02:00 the
  // browser reports offset 300 (EST). 04:30Z on Nov 4 is 23:30 Nov 3 local,
  // 05:30Z is 00:30 Nov 4 local: two different days, one UTC date.
  const lateTonight = await shell("2030-11-04T04:30:00Z");
  const afterMidnight = await shell("2030-11-04T05:30:00Z");
  expect(await ensureDailyRows({ userId, today: "2030-11-03", tzOffsetMinutes: 300 })).toEqual({ created: 1 });
  expect(await folderOf(lateTonight.id)).toBe(folder.id);
  expect(await folderOf(afterMidnight.id)).toBe(folder.id);
  const created = await db.scheduledPost.findFirstOrThrow({ where: { campaignId, id: { notIn: [lateTonight.id, afterMidnight.id] } } });
  expect(created.driveWatchFolderId).toBe(second.id);
  expect(created.scheduledAt.toISOString()).toBe("2030-11-03T20:00:00.000Z"); // slot 1 of 2 = 15:00 EST
  // Spring forward (offset 240, EDT): the day's shells still land inside the
  // window and split across both folders.
  expect(await ensureDailyRows({ userId, today: "2030-03-10", tzOffsetMinutes: 240 })).toEqual({ created: 2 });
  expect(await split({ scheduledAt: { gte: new Date("2030-03-10T04:00:00Z"), lt: new Date("2030-03-11T04:00:00Z") } })).toEqual({ [folder.id]: 1, [second.id]: 1 });
});
