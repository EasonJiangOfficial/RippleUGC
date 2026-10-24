import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
import { lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";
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
  folder = await db.driveWatchFolder.create({ data: { userId, campaignId, folderId: "first", folderName: "First", isActive: true, postToAccountIds: [account.id] } });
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
it("stamps sole-folder shells and leaves an unknown multifolder shell unassigned", async () => {
  expect(await generate()).toEqual({ created: 1 });
  expect((await db.scheduledPost.findFirstOrThrow({ where: { campaignId } })).driveWatchFolderId).toBe(folder.id);
  await db.scheduledPost.deleteMany({ where: { campaignId } });
  await db.driveWatchFolder.create({ data: { userId, campaignId, folderId: "second", folderName: "Second" } });
  expect(await generate()).toEqual({ created: 1 });
  expect((await db.scheduledPost.findFirstOrThrow({ where: { campaignId } })).driveWatchFolderId).toBeNull();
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
