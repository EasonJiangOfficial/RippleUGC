/**
 * GET /api/videos — list all videos for the authenticated user
 * DELETE /api/videos?id=xxx — delete a video and its storage object
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  deleteStorageObject,
  deleteStorageObjects,
  deleteVideoObject,
  listStorageObjects,
  headObject,
} from "@/lib/storage";
import { routeHandler } from "@/lib/api/json-boundary";
import { revokeReviewLinksForVideo } from "@/lib/review-link/token";
import {
  DISMISSED_POST_STATUSES,
  LIVE_PARENT_POST_STATUSES,
  LIVE_POST_TARGET_STATUSES,
} from "@/lib/posts/live-publication";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = req.nextUrl;
  const readyOnly = searchParams.get("ready") === "1";
  const selectedId = readyOnly ? searchParams.get("id") : null;
  if (selectedId) {
    const video = await prisma.video.findFirst({
      where: { id: selectedId, userId: userId!, clipsDeletedAt: null },
      select: { id: true, filename: true, durationSec: true, storagePath: true },
    });
    const object = video ? await headObject(video.storagePath, AbortSignal.timeout(5_000)).catch(() => null) : null;
    if (!video || !object || object.contentLength === 0) {
      return NextResponse.json({ error: "This saved video is unavailable. Choose another video." }, { status: 409 });
    }
    const { id, filename, durationSec } = video;
    return NextResponse.json({ id, filename, durationSec });
  }
  const videos = await prisma.video.findMany({
    where: { userId: userId!, ...(readyOnly ? { clipsDeletedAt: null } : {}) },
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

  return NextResponse.json(readyOnly
    ? videos.map(({ id, filename, durationSec }) => ({ id, filename, durationSec }))
    : videos.map((v) => ({ ...v, sizeBytes: v.sizeBytes.toString() })),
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
  //
  // ⚠️ 2026-08-15 — THE PARENT'S STATUS IS A LAGGING SUMMARY, SO IT IS NOT
  // ENOUGH ON ITS OWN. The guard above reads only the SETTLED parent statuses,
  // and a post stays `PUBLISHING` for the WHOLE fan-out: the worker claims and
  // publishes each PostTarget one at a time, and `publish-summary.ts` holds the
  // parent at PUBLISHING while any target is still processing. A post with
  // target 1 already LIVE on TikTok and target 2 awaiting async confirmation
  // sits there for MINUTES TO HOURS — the stuck-target sweep's quiet period
  // alone is 3 minutes. This is a window, not a millisecond race.
  //
  // Throughout it the settled count was 0, the delete went through, the cascade
  // took the ScheduledPost, and the meter — a live COUNT — dropped by one for a
  // video that is on the internet. Publish, delete mid-flight, repeat: free
  // posting forever, self-serve, on a trial.
  //
  // So ask the question the meter is really about — WAS ANYTHING CONSUMED? —
  // against the row that actually knows: a `PostTarget` at PUBLISHED is content
  // that demonstrably reached a platform, whatever the parent's summary says.
  //
  // ⚠️ AND WHY `TRIAL_COUNTED_POST_STATUSES` IS DELIBERATELY NOT WIDENED TO
  // INCLUDE `PUBLISHING`: that set is SHARED with lib/pay-cycle-service.ts to
  // answer "did this post go out?", and counting an in-flight post there would
  // charge a trial slot AND a pay-cycle entry for a publish that FAILS seconds
  // later — the exact defect lib/trial-posts.ts was rewritten to prevent, and
  // its header forbids it in as many words. This route is asking a DIFFERENT
  // question ("is any of this already public?").
  //
  // ⛳ MOVED TO THE SHARED PREDICATE (publishing-08). That different question
  // now has a name — `LIVE_PARENT_POST_STATUSES` / `LIVE_POST_TARGET_STATUSES`
  // in lib/posts/live-publication.ts, whose whole reason for existing is that
  // the other doors to this destructive write stopped re-deriving it slightly
  // differently. This route was one of the divergent ones twice over: it read
  // the trial set for the parent (missing `PUBLISHING`, which the paragraph
  // above had already identified as the hole) and only `PUBLISHED` for the
  // target (missing `PUBLISHING`, so a target being handed to a platform RIGHT
  // NOW did not block). Both are the shared sets now, and the trial-meter
  // reasoning above is preserved only to record WHY this door must not reuse
  // `TRIAL_COUNTED_POST_STATUSES`.
  //
  // ⛳ AND THE BIGGER HOLE THE SETTLED CHECK NEVER COVERED (publishing-08):
  // A `SCHEDULED` post is not live, not settled, and not in any of those sets —
  // so before this, deleting its video answered `{"success":true}` and the
  // cascade took the post, its targets and its PostLogs with it, while the
  // delayed BullMQ job stayed in Redis to fire later into "[worker] Post … not
  // found (deleted?) — skipping". Nothing told the creator. That is the exact
  // defect `DELETE /api/posts/[id]` already refuses to commit from the other
  // direction (`videoStillUsedBySibling` — it deletes the post and LEAVES the
  // video when a sibling still points at it); this is the same cascade reached
  // through the video instead of the post, and the two now agree: neither door
  // destroys a post the creator still holds.
  //
  // The predicate is `notIn DISMISSED_POST_STATUSES`, not a list of live ones,
  // so a status added to the enum later blocks by default. CANCELLED/REJECTED
  // are exempt because the creator already dismissed those rows — and deleting
  // such a post through `DELETE /api/posts/[id]` still removes the video, so
  // there is always a way out.
  const [livePosts, livePostTargets, attachedPosts] = await Promise.all([
    prisma.scheduledPost.count({
      where: {
        videoId: video.id,
        status: { in: [...LIVE_PARENT_POST_STATUSES] },
      },
    }),
    prisma.postTarget.count({
      where: {
        scheduledPost: { videoId: video.id },
        status: { in: [...LIVE_POST_TARGET_STATUSES] },
      },
    }),
    prisma.scheduledPost.count({
      where: {
        videoId: video.id,
        status: { notIn: [...DISMISSED_POST_STATUSES] },
      },
    }),
  ]);
  if (livePosts > 0 || livePostTargets > 0) {
    return NextResponse.json(
      {
        error:
          "Published posts cannot be deleted. Remove live targets from the post detail page if needed.",
      },
      { status: 409 },
    );
  }
  if (attachedPosts > 0) {
    return NextResponse.json(
      {
        error:
          attachedPosts === 1
            ? "A post is using this video. Delete that post instead — it removes the video with it."
            : `${attachedPosts} posts are using this video. Delete those posts instead — the last one removes the video with it.`,
        reason: "video-attached-to-posts",
        attachedPosts,
      },
      { status: 409 },
    );
  }
  // ponytail: the three counts are read outside a transaction, so a post that
  // attaches this video DURING the handler is not seen and its row still goes
  // with the cascade. Same window, same size and same reasoning as the sibling
  // note in `DELETE /api/posts/[id]` — closing it needs a `FOR UPDATE` on the
  // Video row that every ordinary delete would then pay for, and the loss is
  // one just-created row rather than the eighteen this guard exists to stop.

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
  // The cover is a whole PREFIX, not one object: the published bytes, the
  // uncropped `.src` original, and one rendered crop per framing the creator
  // published with. Deleting only `coverImagePath` left the rest behind the
  // moment covers could be zoomed. Best effort like the thumbnail — a stray
  // cover is wasted bytes, not a leak.
  const coverKeys = await listStorageObjects(
    `covers/${userId}/${video.id}`,
    100,
  ).catch(() => []);
  if (coverKeys.length > 0) {
    await deleteStorageObjects(coverKeys.map((o) => o.key)).catch(() => {});
  } else if (video.coverImagePath) {
    await deleteStorageObject(video.coverImagePath).catch(() => {});
  }
  await prisma.video.delete({ where: { id } });

  return NextResponse.json({ success: true });
}

export const DELETE = routeHandler("videos DELETE", deleteHandler);
