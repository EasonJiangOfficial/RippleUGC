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
 * PlatformPost rows on this creator's MEMBER-VISIBLE accounts (this brand's
 * campaign + the member's personal/no-campaign accounts — the same lens as
 * the Videos ledger; see lib/brand/member-visibility.ts). Another brand's
 * campaign accounts can never match the scope (#244), so we never read
 * another brand's or creator's data.
 *
 * Timezone: all bucketing + range boundaries are UTC (see lib/brand/creator-
 * cadence.ts), matching the rest of the creator-detail API.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import {
  dedupVideos,
  representativeDateInRange,
  type RawPlatformPost,
} from "@/lib/brand/creator-videos";
import {
  buildCadence,
  resolveDateRange,
  parsePreset,
  isValidDayKey,
  type CadencePost,
} from "@/lib/brand/creator-cadence";
import { memberVisibleAccountWhere } from "@/lib/brand/member-visibility";

type Params = { params: Promise<{ id: string }> };

/** Calendar window: ~6 months back, enough to read seasonal cadence. */
const CALENDAR_DAYS = 182;

/**
 * Oldest `?day` we will resolve. A very old picked day would push the fetch
 * window (range.start) arbitrarily far back, turning the PlatformPost query
 * into an unbounded history scan. Two years is well past any cadence anyone
 * reads; older than this is rejected with a 400.
 */
const MAX_DAY_AGE_MS = 2 * 365 * 24 * 60 * 60 * 1000;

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

  // Reject a picked day older than the sane window — it would push the fetch
  // range arbitrarily far back into an unbounded history scan. Only enforce
  // this when the `day` preset is ACTUALLY in effect: for today/week/month,
  // `resolveDateRange` ignores `dayKey` entirely and it never widens the fetch
  // window, so a stale/leftover `?day` must NOT block those requests.
  if (preset === "day" && dayKey) {
    const picked = new Date(`${dayKey}T00:00:00.000Z`);
    if (now.getTime() - picked.getTime() > MAX_DAY_AGE_MS) {
      return NextResponse.json(
        { error: "Selected day is too far in the past" },
        { status: 400 },
      );
    }
  }

  const calendarStart = new Date(now);
  calendarStart.setUTCDate(calendarStart.getUTCDate() - (CALENDAR_DAYS - 1));
  calendarStart.setUTCHours(0, 0, 0, 0);
  // Calendar inclusivity is day-granular (matching buildCadence, which buckets
  // by UTC day key through `now`'s day): a post later TODAY than the wall clock
  // still belongs to the current day's cell.
  const calendarEnd = new Date(now);
  calendarEnd.setUTCHours(23, 59, 59, 999);

  // The selected date-filter range (may be older than the calendar window —
  // we fetch from min(calendarStart, rangeStart) so both are covered by one
  // query). The upper bound is the END of the current UTC day: that covers the
  // whole calendar (through today) and the filter range, while still bounding
  // the scan — a future "today"/"week"/"month" range end never widens it past
  // today (no post can be in the future), and an old picked-day only moves the
  // LOWER bound. This is the second index bound the DB needs to avoid a scan.
  const range = resolveDateRange(preset, now, dayKey);
  const fetchFrom =
    range.start.getTime() < calendarStart.getTime()
      ? range.start
      : calendarStart;
  const fetchTo = calendarEnd;

  // Only posts on this creator's MEMBER-VISIBLE accounts — this brand's
  // campaign plus the member's personal/no-campaign accounts, another
  // brand's campaign accounts structurally excluded (the same lens as the
  // Videos ledger and the page's metrics route; previously campaign-only,
  // which left the cadence calendar empty for members whose accounts live
  // on their personal campaign). Bound BOTH ends so the DB uses both index
  // bounds (no unbounded scan).
  const visibleAccountWhere = memberVisibleAccountWhere(creatorId, campaign.id);
  const rows = await prisma.platformPost.findMany({
    where: {
      connectedAccount: visibleAccountWhere,
      postedAt: { gte: fetchFrom, lte: fetchTo },
      // "Mark Irrelevant" (brand lens): disowned posts drop out of the
      // brand's cadence calendar + date-filtered video list.
      markedIrrelevantAt: null,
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

  // Backfill cross-platform siblings that fall OUTSIDE the fetch window.
  //
  // The window above is bounded (~182 days, widened by an old picked day) to
  // avoid an unbounded scan. But a cross-posted UnifiedVideo can have one
  // platform inside the window and a sibling posted BEFORE fetchFrom. With only
  // the in-window row loaded, dedup would mis-group that row — treating it as a
  // standalone post or picking the wrong representative (e.g. a low-viewed
  // in-window platform instead of the higher-viewed out-of-window one), and
  // mis-summing engagement. So for every in-window row that belongs to a
  // UnifiedVideo group, fetch the group's OTHER rows by `unifiedVideoId`, then
  // merge them in (de-duplicating by post id) before dedup. This stays bounded:
  // we only fetch siblings for the in-window groups, not all of history.
  const inWindowUnifiedIds = Array.from(
    new Set(
      rows.flatMap((r) =>
        r.unifiedVideoLink?.unifiedVideoId
          ? [r.unifiedVideoLink.unifiedVideoId]
          : [],
      ),
    ),
  );

  const allRows = [...rows];
  if (inWindowUnifiedIds.length > 0) {
    const seenIds = new Set(rows.map((r) => r.id));
    const siblings = await prisma.platformPost.findMany({
      where: {
        // Same no-IDOR member-visible scope as the window query above.
        connectedAccount: visibleAccountWhere,
        unifiedVideoLink: { unifiedVideoId: { in: inWindowUnifiedIds } },
        // Same brand-lens filter as the main window query (the irrelevant
        // flag propagates group-wide, so consistent here by construction).
        markedIrrelevantAt: null,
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
    });
    for (const s of siblings) {
      if (!seenIds.has(s.id)) {
        seenIds.add(s.id);
        allRows.push(s);
      }
    }
  }

  const raw: RawPlatformPost[] = allRows.map((r) => ({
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
  // cross-platform group (best platform represents it). Each in-window video's
  // group is now COMPLETE (siblings backfilled above), so the representative /
  // engagement / dedup are correct even when a sibling was outside the window.
  const deduped = dedupVideos(raw);

  // Calendar heatmap — bucket each deduped video on the day a member actually
  // posted within the calendar window (not just the best-viewed platform's
  // day). A cross-post whose best platform is outside the window but whose
  // other platform is inside still counts — once, on the in-window day. A video
  // with no member in the window is dropped (an old "day" filter pulled it in).
  const cadencePosts: CadencePost[] = [];
  for (const v of deduped) {
    const at = representativeDateInRange(v, calendarStart, calendarEnd);
    if (at) cadencePosts.push({ postedAt: at });
  }
  const cadence = buildCadence(cadencePosts, calendarStart, now);

  // Date-filtered video list for the selected range. A cross-post counts when
  // ANY member is in range; the displayed date is that in-range member's
  // postedAt (so the best-viewed platform landing on a different UTC day never
  // silently drops the whole video).
  const videos = deduped
    .flatMap((v) => {
      const at = representativeDateInRange(v, range.start, range.end);
      if (!at) return [];
      return [
        {
          videoId: v.videoId,
          platform: v.platform,
          platforms: v.platforms,
          views: v.views,
          engagement: v.engagement,
          thumbnail: v.thumbnail,
          postedAt: at.toISOString(),
        },
      ];
    })
    // Sort by the DISPLAYED (in-range representative) date — ISO strings sort
    // chronologically — so list position matches the date shown on each row
    // (a cross-post whose best platform is outside the range no longer sits in
    // the wrong slot relative to its shown date).
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt));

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
