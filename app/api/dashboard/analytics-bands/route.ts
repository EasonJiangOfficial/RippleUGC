/**
 * GET /api/dashboard/analytics-bands
 *
 * The CREATOR dashboard's ported analytics bands (owner: "implement some of
 * the components on the brand side and community side… but obviously only for
 * the creator and their metrics instead") in ONE payload:
 *
 *   - `trends`  : the {@link TrendsData} series scoped to the creator's OWN
 *                 posts — the cadence bars + "Earnings over time" cards read
 *                 it (the creator band ignores the other series; `newMembers`
 *                 is inherently empty for a non-org user).
 *   - `content` : the {@link ContentData} platform-mix bundle scoped the same
 *                 way — Views by platform donut · Videos by platform donut ·
 *                 View distribution histogram. `topVideos` is deliberately
 *                 baked EMPTY (topN 0): the interactive Top-Videos card owns
 *                 that data via /api/dashboard/top-videos.
 *
 * Query params:
 *   - `window`     : "30d" (default) | "90d" — trend-series span — or
 *                    "all", the page's "All time" selection, which is NOT a
 *                    span: it means no lower bound, resolved server-side to
 *                    the creator's OWN earliest post (never a sentinel
 *                    far-past date). Ignored when `from`/`to` are both
 *                    present. `content` is already unbounded without
 *                    `from`/`to`, so "all" leaves that half untouched.
 *   - `from`, `to` : optional ISO instants — the CREATOR dashboard's
 *                    page-level range selector (1d/1w/2w/1m/custom start+
 *                    end; `lib/dashboard/range.ts`'s `resolveDashboardWindow`
 *                    output). When both parse and `from <= to`, they REPLACE
 *                    the `window`-derived trailing bounds for BOTH `trends`
 *                    (the earnings-over-time line + zero-seeded day axis)
 *                    AND `content` (the platform-mix donuts + histogram,
 *                    which were never date-windowed before — see
 *                    `aggregateContent`'s `dateWindow` param). Omitted (the
 *                    page's "All time" default, or a still-incomplete custom
 *                    pick the client skips fetching for) → byte-identical to
 *                    this route's pre-range-wiring behavior.
 *
 * Aggregation is the SAME `aggregateTrends`/`aggregateContent` core the
 * brand + community dashboards use, so every number reconciles across the
 * three surfaces. Earnings here are the creator's OWN accrued earnings —
 * the same current-campaign-rate basis as the community trends lane and the
 * member rollups (see lib/community/dashboard/trends.ts).
 *
 * Creator scope: memberIds = [the acting user]. Under a leader "View as"
 * session the read is TENANT-BOUND exactly like the rest of /api/dashboard
 * (`connectedAccountScopeWhere` threaded as `accountWhere`). NO brand lens:
 * marked-irrelevant posts KEEP counting for views/cadence (creator lens);
 * the earnings lanes skip them exactly like the community trends lane.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import { aggregateTrends } from "@/lib/community/dashboard/trends";
import { aggregateContent } from "@/lib/community/dashboard/content";
import type { ContentData, TrendsData } from "@/lib/community/dashboard-types";

/**
 * Trend window; unknown values fall back to the 30d default (no 500).
 *
 * `"all"` is the creator page's "All time" selection. It is NOT a span: it
 * means NO LOWER BOUND, resolved below to the creator's OWN earliest post —
 * a real floor from the data, never a sentinel far-past date.
 */
const windowSchema = z.enum(["30d", "90d", "all"]).catch("30d");

/** Parse an ISO `from`/`to` query param; null on missing/unparseable input
 *  (no 500 — the caller falls back to the `window` default). */
function parseIsoDate(raw: string | null): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The serialized creator analytics-bands response. */
export interface CreatorAnalyticsBandsApiResponse {
  trends: TrendsData;
  content: ContentData;
}

export async function GET(req: NextRequest) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const windowParam = windowSchema.parse(
    req.nextUrl.searchParams.get("window") ?? "30d",
  );
  // `aggregateTrends` only speaks "30d"/"90d"; for "all" the trailing window
  // is overridden by the resolved all-time `dateRange` below, so the echoed
  // key is irrelevant to every series.
  const window = windowParam === "all" ? "30d" : windowParam;

  // Page-level range selector (from/to) — REPLACES the window-derived
  // trailing bounds when both parse and form a valid [from, to] pair.
  // Missing/invalid/inverted → fall through to the `window` default
  // (byte-identical to before this param existed).
  const fromParam = parseIsoDate(req.nextUrl.searchParams.get("from"));
  const toParam = parseIsoDate(req.nextUrl.searchParams.get("to"));
  const dateRange =
    fromParam && toParam && fromParam.getTime() <= toParam.getTime()
      ? { start: fromParam, end: toParam }
      : undefined;

  // View-as tenant scope (F3-r4): accounts admitted only when their CURRENT
  // campaign is owned by the bound org. `undefined` for a normal self-session
  // → the aggregate queries are byte-identical to a plain creator read.
  const accountWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : undefined;

  // Identity for the content serializer — the creator's own display name.
  // Email is DELIBERATELY omitted (creator-facing surface).
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { name: true },
  });
  const identity = [{ creatorId: userId!, name: user?.name ?? null }];

  // "All time" means NO LOWER BOUND. `aggregateTrends` needs a real start to
  // zero-seed its day axis, so the bound comes from the data itself: the
  // creator's OWN earliest post, under the SAME scope the trend lanes read
  // (mirrors `trends.ts`'s `fetchLifetimeContext` — one indexed findFirst).
  // No posts at all → leave it undefined and fall through to the 30d default,
  // which renders the identical "nothing has ever been published" empty state.
  // A far-past sentinel date is deliberately NOT used: it would fabricate
  // thousands of empty day buckets and read as real history to the next
  // person who looks at the axis.
  let trendsAllTimeRange: { start: Date; end: Date } | undefined;
  if (!dateRange && windowParam === "all") {
    const earliest = await prisma.platformPost.findFirst({
      where: {
        connectedAccount: {
          userId: userId!,
          disconnectedAt: null,
          ...(accountWhere ?? {}),
        },
      },
      orderBy: { postedAt: "asc" },
      select: { postedAt: true },
    });
    if (earliest) {
      trendsAllTimeRange = { start: earliest.postedAt, end: new Date() };
    }
  }

  const [trends, content] = await Promise.all([
    // communityId = the creator id: `newMembers` reads BrandMembership rows
    // where brandId === that id — none exist for a creator, so the series is
    // a zero-seeded no-op (the creator band never renders it anyway).
    aggregateTrends(
      [userId!],
      window,
      userId!,
      undefined,
      accountWhere,
      // "All time" → the resolved no-lower-bound range; explicit from/to wins
      // over it; neither → the `window` trailing default, untouched.
      dateRange ?? trendsAllTimeRange,
    ),
    aggregateContent(
      [userId!],
      identity,
      // topN 0 — the platform-mix trio needs every row, but the baked
      // topVideos list is unused here (the interactive card self-fetches).
      0,
      undefined,
      undefined,
      accountWhere,
      dateRange
        ? { gte: dateRange.start, lte: dateRange.end }
        : undefined,
    ),
  ]);

  const body: CreatorAnalyticsBandsApiResponse = { trends, content };
  return NextResponse.json(body);
}
