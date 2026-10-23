import { afterAll, beforeAll, expect, it } from "vitest";
import { makeTestPrisma } from "./db";
import { claimDriveSlotInTx, driveFolderQueueWhere } from "@/lib/drive/folder-queue";
import { assertPublishContextCurrent, PublishContextChangedError } from "@/lib/posting/publish-context";
import { verifyTargetCampaignIntact } from "@/lib/publish-guard";
import { rollbackSlotClaimArgs } from "@/lib/drive/slot-fill";
import { lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";

const db = makeTestPrisma();
const importer = makeTestPrisma();
const prefix = `account-sets-${process.pid}-${Date.now()}`;
const userId = `${prefix}-user`;
const campaignId = `${prefix}-deal`;
const destinationId = `${prefix}-destination`;
let folders: Awaited<ReturnType<typeof db.driveWatchFolder.findMany>>;
let accountIds: string[];
beforeAll(async () => {
  await db.user.create({ data: { id: userId, email: `${prefix}@ripple.test`, role: "CREATOR" } });
  await db.campaign.createMany({ data: [campaignId, destinationId].map(id => ({ id, userId, name: id })) });
  accountIds = [];
  for (const channel of ["first", "second"]) {
    const ids: string[] = [];
    for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const) {
      const account = await db.connectedAccount.create({ data: { userId, campaignId, platform, platformUserId: `${channel}-${platform}`, username: channel, accessToken: "encrypted-qa-fixture", provider: "POST_FOR_ME" } });
      ids.push(account.id);
    }
    accountIds.push(...ids);
    await db.driveWatchFolder.create({ data: { userId, campaignId, folderId: channel, folderName: channel, postToAccountIds: ids, isActive: true } });
  }
  folders = await db.driveWatchFolder.findMany({ where: { campaignId }, orderBy: { folderId: "asc" } });
});
afterAll(async () => {
  await db.user.deleteMany({ where: { id: userId } });
  await Promise.all([db.$disconnect(), importer.$disconnect()]);
});
it("keeps six same-platform accounts and two folders on one deal, with independent queue ownership", async () => {
  expect(await db.connectedAccount.count({ where: { campaignId } })).toBe(6);
  expect(folders).toHaveLength(2);
  const scheduledAt = new Date("2030-06-01T16:00:00Z");
  for (const folder of folders) {
    await db.scheduledPost.create({ data: { userId, campaignId, driveWatchFolderId: folder.id, description: "Same filename", scheduledAt, status: "SCHEDULED" } });
    const lockedAccounts = await db.$transaction(tx => lockDriveImportSettingsInTx(tx, folder));
    expect(lockedAccounts.map(account => account.id).sort()).toEqual([...folder.postToAccountIds].sort());
    expect(lockedAccounts.some(account => folders.find(sibling => sibling.id !== folder.id)!.postToAccountIds.includes(account.id))).toBe(false);
  }
  const unknown = await db.scheduledPost.create({ data: { userId, campaignId, description: "Same filename", scheduledAt, status: "SCHEDULED" } });
  for (const folder of folders) {
    const queue = await db.scheduledPost.findMany({ where: { campaignId, ...driveFolderQueueWhere(folder, true) } });
    expect(queue).toHaveLength(1);
    expect(queue[0].driveWatchFolderId).toBe(folder.id);
    expect(queue[0].id).not.toBe(unknown.id);
  }
  expect(await db.scheduledPost.count({ where: { campaignId, ...driveFolderQueueWhere(folders[0], false) } })).toBe(2);
});
it("rejects duplicate folder attachment without losing existing settings or cursors", async () => {
  const first = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: folders[0].id } });
  await expect(db.driveWatchFolder.create({ data: { userId, campaignId, folderId: first.folderId, folderName: "duplicate", postToAccountIds: accountIds } })).rejects.toMatchObject({ code: "P2002" });
  expect(await db.driveWatchFolder.findUnique({ where: { id: first.id } })).toEqual(first);
});
it("serializes a deal move against an in-flight import and rejects its stale snapshot", async () => {
  const captured = folders[0];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let moved!: () => void;
  const ready = new Promise<void>(resolve => { moved = resolve; });
  const mover = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.campaign.update({ where: { id: campaignId }, data: { archivedAt: new Date() } });
    await tx.driveWatchFolder.update({ where: { id: captured.id }, data: { campaignId: destinationId } });
    await tx.connectedAccount.updateMany({ where: { id: { in: captured.postToAccountIds } }, data: { campaignId: destinationId } });
    moved();
    await held;
  }, { timeout: 10_000 });
  await ready;
  let pid!: number;
  let started!: () => void;
  const beginning = new Promise<void>(resolve => { started = resolve; });
  const importing = importer.$transaction(async tx => {
    const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    pid = backend.pid; started();
    return lockDriveImportSettingsInTx(tx, captured);
  }, { timeout: 10_000 });
  const rejection = expect(importing).rejects.toThrow("changed");
  await beginning;
  let waiting = false;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      const locks = await db.$queryRaw<Array<{ wait_event_type: string | null }>>`SELECT wait_event_type FROM pg_stat_activity WHERE pid=${pid}`;
      if (locks[0]?.wait_event_type === "Lock") { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  } finally { release(); }
  await mover;
  await rejection;
  expect(waiting).toBe(true);
  expect(await db.connectedAccount.count({ where: { campaignId: destinationId } })).toBe(3);
  expect((await db.driveWatchFolder.findUniqueOrThrow({ where: { id: captured.id } })).postToAccountIds).toEqual(captured.postToAccountIds);
  expect(await db.scheduledPost.count({ where: { campaignId } })).toBe(3);
});


