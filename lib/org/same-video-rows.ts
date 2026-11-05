/** Shared PlatformPost projection for creator totals and the Videos card. */
import type { Prisma } from "@prisma/client";
import { groupSameVideo, type SameVideoGroup, type SameVideoInputRow } from "@/lib/org/video-group";

/** Keep every identity edge: a provider twin can carry a different video link. */
export const SAME_VIDEO_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  connectedAccountId: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  connectedAccount: { select: { userId: true, username: true, campaignId: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
} satisfies Prisma.PlatformPostSelect;

/** Selected rows, allowing legacy null metrics and dates at the read boundary. */
export interface SameVideoPostRow {
  id: string;
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  connectedAccountId: string | null;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  savedCount: number | null;
  postedAt: Date | null;
  connectedAccount: { userId: string; username: string | null; campaignId: string | null };
  unifiedVideoLink: { unifiedVideoId: string } | null;
  scheduledPostTarget: { scheduledPostId: string } | null;
  facebookCrosspostTarget: { scheduledPostId: string } | null;
}

/** Flatten exactly the edges the Videos card groups, with null metrics as zero. */
export function toSameVideoRow(p: SameVideoPostRow): SameVideoInputRow {
  return {
    id: p.id,
    platform: p.platform,
    platformPostId: p.platformPostId,
    permalinkUrl: p.permalinkUrl,
    connectedAccountId: p.connectedAccountId ?? null,
    campaignId: p.connectedAccount.campaignId ?? null,
    viewCount: p.viewCount ?? 0,
    likeCount: p.likeCount ?? 0,
    commentCount: p.commentCount ?? 0,
    shareCount: p.shareCount ?? 0,
    savedCount: p.savedCount ?? 0,
    postedAt: p.postedAt,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    scheduledPostId:
      p.scheduledPostTarget?.scheduledPostId ??
      p.facebookCrosspostTarget?.scheduledPostId ??
      null,
  };
}

/**
 * Group selected rows into videos, keeping each row's raw select on `raw` so
 * a drill-down can read the representative's mediaUrl / caption.
 */
export function groupSameVideoRows<P extends SameVideoPostRow>(
  rows: readonly P[],
): SameVideoGroup<SameVideoInputRow & { raw: P }>[] {
  return groupSameVideo(rows.map((raw) => ({ ...toSameVideoRow(raw), raw })));
}
