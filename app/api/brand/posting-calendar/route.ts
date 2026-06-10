/**
 * GET /api/brand/posting-calendar?month=YYYY-MM
 *
 * One MONTH of posting activity for the brand dashboard's month-grid calendar
 * (the "All Creators Videos Calendar" browser). The dashboard's trends cadence
 * series is WINDOWED (30/90d), so a month-by-month browser needs its own
 * endpoint — this one returns any calendar month across the org's full tracked
 * history without re-aggregating the 16-visual dashboard payload.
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
 * dashboard trends cadence series (`lib/community/dashboard/trends.ts#
 * buildCadence`), so the month grid and the windowed bars always agree.
 *
 * Brand scope (#244 leak guard): every post is sourced ONLY from accounts on
 * THIS brand's campaigns (`connectedAccount.campaign.brandId ===
 * brand.brandId`, `disconnectedAt: null`, `userId` in the brand's member ids —
 * the exact where-clause `aggregateTopCreators` uses), so a creator shared
 * with another brand never leaks that brand's posting activity here.
 *
 * Guarded by `requireBrandSession()` (owner OR team member). A COMMUNITY org
 * is rejected with 403 — it has its own dashboard at `/community/dashboard`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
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

/** The serialized month-calendar response. */
export type BrandPostingCalendarApiResponse = MonthCalendarData;

export async function GET(req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Re-verify the org sub-type from the DB (the JWT `orgType` may be stale). A
  // COMMUNITY org has its own dashboard; reject it so this stays brand-only.
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community dashboard" },
      { status: 403 },
    );
  }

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

  const memberIds = await getCommunityMemberIds(brand.brandId);

  // A brand with no creators still gets a FULL zero-seeded month (the grid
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

  // BRAND scope (#244): the exact account clause `aggregateTopCreators` pins
  // its reads with — member-owned, still-connected, on THIS brand's campaigns.
  const brandScopedAccount = {
    userId: { in: [...memberIds] },
    disconnectedAt: null,
    campaign: { brandId: brand.brandId },
  };

  const { start, end } = monthRangeUtc(month);
  const [monthPosts, firstPost] = await Promise.all([
    // The displayed month's posts — only `postedAt` is needed for bucketing.
    prisma.platformPost.findMany({
      where: {
        connectedAccount: brandScopedAccount,
        postedAt: { gte: start, lte: end },
      },
      select: { postedAt: true },
    }),
    // The org's earliest tracked post EVER (no month filter) — it anchors the
    // ‹ prev nav clamp so the browser can reach all tracked history.
    prisma.platformPost.findFirst({
      where: { connectedAccount: brandScopedAccount },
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
