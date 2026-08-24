/**
 * The LIVE overlay for a post's reference video.
 *
 * `ScheduledPost.referenceVideo{Type,Id}` is a loose pointer — no foreign key,
 * because the TrendVideo / PublicCreatorVideo row it names can be deleted by
 * ingestion churn. So the snapshot on the post renders the card, and this is
 * the best-effort lookup for the parts a snapshot never captured: the
 * third-party creator's handle, the original's hook, when it was posted, and
 * the metrics the owner asked for ("if there's a reference video attached to
 * this page then it should show up with the stats").
 *
 * FAILS SOFT ON PURPOSE. A missing row, a wrong type, or a database error all
 * return null, and the page then shows the reference with no numbers rather
 * than 500ing a decision surface over a nice-to-have.
 *
 * PRIVACY: both tables describe ALREADY-PUBLIC third-party posts, and the
 * selects below name only columns that are visible on the original permalink
 * to anyone with the URL. `creatorHandle` here is that third party — never a
 * RippleUGC creator, never a ConnectedAccount.
 */
import { prisma } from "@/lib/prisma";
import type { ReferenceLiveStats } from "./public-view";

export async function loadReferenceStats(
  type: string | null,
  id: string | null,
): Promise<ReferenceLiveStats | null> {
  if (!id) return null;
  try {
    if (type === "TREND_VIDEO") {
      const v = await prisma.trendVideo.findUnique({
        where: { id },
        select: {
          creatorHandle: true,
          hook: true,
          postedAt: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
        },
      });
      return v ?? null;
    }
    if (type === "PUBLIC_CREATOR_VIDEO") {
      const v = await prisma.publicCreatorVideo.findUnique({
        where: { id },
        select: {
          hook: true,
          postedAt: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
          // The handle lives on the parent creator row, canonical and public.
          creator: { select: { username: true } },
        },
      });
      if (!v) return null;
      return {
        creatorHandle: v.creator?.username ?? null,
        hook: v.hook,
        postedAt: v.postedAt,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        commentCount: v.commentCount,
      };
    }
    return null;
  } catch {
    return null;
  }
}
