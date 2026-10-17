/**
 * Fixtures for __tests__/qa/swello/edge-cancel.db.test.ts (the cancel edge
 * cases K2, K3, K7, K12, K13). The simulator and the world are the shared ones
 * (helpers/boosted-lifecycle.ts); only what that file does not have lives here.
 */
import { randomUUID } from "node:crypto";
import { prisma as db } from "@/lib/prisma";
import type { Platform, PostSeed, World } from "./boosted-lifecycle";

/** A Boosted post on `platforms` only (seedPost always seeds all three). */
export async function seedPostOn(world: World, platforms: readonly Platform[], seed: PostSeed): Promise<{ pid: string }> {
  const pid = `${world.prefix}-post-${randomUUID().slice(0, 8)}`;
  const vid = `${pid}-video`;
  await db.video.create({ data: { id: vid, userId: world.uid, filename: "cut.mp4", storagePath: `${world.prefix}/${vid}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  await db.scheduledPost.create({ data: {
    id: pid, userId: world.uid, campaignId: world.cid, videoId: vid, description: seed.description ?? "Edge cancel fixture", scheduledAt: seed.scheduledAt,
    status: seed.status, publishTransport: seed.publishTransport, premiumRail: true, creatorRequireApproval: seed.creatorRequireApproval ?? true,
  } });
  for (const platform of platforms) {
    await db.postTarget.create({ data: {
      scheduledPostId: pid, connectedAccountId: world.accounts[platform].id, status: seed.status,
      ...(platform === "TIKTOK" ? { swelloUseAccountDefaults: true } : {}),
      ...(platform === "YOUTUBE" ? { swelloUseAccountDefaults: true, youtubeMadeForKids: false } : {}),
    } });
  }
  return { pid };
}

/** The request left and no answer came back (Swello may or may not have acted). */
export const networkTimeout = (): never => { throw new TypeError("synthetic network timeout"); };

/** DELETE /v1/schedule/{content_id} for one content only. */
export const contentPath = (contentId: number) => new RegExp(`^/v1/schedule/${contentId}$`);

/** Rows the shared cleanup does not know about. */
export async function cleanupEdge(world: World | null) {
  if (!world) return;
  await db.adminAccountConnection.deleteMany({ where: { creatorUserId: world.uid } });
  if (world.brand) await db.brandMembership.deleteMany({ where: { brandId: world.brand, creatorId: world.uid } });
}

/** This post's ledger rows by key; a key must never repeat. */
export async function ledgerKeys(userId: string, pid: string) {
  const rows = await db.creditLedgerEntry.findMany({ where: { userId, refType: "SCHEDULED_POST", refId: pid }, select: { type: true, idempotencyKey: true, amountCredits: true } });
  return rows.map(row => ({ type: row.type, key: row.idempotencyKey ?? "", credits: Math.abs(row.amountCredits.toNumber()) }));
}
