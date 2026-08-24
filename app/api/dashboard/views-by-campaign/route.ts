/**
 * GET /api/dashboard/views-by-campaign
 * Returns view count data grouped by campaign and date for line chart rendering.
 *
 * Query params:
 *   range - 7 | 30 | 90 (days, default 30)
 *   from / to - optional explicit ISO window (the page-level analytics range
 *     selector). When `from` is present it wins over `range`: the day grid
 *     spans [from .. to] (to defaults to now; a date-only `to` is inclusive
 *     of its whole UTC day). Validation: invalid dates, `to` without `from`
 *     (an unbounded-start day grid is unsupported), or `from` > `to` → 400.
 *     Very wide windows clamp to the most recent MAX_WINDOW_DAYS days so the
 *     zero-filled grid stays bounded.
 *
 * The creator dashboard's "All time" selection deliberately sends `range=90`
 * (not from/to): a full-history zero-filled day grid is unbounded, so All
 * time renders this endpoint's widest supported window instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { scopeRowAdmission } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  utcDateKey,
  utcEndOfDay,
  utcShortLabel,
  utcStartOfDay,
  utcStartOfDayNDaysAgo,
} from "@/lib/date-utc";

const VALID_RANGES = new Set([7, 30, 90]);
/** Widest explicit from/to grid — one leap year of day rows. */
const MAX_WINDOW_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNCATEGORIZED_ID = "uncategorized";
const UNCATEGORIZED_CAMPAIGN = {
  id: UNCATEGORIZED_ID,
  name: "Uncategorized",
  color: "#6b7280",
} as const;

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const rangeParam = Number(req.nextUrl.searchParams.get("range") ?? "30");
  const range = VALID_RANGES.has(rangeParam) ? rangeParam : 30;

  // ── Explicit from/to window (page-level analytics range) ──────────────────
  // `from` present → the grid spans [from .. to] instead of the trailing
  // `range` days. No params → the legacy trailing-range behavior,
  // byte-identical.
  const fromParam = req.nextUrl.searchParams.get("from");
  const toParam = req.nextUrl.searchParams.get("to");
  if (toParam !== null && fromParam === null) {
    return NextResponse.json(
      { error: "`to` requires `from` (an unbounded-start grid is unsupported)" },
      { status: 400 },
    );
  }
  let startDate: Date;
  // Upper postedAt bound — null in legacy trailing-range mode (open-ended
  // through today, the historical behavior).
  let endBound: Date | null = null;
  if (fromParam !== null) {
    const fromMs = Date.parse(fromParam);
    if (!Number.isFinite(fromMs)) {
      return NextResponse.json(
        { error: "Invalid `from` date" },
        { status: 400 },
      );
    }
    endBound = new Date();
    if (toParam !== null) {
      const toMs = Date.parse(toParam);
      if (!Number.isFinite(toMs)) {
        return NextResponse.json(
          { error: "Invalid `to` date" },
          { status: 400 },
        );
      }
      // Date-only `to` is inclusive of its whole UTC day (same convention as
      // /api/dashboard and the top-videos custom range).
      endBound = /^\d{4}-\d{2}-\d{2}$/.test(toParam)
        ? utcEndOfDay(new Date(toMs))
        : new Date(toMs);
    }
    if (fromMs > endBound.getTime()) {
      return NextResponse.json(
        { error: "`from` must be on or before `to`" },
        { status: 400 },
      );
    }
    startDate = utcStartOfDay(new Date(fromMs));
    // Clamp pathologically wide windows to the most recent MAX_WINDOW_DAYS
    // days so the zero-filled grid (and its per-campaign row keys) stays
    // bounded. The posts query shares the clamped start, so grid and totals
    // agree.
    const gridEnd = utcStartOfDay(endBound);
    if (gridEnd.getTime() - startDate.getTime() > MAX_WINDOW_DAYS * DAY_MS) {
      startDate = new Date(gridEnd.getTime() - MAX_WINDOW_DAYS * DAY_MS);
    }
  } else {
    startDate = utcStartOfDayNDaysAgo(range);
  }

  // Fetch all platform posts within the date range for this user,
  // joining through ConnectedAccount to get campaign info.
  const allPosts = await prisma.platformPost.findMany({
    where: {
      // Exclude soft-disconnected accounts so their historical view
      // counts don't leak into the views-by-campaign chart.
      connectedAccount: { userId: userId!, disconnectedAt: null },
      postedAt: endBound
        ? { gte: startDate, lte: endBound }
        : { gte: startDate },
    },
    select: {
      viewCount: true,
      postedAt: true,
      connectedAccount: {
        select: {
          campaign: {
            select: { id: true, name: true, color: true },
          },
        },
      },
    },
  });

  // Impersonation scope (TENANT-BOUND): under "View as" the chart must include
  // ONLY posts whose CAMPAIGN is owned by the bound org (`scopeOrgId`) — never
  // M's other-brand campaigns.
  //
  // "Uncategorized" (campaignless) posts follow the SHARED rule
  // (`scopeRowAdmission`): admitted under a COMMUNITY scope, denied under a
  // BRAND one. Dropping them outright is precisely why the "Uncategorized"
  // series vanished from this chart under View-as while the creator's own view
  // showed it (owner, 2026-08-24) — a post in no campaign cannot be another
  // organisation's brand-sponsored campaign, so it was never a secret. No-op /
  // byte-identical when not impersonating.
  const admission = impersonating
    ? await scopeRowAdmission(
        scopeOrgId!,
        allPosts.map((p) => p.connectedAccount.campaign?.id ?? null),
      )
    : null;
  const posts = admission
    ? allPosts.filter((p) =>
        admission.admits(p.connectedAccount.campaign?.id ?? null),
      )
    : allPosts;

  // Build a map of campaign id -> campaign metadata
  const campaignMap = new Map<string, { id: string; name: string; color: string }>();

  // Aggregate views: key = "date|campaignId" -> sum of viewCount
  const viewsAgg = new Map<string, number>();

  for (const post of posts) {
    const campaign = post.connectedAccount.campaign;
    const campaignId = campaign?.id ?? UNCATEGORIZED_ID;

    if (!campaignMap.has(campaignId)) {
      campaignMap.set(
        campaignId,
        campaign ?? { ...UNCATEGORIZED_CAMPAIGN },
      );
    }

    const dateKey = utcDateKey(post.postedAt);
    const aggKey = `${dateKey}|${campaignId}`;
    viewsAgg.set(aggKey, (viewsAgg.get(aggKey) ?? 0) + post.viewCount);
  }

  // Build the full date range (fill zeros for missing days). Legacy mode
  // walks the trailing `range` days through today; windowed mode walks
  // [startDate .. endBound]'s UTC days (both inclusive).
  const campaignIds = [...campaignMap.keys()];
  const data: Record<string, string | number>[] = [];

  const gridDays: Date[] = [];
  if (endBound) {
    const stop = utcStartOfDay(endBound).getTime();
    for (
      let t = startDate.getTime();
      t <= stop;
      t += DAY_MS
    ) {
      gridDays.push(new Date(t));
    }
  } else {
    for (let i = range; i >= 0; i--) {
      gridDays.push(utcStartOfDayNDaysAgo(i));
    }
  }

  for (const day of gridDays) {
    const dateKey = utcDateKey(day);
    const label = utcShortLabel(day);

    const row: Record<string, string | number> = { date: label };
    for (const cid of campaignIds) {
      row[cid] = viewsAgg.get(`${dateKey}|${cid}`) ?? 0;
    }
    data.push(row);
  }

  const campaigns = campaignIds.map((id) => campaignMap.get(id)!);

  return NextResponse.json({ campaigns, data });
}
