"use client";

/**
 * Engagement stat card — owner (verbatim): "the block looks ugly as fuck.
 * Why are they just numbers? It should be represented in a graphical way
 * instead of just boring numbers, just from four blocks in the block."
 *
 * Keeps the same 4 metrics (Views / Likes / Comments / Earnings) and the
 * same 2×2 layout + `h-full` height-equalization with the neighboring
 * Earnings-over-time card (see `app/dashboard/page.tsx`'s "Engagement &
 * earnings" row comment) — only each TILE gets graphical: a mini 30-day
 * sparkline under the value + a ▲/▼ delta pill vs. the prior period, both
 * over the page's currently-selected range,
 * reusing chart-kit's `DeltaPill` (the same up/green-down/red semantic
 * used everywhere else — deliberately NOT touched by the blue-hue pass,
 * same carve-out as `--chart-positive`/`--chart-negative` in globals.css).
 *
 * ── Data source: reuse, don't build a new aggregation ───────────────────
 * Self-fetches `GET /api/dashboard/analytics-bands` for the page's ACTIVE
 * range (`range`/`rangePending` props) — the SAME
 * endpoint `EarningsOverTimeCard`/`CreatorAnalyticsBands` already call (see
 * that file's header: "own request... not a shared cache" is the
 * established, intentional pattern here; this is simply a THIRD
 * independent mount of it via the exported `useAnalyticsBandsData`).
 *
 *   - Views tile   → `trends.viewsByPlatform[].total`  (real per-day series)
 *   - Earnings tile → `trends.earnings[].earnings`       (real per-day series)
 *   - Likes / Comments tiles → DEGRADED to value-only, no sparkline/delta.
 *     `TrendsData` only carries a COMBINED `engagementRate[].interactions`
 *     (likes + comments summed per day — `lib/community/dashboard/
 *     trends.ts`'s `buildEngagementRate`); there is no per-day LIKES-only or
 *     COMMENTS-only series. Using the combined series for either tile would
 *     mislabel it (the "Likes" sparkline would silently include comments,
 *     and vice versa) — worse than no sparkline. Per the brief's own
 *     example ("comments per day" isn't available → degrade that tile), both
 *     degrade rather than build a new aggregation in this PR. NOTE for a
 *     follow-up: `fetchWindowPosts` already SELECTS `likeCount`/
 *     `commentCount` per row (feeding the combined series) — splitting them
 *     into two more zero-seeded per-day maps in `buildEngagementRate` would
 *     be a small, additive, no-new-query change if the owner wants full
 *     parity later; it's just out of scope for a shared, heavily-tested
 *     cross-surface aggregation file in a visual-polish PR.
 *
 * The headline VALUES stay the existing all-time totals (`totalViews` etc.,
 * page.tsx's own `/api/dashboard` fetch) — unchanged data/semantics, always
 * ready by the time this card mounts. Only the sparkline/delta layer is
 * this card's own async, progressively-enhancing fetch: tiles render
 * value-only immediately and upgrade to graphical once analytics-bands
 * resolves (no separate skeleton/error UI — a missing sparkline degrades
 * to exactly the Likes/Comments tile's existing look, never a blocked card).
 *
 * Tile order is Views, Earnings, Likes, Comments (not the original Views,
 * Likes, Comments, Earnings) so the two GRAPHICAL tiles share the first
 * grid row and the two flat tiles share the second — `grid-cols-2` auto-
 * sizes each row to its tallest cell, so pairing a sparkline tile with a
 * flat tile would leave dead space under the flat one.
 *
 * ── NOT lazy-loaded (deliberate, unlike its recharts-using siblings) ────
 * `CampaignViewsChart`/`CreatorAnalyticsBands`/`EarningsOverTimeCard` are all
 * `next/dynamic({ ssr: false })` specifically to keep recharts off the
 * initial bundle (`app/dashboard/page.tsx`'s comments). This card ALSO now
 * pulls in recharts for its sparklines, which argues for the same treatment
 * — but `app/dashboard/__tests__/page.test.tsx`'s "pairs Engagement with
 * Earnings-over-time..." test asserts on this card's REAL rendered markup
 * (the "Engagement" heading, its `h-full` wrapper) while treating every
 * `next/dynamic`-loaded sibling as an opaque stub (the file's shared
 * `next/dynamic` mock always renders the same generic placeholder,
 * regardless of which module was loaded — it can't distinguish "make this
 * one real"). Lazy-loading this card would make that assertion untestable
 * without a materially riskier rewrite of that shared mock (which several
 * OTHER tests in the same file also depend on staying a blanket stub).
 * Kept eager as the lower-risk trade-off: a small, known bundle-size cost
 * against the analytics-bands/CreatorAnalyticsBands charts already lazy
 * below it, flagged here for whoever revisits it.
 */
