/**
 * GET /api/videos — list all videos for the authenticated user
 * DELETE /api/videos?id=xxx — delete a video and its storage object
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import { routeHandler } from "@/lib/api/json-boundary";
import { revokeReviewLinksForVideo } from "@/lib/review-link/token";
import { TRIAL_COUNTED_POST_STATUSES } from "@/lib/trial-posts";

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
    select: { id: true, storagePath: true, thumbnailPath: true },
  });
  if (!video) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // ── A SETTLED POST IS NOT DELETABLE THROUGH ITS VIDEO ───────────────────
  // `DELETE /api/posts/[id]` already 409s on PUBLISHED / PARTIALLY_PUBLISHED.
  // `ScheduledPost.video` is `onDelete: Cascade`, so without this check the
  // video route is an unguarded back door around that refusal: the settled row
  // goes with the video. That row is the trial's ONLY meter — a live COUNT
  // (lib/trial-posts.ts), not a counter — so a trialing creator could delete
  // their five published videos and start the 5-post allowance over, forever.
  // It is also the pay-cycle basis (lib/pay-cycle-service.ts selects the same
  // two statuses). Runs BEFORE the revoke and the storage deletes so a refusal
  // costs nothing.
  const settledPosts = await prisma.scheduledPost.count({
    where: {
      videoId: video.id,
      status: { in: [...TRIAL_COUNTED_POST_STATUSES] },
    },
  });
  if (settledPosts > 0) {
    return NextResponse.json(
      {
        error:
          "Published posts cannot be deleted. Remove live targets from the post detail page if needed.",
      },
      { status: 409 },
    );
  }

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

  await deleteStorageObject(video.storagePath);
  if (video.thumbnailPath) {
    await deleteStorageObject(video.thumbnailPath).catch(() => {});
  }
  await prisma.video.delete({ where: { id } });

  return NextResponse.json({ success: true });
}

export const DELETE = routeHandler("videos DELETE", deleteHandler);
