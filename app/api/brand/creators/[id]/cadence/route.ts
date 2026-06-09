/**
 * GET /api/brand/creators/[id]/cadence — per-creator posting cadence + a
 * date-filtered video list for the brand creator-detail page.
 *
 * Returns:
 *   - `cadence` — a continuous, zero-filled UTC day grid (default last ~6
 *     months) for the GitHub-contributions-style calendar heatmap, plus
 *     posts-per-week / posts-per-month rollups and a summary.
 *   - `videos` — the creator's posts filtered to the selected range
 *     (?preset=today|day|week|month, ?day=YYYY-MM-DD), each with
 *     views/engagement/thumbnail/platform/postedAt.
 *
 * Both surfaces dedup by UnifiedVideo (one video per cross-platform group,
 * represented by its best/most-viewed platform) — identical to the earnings
 * breakdown, so a cross-posted video is counted ONCE.
 *
 * Auth/scoping (no IDOR): requireBrandSession + the creator must be a
 * BrandMembership member of the caller's brand, and we only ever read
 * PlatformPost rows on accounts that belong to BOTH this creator AND this
 * brand's single campaign. We never read another brand's or creator's data.
 *
 * Timezone: all bucketing + range boundaries are UTC (see lib/brand/creator-
 * cadence.ts), matching the rest of the creator-detail API.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { dedupVideos, type RawPlatformPost } from "@/lib/brand/creator-videos";
import {
  buildCadence,
  resolveDateRange,
  isWithinRange,
  parsePreset,
  isValidDayKey,
  type CadencePost,
} from "@/lib/brand/creator-cadence";

type Params = { params: Promise<{ id: string }> };

/** Calendar window: ~6 months back, enough to read seasonal cadence. */
const CALENDAR_DAYS = 182;

export async function GET(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id: creatorId } = await params;

  // Creator must be a member of the caller's brand program.
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: brandId!, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "Creator is not a member of your brand" },
      { status: 403 },
    );
  }

  const campaign = await getOrCreateBrandCampaign(brandId!);

  // Parse the filter controls.
  const url = req.nextUrl;
  const preset = parsePreset(url.searchParams.get("preset"));
  const dayParam = url.searchParams.get("day");
  const dayKey = isValidDayKey(dayParam) ? dayParam : null;

  const now = new Date();
  const calendarStart = new Date(now);
  calendarStart.setUTCDate(calendarStart.getUTCDate() - (CALENDAR_DAYS - 1));
  calendarStart.setUTCHours(0, 0, 0, 0);

  // The selected date-filter range (may be older than the calendar window —
  // we fetch from min(calendarStart, rangeStart) so both are covered by one
  // query).
  const range = resolveDateRange(preset, now, dayKey);
  const fetchFrom =
    range.start.getTime() < calendarStart.getTime()
      ? range.start
      : calendarStart;

  // Only posts on accounts that belong to THIS creator AND THIS brand's
  // campaign — the no-IDOR scope (identical to the videos breakdown route).
  const rows = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: creatorId, campaignId: campaign.id },
      postedAt: { gte: fetchFrom },
    },
    select: {
      id: true,
      platform: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      shareCount: true,
      savedCount: true,
      mediaUrl: true,
      postedAt: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
    orderBy: { postedAt: "desc" },
  });

  const raw: RawPlatformPost[] = rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    viewCount: r.viewCount,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    shareCount: r.shareCount,
    savedCount: r.savedCount,
    mediaUrl: r.mediaUrl,
    postedAt: r.postedAt,
    unifiedVideoId: r.unifiedVideoLink?.unifiedVideoId ?? null,
  }));

  // Dedup ONCE — both the calendar and the filtered list count one video per
  // cross-platform group (best platform represents it).
  const deduped = dedupVideos(raw);

  // Calendar heatmap — only the calendar window (a video older than
  // calendarStart but pulled in for an old "day" filter is excluded by
  // buildCadence's range guard).
  const cadencePosts: CadencePost[] = deduped.map((v) => ({
    postedAt: v.postedAt,
  }));
  const cadence = buildCadence(cadencePosts, calendarStart, now);

  // Date-filtered video list for the selected range.
  const videos = deduped
    .filter((v) => isWithinRange(v.postedAt, range))
    .map((v) => ({
      videoId: v.videoId,
      platform: v.platform,
      platforms: v.platforms,
      views: v.views,
      engagement: v.engagement,
      thumbnail: v.thumbnail,
      postedAt: v.postedAt.toISOString(),
    }));

  return NextResponse.json({
    cadence,
    videos,
    filter: {
      preset,
      day: dayKey,
      start: range.start.toISOString(),
      end: range.end.toISOString(),
    },
  });
}