import { useId, useMemo } from "react";
import type { ComponentType } from "react";
import { motion } from "framer-motion";
import { AreaChart, Area, ResponsiveContainer } from "recharts";
import { Eye, Heart, MessageCircle, DollarSign } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { ACCENT, DeltaPill } from "@/app/community/dashboard/charts/chart-kit";
import { AnimatedNumber, formatCompactNumber } from "@/app/dashboard/animated-number";
import { useAnalyticsBandsData } from "@/app/dashboard/CreatorAnalyticsBands";
import type { DashboardWindow as AnalyticsRangeWindow } from "@/lib/dashboard/range";

export interface EngagementCardProps {
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  totalEarnings: number;
  delay?: number;
  /** The page-level range window (`app/dashboard/page.tsx`'s `win`,
   *  forwarded verbatim), or null for "All time".
   *
   *  The four TILE VALUES have always followed the selector (they come from
   *  the page's own windowed /api/dashboard payload). The sparklines under
   *  them did not — this mount hardcoded a 30-day fetch, so a tile could show
   *  an all-time total over a 30-day trend line and a delta computed from it.
   *  Same range in, same range out. */
  range?: AnalyticsRangeWindow | null;
  /** The page's `customPending` — a custom pick still missing a bound; skips
   *  the refetch and keeps the current series on screen. */
  rangePending?: boolean;
}

/**
 * Period-over-period delta from a daily series: earlier half = "previous",
 * later half = "current" (the extra day on an odd-length series goes to the
 * more recent half). Mirrors `makeDelta`'s null-when-no-baseline semantics
 * (`lib/community/dashboard/trends.ts`) WITHOUT importing that module — it's
 * server-only (Prisma/pay-cpm), unreachable from a client component.
 */
function splitSeriesDelta(series: readonly number[]): {
  direction: "up" | "down" | "flat";
  deltaPct: number | null;
} {
  if (series.length < 2) return { direction: "flat", deltaPct: null };
  const half = Math.floor(series.length / 2);
  const previous = series.slice(0, half).reduce((a, b) => a + b, 0);
  const current = series.slice(half).reduce((a, b) => a + b, 0);
  if (previous === 0) {
    return { direction: current > 0 ? "up" : "flat", deltaPct: null };
  }
  const pct = ((current - previous) / previous) * 100;
  return {
    direction:
      current > previous ? "up" : current < previous ? "down" : "flat",
    deltaPct: Math.round(pct),
  };
}

interface TileProps {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: number;
  prefix?: string;
  accent: string;
  /** 30-day daily series, oldest → newest. Omit to render the degraded
   *  value-only tile (no sparkline/delta) — see the file header. */
  series?: readonly number[];
  /** Earnings tile's existing blue-tinted treatment. */
  highlight?: boolean;
  /**
   * Views/Likes/Comments spring-animate via `AnimatedNumber` (unchanged
   * from the pre-redesign tiles). Earnings stays STATIC (`false`) — matching
   * its pre-redesign rendering exactly, which was a deliberate original
   * choice (money reads oddly mid-tick-up) and not something this redesign
   * set out to change.
   */
  animated?: boolean;
}

