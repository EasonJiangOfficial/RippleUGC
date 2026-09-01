/**
 * GET /api/videos — list all videos for the authenticated user
 * DELETE /api/videos?id=xxx — delete a video and its storage object
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject, deleteVideoObject } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { revokeReviewLinksForVideo } from "@/lib/review-link/token";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const videos = await prisma.video.findMany({
    where: { userId: userId! },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: {
      id: true,
      filename: true,
      storagePath: true,
      sizeBytes: true,
      mimeType: true,
      durationSec: true,
      createdAt: true,
    },
  });

  return NextResponse.json(
    videos.map((v) => ({ ...v, sizeBytes: v.sizeBytes.toString() }))
  );
}

async function deleteHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  const video = await prisma.video.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      storagePath: true,
      thumbnailPath: true,
      coverImagePath: true,
    },
  });
  if (!video) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // ── REVOKE THE PUBLIC REVIEW LINKS FIRST ────────────────────────────────
  // Owner-reported: deleting a video left its public review link live, still
  // rendering the page with the video attached. `ScheduledPost.video` is
  // `onDelete: Cascade`, so the happy path takes the post row and its token
  // with it — but the deletes below are NOT atomic and storage goes first. If
  // `video.delete` fails after `deleteStorageObject` succeeded, the post row
  // survives with a non-null `videoId` and a live token, so the resolve-time
  // gate still admits it and an anonymous holder keeps getting the review page
  // for content we just deleted.
  //
  // Revoking up front makes the worst case a DEAD link to a live video instead
  // of a LIVE link to a deleted one. See `revokeReviewLinksForVideo`. This runs
  // before any destructive step precisely so a failure below cannot leave a
  // reachable link; it is not best-effort and is deliberately NOT wrapped in a
  // catch — if we cannot close the public hole, we do not proceed to delete.
  await revokeReviewLinksForVideo(video.id);

  // `deleteVideoObject`, not `deleteStorageObject`: an Instagram publish caches
  // a compatible encode beside the original, and nothing else ever names that
  // key — deleting only `storagePath` bills for it forever.
  await deleteVideoObject(video.storagePath);
  if (video.thumbnailPath) {
    await deleteStorageObject(video.thumbnailPath).catch(() => {});
  }
  // An uploaded published cover is a third object under this video. Best
  // effort like the thumbnail — a stray cover is wasted bytes, not a leak.
  if (video.coverImagePath) {
    await deleteStorageObject(video.coverImagePath).catch(() => {});
  }
  await prisma.video.delete({ where: { id } });

  return NextResponse.json({ success: true });
}

export const DELETE = withJsonErrorBoundary("videos DELETE", deleteHandler);
