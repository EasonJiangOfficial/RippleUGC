/**
 * Test helper: one row of the dashboard's stats lane (SAME_VIDEO_SELECT), and
 * the predicate that tells that findMany apart from the earnings one.
 */
let seq = 0;

export function statsRow(o: {
  platform: string;
  views: number;
  likes?: number;
  comments?: number;
  platformPostId?: string;
  uv?: string | null;
  postedAt?: Date | null;
  userId?: string;
}) {
  seq += 1;
  const id = `stats-${String(seq).padStart(4, "0")}`;
  return {
    id,
    platform: o.platform,
    platformPostId: o.platformPostId ?? `media-${id}`,
    permalinkUrl: null,
    connectedAccountId: `acc-${id}`,
    viewCount: o.views,
    likeCount: o.likes ?? 0,
    commentCount: o.comments ?? 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: o.postedAt ?? new Date("2026-10-01T12:00:00Z"),
    connectedAccount: { userId: o.userId ?? "user-1", username: null, campaignId: null },
    unifiedVideoLink: o.uv ? { unifiedVideoId: o.uv } : null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
  };
}

/** The stats lane selects the same-video edges; the earnings lane never does. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function isStatsCall(args: any): boolean {
  return args?.select?.permalinkUrl === true;
}
