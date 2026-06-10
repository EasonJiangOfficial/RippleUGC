/**
 * GET /api/community/posting-calendar?month=YYYY-MM
 *
 * One MONTH of posting activity for the COMMUNITY dashboard's month-grid
 * calendar — the community port of `GET /api/brand/posting-calendar` (the
 * "All Creators Videos Calendar" browser the brand dashboard got first; the
 * owner asked for the same calendar UI on the community side).
 *
 * Query params:
 *   - `month` : "YYYY-MM" — REQUIRED; zod-validated, garbage → 400.
 *
 * Response ({@link MonthCalendarData}):
 *   - `days`               : zero-seeded `{date, count}` for EVERY day of the
 *                            month (an empty month still renders a full grid)
 *   - `firstActivityMonth` : "YYYY-MM" of the org's earliest tracked post (or
 *                            null) — the client clamps ‹ prev nav to it
 *   - `stats`              : `{activeDays, totalPosts, peakDay}` for the month
 *
 * Counting: raw PlatformPost rows per UTC day — identical bucketing to the
 * dashboard trends cadence series, so the month grid and the windowed bars
 * always agree.
 *
 * Community scope: every member-owned, still-connected account counts, across
 * ALL the member's campaigns (NO `campaign.brandId` pin — the "layer above
 * brands" model, matching the community trends cadence series). Money-free.
 *
 * Guarded by `requireCommunityLeader()` (COMMUNITY org owner or team member).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { getCommunityMemberIds } from "@/app/api/community/dashboard/aggregate";
import { toUtcMonthKey } from "@/lib/brand/creator-cadence";
import {
  MONTH_KEY_REGEX,
  buildMonthCalendar,
  monthRangeUtc,
  type MonthCalendarData,
} from "@/lib/brand/posting-calendar";

/** Strict "YYYY-MM" month key — anything else is a 400, never a fallback. */
const monthSchema = z.string().regex(MONTH_KEY_REGEX);

/** The serialized month-calendar response (same shape as the brand route). */
export type CommunityPostingCalendarApiResponse = MonthCalendarData;

export async function GET(req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  // Validate the month BEFORE touching any data. The month drives a DB window,
  // so a malformed value must 400 here — not silently degrade to a broad scan.
  const parsed = monthSchema.safeParse(req.nextUrl.searchParams.get("month"));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'month must be a valid "YYYY-MM" calendar month' },
      { status: 400 },
    );
  }
  const month = parsed.data;

  const memberIds = await getCommunityMemberIds(leader.communityId);

  // A community with no members still gets a FULL zero-seeded month (the grid
  // renders all-gray, never blank) — and no PlatformPost query.
  if (memberIds.length === 0) {
    const empty = buildMonthCalendar([], month);
    const body: MonthCalendarData = {
      month,
      days: empty.days,
      firstActivityMonth: null,
      stats: empty.stats,
    };
    return NextResponse.json(body);
  }

  // COMMUNITY scope: member-owned, still-connected accounts — NO brand pin
  // (a member's posts count across ALL their campaigns/brands).
  const communityScopedAccount = {
    userId: { in: [...memberIds] },
    disconnectedAt: null,
  };

  const { start, end } = monthRangeUtc(month);
  const [monthPosts, firstPost] = await Promise.all([
    // The displayed month's posts — only `postedAt` is needed for bucketing.
    prisma.platformPost.findMany({
      where: {
        connectedAccount: communityScopedAccount,
        postedAt: { gte: start, lte: end },
      },
      select: { postedAt: true },
    }),
    // The org's earliest tracked post EVER (no month filter) — it anchors the
    // ‹ prev nav clamp so the browser can reach all tracked history.
    prisma.platformPost.findFirst({
      where: { connectedAccount: communityScopedAccount },
      orderBy: { postedAt: "asc" },
      select: { postedAt: true },
    }),
  ]);

  const { days, stats } = buildMonthCalendar(monthPosts, month);
  const body: MonthCalendarData = {
    month,
    days,
    firstActivityMonth: firstPost ? toUtcMonthKey(firstPost.postedAt) : null,
    stats,
  };
  return NextResponse.json(body);
}
