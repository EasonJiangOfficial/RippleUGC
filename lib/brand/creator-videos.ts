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
 * NO Prisma / Next imports — leaf module, fully unit-testable. (The one import,
 * `selfHealingThumbUrl`, is a pure string helper — no Prisma/Next either.)
 */

import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { metricReported } from "@/lib/platform-metric-support";

/**
 * Max of a share / save count over the copies whose platform REPORTS it (a
 * YouTube 0 means "not reported", so it never competes). 0 when none reports,
 * since `engagement` is a plain sum.
 */
function reportedMax(rows: readonly RawPlatformPost[], metric: "shares" | "saves"): number {
  const pick = (r: RawPlatformPost) => (metric === "shares" ? r.shareCount : r.savedCount);
  return Math.max(0, ...rows.filter((r) => metricReported(r.platform, metric)).map(pick));
}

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
  /**
   * Best platform per count, never the sum over copies: max likes + max
   * comments + max shares + max saves, where shares / saves only count copies
   * whose platform reports that metric (owner 2026-11-03).
   */
  engagement: number;
  /** Best platform's thumbnail/media URL. */
  thumbnail: string | null;
  /** Best platform's postedAt (the canonical post time for the video). */
  postedAt: Date;
  /** All platforms this video was posted to (best-first). */
  platforms: string[];
  /**
   * The postedAt of EVERY member row in the group (every platform this video
   * was cross-posted to). Used by the date-range logic so a cross-post counts
   * on the day a member actually posted — not only the best-viewed platform's
   * day. A cross-post landing on two different UTC days has both here.
   */
  members: Date[];
}

/**
 * Dedup raw PlatformPost rows into one DedupedVideo per UnifiedVideo group (or
 * per standalone post). The best (most-viewed) platform represents the video;
 * engagement takes each count's best platform (max likes + max comments + max
 * shares + max saves), never the sum over copies (owner 2026-11-03);
 * `postedAt` is the best platform's.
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
    const maxOf = (pick: (r: RawPlatformPost) => number) =>
      Math.max(0, ...list.map(pick));
    const engagement =
      maxOf((r) => r.likeCount) +
      maxOf((r) => r.commentCount) +
      reportedMax(list, "shares") +
      reportedMax(list, "saves");
    videos.push({
      videoId: best.unifiedVideoId ?? best.id,
      unifiedVideoId: best.unifiedVideoId,
      platform: best.platform,
      views: best.viewCount,
      engagement,
      // Route through the self-heal /api/thumbnail proxy (keyed by the best
      // platform's PlatformPost id) — best.mediaUrl is an ephemeral IG/TikTok
      // CDN URL that expires in hours, so never emit it raw.
      thumbnail: selfHealingThumbUrl(best.id, "PLATFORM_POST", best.mediaUrl),
      postedAt: best.postedAt,
      platforms: sorted.map((r) => r.platform),
      members: list.map((r) => r.postedAt),
    });
  }

  // Newest first.
  videos.sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());
  return videos;
}

/**
 * Pick the date a deduped video should be counted on FOR A GIVEN inclusive
 * [rangeStart, rangeEnd] window, or `null` when no member of the group falls in
 * the window.
 *
 * Why: dedup collapses a cross-post to its best-VIEWED platform, whose
 * `postedAt` may land on a different UTC day than another platform in the same
 * group. If we date-filtered by the best platform's day alone, a cross-post
 * whose best platform is outside the window but whose OTHER platform is inside
 * would be silently dropped (or counted on the wrong day). This returns the
 * day a member actually posted within the window:
 *   - prefer the canonical (best-viewed) `postedAt` when it is in range, so the
 *     normal case is unchanged, then
 *   - fall back to the EARLIEST in-range member's `postedAt`.
 * Returns `null` when no member is in range (the video is genuinely out of the
 * window and must be dropped). Counts the video exactly ONCE — never twice.
 */
export function representativeDateInRange(
  video: Pick<DedupedVideo, "postedAt" | "members">,
  rangeStart: Date,
  rangeEnd: Date,
): Date | null {
  const lo = rangeStart.getTime();
  const hi = rangeEnd.getTime();
  const inRange = (d: Date) => {
    const t = d.getTime();
    return t >= lo && t <= hi;
  };

  // Keep the canonical day stable when the best platform is itself in range.
  if (inRange(video.postedAt)) return video.postedAt;

  // Otherwise, the earliest member that actually landed in the window.
  let earliest: Date | null = null;
  for (const m of video.members) {
    if (!inRange(m)) continue;
    if (earliest === null || m.getTime() < earliest.getTime()) earliest = m;
  }
  return earliest;
}