function EngagementTile({
  icon: Icon,
  label,
  value,
  prefix,
  accent,
  series,
  highlight,
  animated = true,
}: TileProps) {
  const gradientId = useId();
  const delta = useMemo(
    () => (series ? splitSeriesDelta(series) : null),
    [series],
  );
  const sparkData = useMemo(
    () => series?.map((v, i) => ({ i, v })) ?? null,
    [series],
  );

  return (
    /* RIPPLE x LINEAR redesign: `highlight` used to paint the Earnings tile in
       three separate Tailwind blues (blue-500 icon, blue-600/dark:blue-400
       label AND value, blue-500/20 border), which made a plain total read as
       the page's call to action. Spec §6 reserves blue for the one action per
       view, so emphasis here is carried the way the spec says to carry it: a
       stronger hairline and full-strength ink, not a hue. */
    <div
      className={`flex min-w-0 flex-col rounded-md border p-3 ${
        highlight
          ? "border-themed-strong bg-[var(--surface-secondary)]"
          : "border-themed bg-[var(--surface-secondary)]"
      }`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            className={`h-3.5 w-3.5 shrink-0 ${
              highlight ? "text-themed-body" : "text-themed-dim"
            }`}
            aria-hidden="true"
          />
          <span
            className={`text-label truncate ${
              highlight ? "text-themed-body" : "text-themed-muted"
            }`}
          >
            {label}
          </span>
        </div>
        {delta && (
          <DeltaPill
            direction={delta.direction}
            deltaPct={delta.deltaPct}
            size="sm"
          />
        )}
      </div>
      <p
        className="nums truncate text-[20px] font-medium leading-none text-themed 2xl:text-[24px]"
        title={`${prefix ?? ""}${value.toLocaleString()}`}
      >
        {prefix}
        {animated ? (
          <AnimatedNumber value={value} compact />
        ) : (
          formatCompactNumber(value)
        )}
      </p>
      {sparkData && (
        <div className="h-7 mt-1.5 -mx-0.5">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={sparkData}
              margin={{ top: 2, right: 1, bottom: 0, left: 1 }}
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={accent} stopOpacity={0.35} />
                  <stop offset="95%" stopColor={accent} stopOpacity={0} />
                </linearGradient>
              </defs>
              <Area
                type="monotone"
                dataKey="v"
                stroke={accent}
                strokeWidth={1.5}
                fill={`url(#${gradientId})`}
                isAnimationActive={false}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function EngagementCard({
  totalViews,
  totalLikes,
  totalComments,
  totalEarnings,
  delay = 0.05,
  range = null,
  rangePending = false,
}: EngagementCardProps) {
  const { data } = useAnalyticsBandsData(range, rangePending);

  // Fully optional-chained: an in-flight/errored fetch leaves `data` null,
  // and a malformed response (e.g. a test stub's catch-all `{}`) leaves
  // `data.trends` undefined — either way this must degrade to "no
  // sparkline" (undefined series), never throw.
  const viewsSeries = useMemo(
    () => data?.trends?.viewsByPlatform?.map((p) => p.total),
    [data],
  );
  const earningsSeries = useMemo(
    () => data?.trends?.earnings?.map((p) => p.earnings),
    [data],
  );

  return (
    <motion.div
      className="h-full"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay }}
    >
      <Card className="flex h-full flex-col p-5">
        <h2 className="mb-4 text-body-sm font-medium text-themed">
          Engagement
        </h2>
        <div className="grid flex-1 content-center grid-cols-2 gap-2">
          <EngagementTile
            icon={Eye}
            label="Views"
            value={totalViews}
            accent={ACCENT.views}
            series={viewsSeries}
          />
          {totalEarnings > 0 && (
            <EngagementTile
              icon={DollarSign}
              label="Earnings"
              value={totalEarnings}
              prefix="$"
              accent={ACCENT.earnings}
              series={earningsSeries}
              highlight
              animated={false}
            />
          )}
          <EngagementTile
            icon={Heart}
            label="Likes"
            value={totalLikes}
            accent={ACCENT.views}
          />
          <EngagementTile
            icon={MessageCircle}
            label="Comments"
            value={totalComments}
            accent={ACCENT.views}
          />
        </div>
      </Card>
    </motion.div>
  );
}