it("an unchanged destination folder cannot claim an incoming sibling queue after topology changes", async () => {
  const a = `${prefix}-topology-a`, b = `${prefix}-topology-b`;
  await db.campaign.createMany({ data: [a, b].map(id => ({ id, userId, name: id })) });
  const first = await db.driveWatchFolder.create({ data: { userId, campaignId: a, folderId: "topology-first", folderName: "First", postToAccountIds: [], isActive: true } });
  const second = await db.driveWatchFolder.create({ data: { userId, campaignId: b, folderId: "topology-second", folderName: "Second", postToAccountIds: [], isActive: true } });
  const incoming = await db.scheduledPost.create({ data: { userId, campaignId: b, driveWatchFolderId: second.id, description: "Same filename", scheduledAt: new Date(), status: "SCHEDULED" } });
  // Destination poll captured a single-folder topology before I/O.
  const staleSingleScope = driveFolderQueueWhere(first, false);
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.driveWatchFolder.update({ where: { id: second.id }, data: { campaignId: a } });
    await tx.scheduledPost.update({ where: { id: incoming.id }, data: { campaignId: a } });
  });
  expect(await db.driveWatchFolder.findUnique({ where: { id: first.id } })).toEqual(first);
  expect(await db.scheduledPost.count({ where: { id: incoming.id, ...staleSingleScope } })).toBe(0);
  const claim = await db.$transaction(tx => claimDriveSlotInTx(tx, first, { where: { id: incoming.id, videoId: null }, data: { description: "Wrong folder claimed me" } }));
  expect(claim.count).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: incoming.id } })).driveWatchFolderId).toBe(second.id);
});
it("failed fills restoreNULL provenance so a subsequent explicit sibling target remains eligible", async () => {
  const folder = await db.driveWatchFolder.findUniqueOrThrow({ where: { id: folders[1].id } });
  const video = await db.video.create({ data: { userId, filename: "failed.mp4", storagePath: `${prefix}/failed.mp4`, sizeBytes: BigInt(1), mimeType: "video/mp4" } });
  const original = await db.scheduledPost.create({ data: { userId, campaignId, description: "Failed fill", scheduledAt: new Date(), status: "SCHEDULED" } });
  await db.scheduledPost.update({ where: { id: original.id }, data: { videoId: video.id, driveWatchFolderId: "temporary-folder" } });
  await db.scheduledPost.updateMany(rollbackSlotClaimArgs({ slot: { ...original, targets: [] }, videoId: video.id }));
  await db.postTarget.create({ data: { scheduledPostId: original.id, connectedAccountId: folder.postToAccountIds[0] } });
  expect(await db.scheduledPost.count({ where: { id: original.id, ...driveFolderQueueWhere(folder, true) } })).toBe(1);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: original.id } })).driveWatchFolderId).toBeNull();
});
it("publisher claim detects a completed atomic move without changing a target or job", async () => {
  const post = await db.scheduledPost.create({ data: { userId, campaignId, publishJobId: `${prefix}-job`, description: "Move before claim", scheduledAt: new Date(), status: "SCHEDULED" } });
  const target = await db.postTarget.create({ data: { scheduledPostId: post.id, connectedAccountId: folders[0].postToAccountIds[0], status: "FAILED" } });
  await db.scheduledPost.update({ where: { id: post.id }, data: { campaignId: destinationId } });
  await expect(importer.$transaction(tx => assertPublishContextCurrent(tx, post.id, campaignId))).rejects.toBeInstanceOf(PublishContextChangedError);
  expect((await db.postTarget.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("FAILED");
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishJobId).toBe(post.publishJobId);
});

it("fresh publish preflight accepts an atomic move but refuses account-only moves and deletion", async () => {
  const post = await db.scheduledPost.create({ data: { userId, campaignId: destinationId, description: "Fresh policy", scheduledAt: new Date(), status: "SCHEDULED" } });
  const accountId = folders[0].postToAccountIds[0];
  await expect(db.$transaction(async tx => {
    await assertPublishContextCurrent(tx, post.id, destinationId);
    return verifyTargetCampaignIntact(destinationId, accountId, tx);
  })).resolves.toEqual({ intact: true });
  // Account alone moves while the post remains on its original deal.
  await db.connectedAccount.update({ where: { id: accountId }, data: { campaignId } });
  const mismatch = await db.$transaction(async tx => {
    await assertPublishContextCurrent(tx, post.id, destinationId);
    return verifyTargetCampaignIntact(destinationId, accountId, tx);
  });
  expect(mismatch.intact).toBe(false);
  const deletedId = `${prefix}-deleted`;
  await db.campaign.create({ data: { id: deletedId, userId, name: "Deleted" } });
  const deletingPost = await db.scheduledPost.create({ data: { userId, campaignId: deletedId, description: "Dissolved", scheduledAt: new Date(), status: "SCHEDULED" } });
  await db.campaign.delete({ where: { id: deletedId } });
  // Null dissolution must reach the original integrity refusal, never restart
  // as an orphaned, campaign-less publisher that would skip that refusal.
  const deleted = await db.$transaction(async tx => {
    await assertPublishContextCurrent(tx, deletingPost.id, deletedId);
    return verifyTargetCampaignIntact(deletedId, accountId, tx);
  });
  expect(deleted.intact).toBe(false);
});
