import { prisma } from "@/lib/prisma";
import { headObject } from "@/lib/storage";

/**
 * True when the owner's Video row has no finished object behind it.
 *
 * `POST /api/videos/presign` creates the row BEFORE the client PUTs (see the
 * KNOWN GAP note in app/api/videos/presign/handler.ts), so a row can exist with
 * no bytes. Scheduling such a video is accepted and fails only at publish. This
 * HEAD is the cheap pre-check for callers that schedule from a videoId.
 *
 * It refuses only what it can prove: the object is missing, or its length
 * differs from the declared size. No row, a zero or unknown size, or a storage
 * error returns false, and the publish path stays the final check.
 */
export async function uploadNotFinished(videoId: string, userId: string): Promise<boolean> {
  const video = await prisma.video.findFirst({ where: { id: videoId, userId }, select: { storagePath: true, sizeBytes: true } });
  if (!video) return false;
  let head;
  try { head = await headObject(video.storagePath); } catch { return false; }
  if (!head) return true;
  return head.contentLength !== null && video.sizeBytes > BigInt(0) && BigInt(head.contentLength) !== video.sizeBytes;
}
