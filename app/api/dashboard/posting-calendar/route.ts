/**
 * GET /api/dashboard/posting-calendar?month=YYYY-MM
 *
 * One MONTH of the SIGNED-IN CREATOR's posting activity for the month-grid
 * calendar (the creator port of `/api/brand/posting-calendar` /
 * `/api/community/posting-calendar` — both serve the identical
 * {@link MonthCalendarData} shape). Powers the shared cadence card's Calendar
 * view mounted on /dashboard (owner: bring the community/brand components
 * over "but obviously only for the creator and their metrics instead").
 *
 * Query params:
 *   - `month` : "YYYY-MM" — REQUIRED; zod-validated, garbage → 400.
 *
 * Counting: raw PlatformPost rows per UTC day — identical bucketing to the
 * org routes (`lib/brand/posting-calendar#buildMonthCalendar`), so the
 * creator's grid always agrees with what a leader sees for them.
 *
 * Creator scope: the acting user's OWN still-connected accounts only. Under a
 * leader "View as" session the read is TENANT-BOUND exactly like the rest of
 * /api/dashboard (`connectedAccountScopeWhere` — accounts admitted only when
 * their CURRENT campaign is owned by the bound org).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import { toUtcMonthKey } from "@/lib/brand/creator-cadence";
import {
  MONTH_KEY_REGEX,
  buildMonthCalendar,
  monthRangeUtc,
  type MonthCalendarData,
} from "@/lib/brand/posting-calendar";

/** Strict "YYYY-MM" month key — anything else is a 400, never a fallback. */
const monthSchema = z.string().regex(MONTH_KEY_REGEX);

/** The serialized month-calendar response (same shape as the org routes). */
export type CreatorPostingCalendarApiResponse = MonthCalendarData;

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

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

  // View-as tenant scope (F3-r4): accounts admitted only when their CURRENT
  // campaign is owned by the bound org. `undefined` for a normal self-session
  // → the queries are byte-identical to a plain creator read.
  const accountWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : undefined;

  // CREATOR scope: the acting user's own live accounts — the same clause the
  // sibling /api/dashboard/top-videos & /latest-posts reads pin.
  const creatorScopedAccount = {
    userId: userId!,
    disconnectedAt: null,
    ...(accountWhere ?? {}),
  };

  const { start, end } = monthRangeUtc(month);
  const [monthPosts, firstPost] = await Promise.all([
    // The displayed month's posts — only `postedAt` is needed for bucketing.
    prisma.platformPost.findMany({
      where: {
        connectedAccount: creatorScopedAccount,
        postedAt: { gte: start, lte: end },
      },
      select: { postedAt: true },
    }),
    // The creator's earliest tracked post EVER (no month filter) — it anchors
    // the ‹ prev nav clamp so the browser can reach all tracked history.
    prisma.platformPost.findFirst({
      where: { connectedAccount: creatorScopedAccount },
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
