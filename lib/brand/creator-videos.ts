/**
 * Pure dedup + shaping for the brand creator-detail "videos" surfaces (the
 * date-filtered video list + the cadence calendar). Posts are deduped by
 * UnifiedVideo exactly like the pay-cycle / earnings breakdown
 * (app/api/brand/creators/[id]/videos/route.ts): PlatformPost rows linked under
 * a single `unifiedVideoId` collapse into ONE video, represented by its best
 * (most-viewed) platform; unmatched posts stand alone.
 *
 * Keeping this dedup identical to the earnings breakdown means a cross-posted
 * IG+TikTok video counts as ONE post in the cadence calendar and ONE row in the
 * filtered list — never double-counted.
 *
 * NO Prisma / Next imports — leaf module, fully unit-testable.
 */

/** A raw PlatformPost row as selected by the route (only the fields we need). */
export interface RawPlatformPost {
  id: string;
  platform: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  mediaUrl: string | null;
  postedAt: Date;
  unifiedVideoId: string | null;
}

/** A deduped video (one per UnifiedVideo / standalone post). */
export interface DedupedVideo {
  /** UnifiedVideo id when grouped, else the best platform's PlatformPost id. */
  videoId: string;
  unifiedVideoId: string | null;
  /** Best (most-viewed) platform — the representative for the video. */
  platform: string;
  /** Best platform's view count. */
  views: number;
  /** Sum of likes+comments+shares+saves across all platforms in the group. */
  engagement: number;
  /** Best platform's thumbnail/media URL. */
  thumbnail: string | null;
  /** Best platform's postedAt (the canonical post time for the video). */
  postedAt: Date;
  /** All platforms this video was posted to (best-first). */
  platforms: string[];
}

/**
 * Dedup raw PlatformPost rows into one DedupedVideo per UnifiedVideo group (or
 * per standalone post). The best (most-viewed) platform represents the video;
 * engagement sums across the whole group; `postedAt` is the best platform's.
 */
export function dedupVideos(rows: readonly RawPlatformPost[]): DedupedVideo[] {
  const groups = new Map<string, RawPlatformPost[]>();
  for (const row of rows) {
    const key = row.unifiedVideoId ? `u:${row.unifiedVideoId}` : `s:${row.id}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const videos: DedupedVideo[] = [];
  for (const list of groups.values()) {
    const best = list.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const sorted = [...list].sort((a, b) => b.viewCount - a.viewCount);
    const engagement = list.reduce(
      (s, r) => s + r.likeCount + r.commentCount + r.shareCount + r.savedCount,
      0,
    );
    videos.push({
      videoId: best.unifiedVideoId ?? best.id,
      unifiedVideoId: best.unifiedVideoId,
      platform: best.platform,
      views: best.viewCount,
      engagement,
      thumbnail: best.mediaUrl ?? null,
      postedAt: best.postedAt,
      platforms: sorted.map((r) => r.platform),
    });
  }

  // Newest first.
  videos.sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());
  return videos;
}
