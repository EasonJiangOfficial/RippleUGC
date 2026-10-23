"use client";

/**
 * Trends — visuals 1–4. Lead chart is the full-width stacked
 * views-by-platform area (Instagram / TikTok / YouTube, plus Facebook
 * whenever the window has FB views), then a grid row of posting cadence
 * (month-grid calendar ↔ bars), earnings over time (community only),
 * engagement rate over time, and new-members growth (area + cumulative line).
 *
 * The cadence card's Calendar view is the month-grid history browser
 * (PostingCalendarSection) on BOTH variants — the owner asked for the brand's
 * calendar UI on the community side too; `variant` only picks which
 * posting-calendar endpoint the browser fetches.
 *
 * Client-safe: types from `@/lib/community/dashboard-types`, primitives from
 * `./chart-kit`. Every chart is `ResponsiveContainer`-wrapped with themed axes,
 * tooltips, and empty states. Earnings are read-only METRICS (leader path).
 */
import { useState } from "react";
import type { ReactNode } from "react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import {
  Layers,
  CalendarDays,
  DollarSign,
  UserPlus,
  Grid3x3,
  BarChart3,
  Heart,
} from "lucide-react";
import { PostingCalendarSection } from "@/app/brand/dashboard/PostingCalendarSection";
import type { TrendsData } from "@/lib/community/dashboard-types";
import {
  chartEmptyCopy,
  type ChartEmptyInput,
} from "@/lib/community/chart-empty-copy";
import type { DashboardVariant } from "./CampaignsSection";
import {
  ChartCard,
  ChartEmpty,
  PLATFORM_COLORS,
  PLATFORM_LABELS,
  PLATFORM_ORDER,
  ACCENT,
  axisTick,
  axisInterval,
  chartTooltipStyle,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  fmtCompact,
  fmtCurrency,
  fmtCurrencyCompact,
  fmtDayShort,
  fmtRatePct,
  GRID_STROKE,
  SegmentedGroup,
} from "./chart-kit";
import type { SegmentedOption } from "./chart-kit";

/** The cadence card's Calendar ↔ Bars switch, on the one segmented control. */
const CADENCE_VIEWS: readonly SegmentedOption<"calendar" | "bars">[] = [
  { value: "calendar", label: "Calendar", icon: Grid3x3 },
  { value: "bars", label: "Bars", icon: BarChart3 },
];

interface TrendsSectionProps {
  trends: TrendsData;
  /** Section-scoped control rendered on the heading (the 30d/90d window toggle). */
  windowControl?: ReactNode;
  /**
   * BRAND-only: drop the "Earnings over time" card. On a brand dashboard that
   * series is the brand's own accrued SPEND — owner: "It doesn't make sense
   * for the brand to see earnings over time. They're tracking the creators,
   * not themselves." Per-creator money lives on the creators table/payments
   * surfaces. The community dashboard never sets this (member earnings over
   * time ARE the coaching story there).
   */
  hideEarnings?: boolean;
  /**
   * Dashboard variant. The cadence card's Calendar view is the month-grid
   * posting calendar (the "All Creators Videos Calendar" month-by-month
   * browser, which fetches its own per-month data — the windowed 30/90d
   * cadence series can't span all tracked history) on BOTH variants; the
   * variant only picks the endpoint the browser fetches (`"community"` →
   * /api/community/posting-calendar, `"brand"` → /api/brand/posting-calendar).
   * The Bars view is identical on both variants.
   */
  variant?: DashboardVariant;
  /**
   * Render the "Engagement rate" over-time card (owner: "make sure there's
   * engagement rate over time as a graph"). Both leader dashboards set this
   * (brand first, community in the parity pass); the member-facing trends
   * variant has its own component and never renders it.
   */
  showEngagementRate?: boolean;
  /**
   * Stable block keys to omit from the pair-rows (cadence / moneyTrend /
   * engagement / joins). Omitted cards are not mounted, so the leftover
   * sibling in that row goes full width. An empty row is not rendered.
   */
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

/** Pair row: two visible cards → 2-col on lg; one card → full width. */
export function trendPairRowClass(visibleCount: number): string {
  return visibleCount > 1
    ? "grid grid-cols-1 gap-4 lg:grid-cols-2"
    : "grid grid-cols-1 gap-4";
}

function windowLabel(window: TrendsData["window"]): string {
  return window === "90d" ? "last 90 days" : "last 30 days";
}

/** True when every numeric field across the series is zero (empty community). */
function allZero(values: number[]): boolean {
  return values.every((v) => !v);
}

/**
 * The facts every empty state in this band needs: which dates it covers, and
 * whether anything has ever been published inside or outside them.
 *
 * `postsInRange` reads the cadence series, which is the SAME windowed post set
 * the other charts plot, so "you published 3 posts in this range" can never
 * contradict the card next to it. `lifetime` is the all-time context the
 * payload carries purely for these states.
 */
export function trendsEmptyInput(
  trends: TrendsData,
  span: string,
  /** The span has no lower bound — see `ChartEmptyInput.allTime`. Optional so
   *  the community caller, whose windows are always bounded, keeps its shape. */
  allTime = false,
): ChartEmptyInput {
  return {
    span,
    allTime,
    lastPostedAt: trends.lifetime?.lastPostedAt,
    postsInRange: trends.cadence.reduce((sum, p) => sum + (p.posts ?? 0), 0),
  };
}

export function TrendsSection({
  trends,
  windowControl,
  hideEarnings = false,
  variant = "community",
  showEngagementRate = false,
  hiddenCards,
}: TrendsSectionProps) {
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const { window, viewsByPlatform, newMembers } = trends;
  // Optional series (older payload fixtures may omit it) — coalesce so the
  // brand card renders an empty state, never crashes.
  const engagementRate = trends.engagementRate ?? [];
  const span = windowLabel(window);
  // The cadence card's Calendar view fetches the lens-correct endpoint; both
  // serve the same shape.
  const calendarEndpoint =
    variant === "brand"
      ? "/api/brand/posting-calendar"
      : "/api/community/posting-calendar";

  const viewsData = viewsByPlatform.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const membersData = newMembers.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const engagementData = engagementRate.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));

  const viewsEmpty = allZero(viewsData.map((p) => p.total));
  const emptyInput = trendsEmptyInput(trends, span);
  // FACEBOOK joins the stack/legend ONLY when the window actually has FB
  // views (older payloads may omit the key entirely) — a zero-FB dataset
  // renders exactly as before: three areas, three legend entries.
  const stackedPlatforms = PLATFORM_ORDER.filter(
    (p) => p !== "FACEBOOK" || viewsData.some((d) => (d.FACEBOOK ?? 0) > 0),
  );
  // Empty when the window saw NO reach and NO interactions — a flat 0% line
  // over real posts with views is meaningful and still renders.
  const engagementEmpty =
    allZero(engagementData.map((p) => p.views)) &&
    allZero(engagementData.map((p) => p.interactions));
  // Empty ONLY when there are no joins AND no standing roster. An established
  // community with no joins in the window still has a meaningful flat cumulative
  // line (seeded from members who joined before the window) — show it, don't
  // collapse to the empty state.
  const membersEmpty =
    allZero(membersData.map((p) => p.joined)) &&
    allZero(membersData.map((p) => p.cumulative));
  const showViewsTrend = !hidden.has("viewsTrend");
  const showCadence = !hidden.has("cadence");
  const showMoney = !hideEarnings && !hidden.has("moneyTrend");
  const showEngagementCard = showEngagementRate && !hidden.has("engagement");
  const showJoins = !hidden.has("joins");
  const topRowCount = Number(showCadence) + Number(showMoney);
  const bottomRowCount = Number(showEngagementCard) + Number(showJoins);
  if (!showViewsTrend && topRowCount === 0 && bottomRowCount === 0) {
    return null;
  }

  return (
    <section className="space-y-5">
      <SectionHeading
        eyebrow="Trends"
        title="Reach & growth over time"
        action={windowControl}
      />

      {/* (1) Views over time, stacked by platform — full-width lead chart. */}
      {showViewsTrend && (
      <ChartCard
        title="Views by platform"
        subtitle={`Daily views, stacked by platform · ${span}`}
        icon={Layers}
        accent="var(--chart-views)"
        height={300}
        delay={0.05}
        cardKey="viewsTrend"
      >
        {viewsEmpty ? (
          <ChartEmpty icon={Layers} {...chartEmptyCopy("views", emptyInput)} />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={viewsData}
              margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
            >
              <defs>
                {stackedPlatforms.map((p) => (
                  <linearGradient
                    key={p}
                    id={`fill-${p}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop
                      offset="5%"
                      stopColor={PLATFORM_COLORS[p]}
                      stopOpacity={0.5}
                    />
                    <stop
                      offset="95%"
                      stopColor={PLATFORM_COLORS[p]}
                      stopOpacity={0.05}
                    />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid
                stroke={GRID_STROKE}
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                dataKey="label"
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                interval={axisInterval(viewsData.length)}
                minTickGap={16}
              />
              <YAxis
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                tickFormatter={fmtCompact}
                width={48}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                itemStyle={chartTooltipItemStyle}
                labelStyle={chartTooltipLabelStyle}
                formatter={(v, name) => [
                  Number(v ?? 0).toLocaleString(),
                  PLATFORM_LABELS[name as keyof typeof PLATFORM_LABELS] ??
                    String(name),
                ]}
              />
              <Legend
                iconType="circle"
                iconSize={8}
                wrapperStyle={{
                  fontSize: 12,
                  color: "var(--glass-text-muted)",
                  paddingTop: 8,
                }}
                formatter={(value) => (
                  <span style={{ color: "var(--glass-text-muted)" }}>
                    {PLATFORM_LABELS[value as keyof typeof PLATFORM_LABELS] ??
                      value}
                  </span>
                )}
              />
              {stackedPlatforms.map((p) => (
                <Area
                  key={p}
                  type="monotone"
                  dataKey={p}
                  stackId="views"
                  stroke={PLATFORM_COLORS[p]}
                  strokeWidth={1.5}
                  fill={`url(#fill-${p})`}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </ChartCard>
      )}

      {/* Cadence · earnings (community only) · engagement rate · new members.
          Brand hides the earnings card (its own spend isn't a trend it tracks
          here) so it rows 3-up; community keeps earnings AND gains the
          engagement card (parity pass) so its 4 cards row as a deliberate 2×2
          — never a 3-up with one orphaned cell.
          Default grid stretch (NOT `items-start`): the Cadence card's
          Calendar view (month grid + legend + stats) is naturally much
          taller than its siblings. `items-start` was tried first, but CSS
          Grid sizes an auto row track to the TALLEST item in it regardless
          of `align-items` — `items-start` only changes whether shorter
          siblings get STRETCHED to fill that row, not how tall the row
          itself is. So with `items-start` the row was still exactly as
          tall as Cadence, and Earnings/Engagement/New-members just stopped
          at their own short height inside it, leaving a dead gap below them
          before the next row started (owner: "the earnings card ends early
          leaving a large dead gap in its column"). Default stretch fills
          that same tall row with every card's own background instead of
          bare space, and `ChartCard`'s body now flexes to fill the height
          it's given (see chart-kit.tsx), so each chart itself grows to use
          the space rather than floating in a fixed-size box at the top. */}
      {topRowCount > 0 && (
      <div
        data-testid="trend-pair-row"
        className={trendPairRowClass(topRowCount)}
      >
        {/* (2) Posting cadence — the shared CadenceCard (calendar ↔ bars),
            pointed at the lens-correct month-calendar endpoint. */}
        {showCadence && (
        <CadenceCard
          cadence={trends.cadence}
          span={span}
          empty={emptyInput}
          calendarEndpoint={calendarEndpoint}
          delay={0.1}
        />
        )}

        {/* (3) Earnings over time (community-leader only — a brand hides it,
            see hideEarnings). */}
        {showMoney && (
          <EarningsCard
            earnings={trends.earnings}
            span={span}
            empty={emptyInput}
            delay={0.15}
          />
        )}
      </div>
      )}

      {bottomRowCount > 0 && (
      <div
        data-testid="trend-pair-row"
        className={trendPairRowClass(bottomRowCount)}
      >

        {/* (3b) Engagement rate over time — both leader dashboards render it
            (brand first; community gained it in the brand-parity pass). */}
        {showEngagementCard && (
          <ChartCard
            title="Engagement rate"
            subtitle={`(Likes + comments) ÷ views, per day · ${span}`}
            icon={Heart}
            accent="var(--chart-6)"
            height={220}
            delay={0.15}
            cardKey="engagement"
          >
            {engagementEmpty ? (
              <ChartEmpty
                icon={Heart}
                {...chartEmptyCopy("engagement", emptyInput)}
              />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={engagementData}
                  margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
                >
                  <defs>
                    <linearGradient
                      id="fill-engagement"
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                    >
                      <stop
                        offset="5%"
                        stopColor="var(--chart-6)"
                        stopOpacity={0.4}
                      />
                      <stop
                        offset="95%"
                        stopColor="var(--chart-6)"
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    stroke={GRID_STROKE}
                    strokeDasharray="3 3"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={axisTick}
                    axisLine={false}
                    tickLine={false}
                    interval={axisInterval(engagementData.length)}
                    minTickGap={16}
                  />
                  <YAxis
                    tick={axisTick}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={fmtRatePct}
                    width={48}
                  />
                  <Tooltip
                    contentStyle={chartTooltipStyle}
                    itemStyle={chartTooltipItemStyle}
                    labelStyle={chartTooltipLabelStyle}
                    formatter={(v) => [
                      fmtRatePct(Number(v ?? 0)),
                      "Engagement rate",
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="rate"
                    stroke="var(--chart-6)"
                    strokeWidth={2}
                    fill="url(#fill-engagement)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </ChartCard>
        )}

        {/* (4) New members over time. */}
        {showJoins && (
        <ChartCard
          title="New members"
          subtitle={`Joins per day + cumulative · ${span}`}
          icon={UserPlus}
          accent="var(--chart-members)"
          height={220}
          delay={0.2}
          cardKey="joins"
        >
          {membersEmpty ? (
            <ChartEmpty
              icon={UserPlus}
              message={`Nobody joined in the ${span}`}
              hint="This counts sign-ups to your community, not posts. Pick a longer date range to see earlier joins."
            />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={membersData}
                margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  stroke={GRID_STROKE}
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  interval={axisInterval(membersData.length)}
                  minTickGap={16}
                />
                <YAxis
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                  width={30}
                />
                <Tooltip
                  contentStyle={chartTooltipStyle}
                  itemStyle={chartTooltipItemStyle}
                  labelStyle={chartTooltipLabelStyle}
                  formatter={(v, name) => [
                    Number(v ?? 0),
                    name === "cumulative" ? "Total members" : "Joined",
                  ]}
                />
                <Line
                  type="monotone"
                  dataKey="cumulative"
                  stroke={ACCENT.members}
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="joined"
                  stroke={ACCENT.members}
                  strokeOpacity={0.35}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
        )}
      </div>
      )}
    </section>
  );
}

// ─────────────────── shared trend cards (extracted, reusable) ───────────────
// The cadence + earnings cards are EXPORTED so the creator dashboard mounts
// the exact same components with creator-scoped data (owner: bring the
// brand/community components over "only for the creator and their metrics
// instead" — variant-capable reuse, not copy-paste). TrendsSection renders
// them verbatim, so the brand/community output is unchanged.

export interface CadenceCardProps {
  /** Windowed posts-per-day series (the Bars view). */
  cadence: TrendsData["cadence"];
  /** Human window span for the Bars subtitle (e.g. "last 30 days"). */
  span: string;
  /** All-time + in-range facts the Bars empty state explains itself with. */
  empty?: ChartEmptyInput;
  /** Month-calendar endpoint the Calendar view fetches (lens-scoped). */
  calendarEndpoint: string;
  /** Calendar title-block heading override (creator dashboard copy). */
  calendarTitle?: string;
  delay?: number;
}

/**
 * Posting cadence — month-grid calendar (default; browses all tracked
 * history via its own per-month fetch) ↔ the windowed posts-per-day bars.
 * Same toggle as the brand creator-detail cadence section (owner: "there
 * should be a calendar option on here instead of just bars").
 */
export function CadenceCard({
  cadence,
  span,
  empty,
  calendarEndpoint,
  calendarTitle,
  delay = 0.1,
}: CadenceCardProps) {
  const [cadenceView, setCadenceView] = useState<"calendar" | "bars">(
    "calendar",
  );
  // The Calendar view spans ALL tracked history (own per-month fetch), so it
  // must render even when the WINDOWED cadence series is empty — the windowed
  // empty state only applies to the bars view.
  const monthCalendar = cadenceView === "calendar";
  const cadenceData = cadence.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const cadenceEmpty = allZero(cadenceData.map((p) => p.posts));

  const cadenceBars = (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart
        data={cadenceData}
        margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
      >
        <CartesianGrid
          stroke={GRID_STROKE}
          strokeDasharray="3 3"
          vertical={false}
        />
        <XAxis
          dataKey="label"
          tick={axisTick}
          axisLine={false}
          tickLine={false}
          interval={axisInterval(cadenceData.length)}
          minTickGap={16}
        />
        <YAxis
          tick={axisTick}
          axisLine={false}
          tickLine={false}
          allowDecimals={false}
          width={30}
        />
        <Tooltip
          contentStyle={chartTooltipStyle}
          itemStyle={chartTooltipItemStyle}
          labelStyle={chartTooltipLabelStyle}
          cursor={{ fill: "var(--surface-hover)", radius: 4 }}
          formatter={(v) => [Number(v ?? 0), "Posts"]}
        />
        <Bar
          dataKey="posts"
          fill={ACCENT.videos}
          radius={[4, 4, 0, 0]}
          maxBarSize={28}
        />
      </BarChart>
    </ResponsiveContainer>
  );

  return (
    <ChartCard
      title="Posting cadence"
      cardKey="cadence"
      subtitle={
        monthCalendar
          ? "Month-by-month · all tracked history"
          : `Posts per day · ${span}`
      }
      icon={CalendarDays}
      accent="var(--chart-videos)"
      height={cadenceView === "calendar" ? "auto" : 220}
      delay={delay}
      action={
        <div
          role="group"
          aria-label="Cadence view"
          className="flex items-center gap-1 rounded-lg surface-secondary p-0.5"
        >
          <button
            type="button"
            aria-pressed={cadenceView === "calendar"}
            onClick={() => setCadenceView("calendar")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
              cadenceView === "calendar"
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" /> Calendar
          </button>
          <button
            type="button"
            aria-pressed={cadenceView === "bars"}
            onClick={() => setCadenceView("bars")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
              cadenceView === "bars"
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" /> Bars
          </button>
        </div>
      }
    >
      {/* Month-grid calendar — fetches its own per-month data, so it renders
          regardless of the windowed series' emptiness (an empty month shows a
          full all-gray grid, never a blank card). It stays MOUNTED (hidden)
          while Bars is active, so toggling Calendar↔Bars never resets the
          opened month or refetches. */}
      <div hidden={cadenceView !== "calendar"}>
        <PostingCalendarSection
          endpoint={calendarEndpoint}
          {...(calendarTitle !== undefined ? { title: calendarTitle } : {})}
        />
      </div>
      {cadenceView === "bars" &&
        (cadenceEmpty ? (
          <ChartEmpty
            icon={CalendarDays}
            {...chartEmptyCopy("posts", empty ?? { span })}
          />
        ) : (
          cadenceBars
        ))}
    </ChartCard>
  );
}

export interface EarningsCardProps {
  /** Accrued-per-day earnings series. */
  earnings: TrendsData["earnings"];
  /**
   * Human window span (e.g. "last 30 days"). ⚠️ EMPTY STATE ONLY now — the
   * `Accrued per day · ${span}` subtitle it used to feed was deleted on
   * 2026-09-01. The prop stays because a BLANK card still has to say which
   * window came back blank, and nothing else on it can.
   */
  span: string;
  /**
   * All-time + in-range facts so a blank card can say WHY it is blank. Three
   * different causes look identical without this: never published, published
   * outside these dates, or published inside them and genuinely unpaid.
   * Omitted (older callers/fixtures) → the honest generic copy.
   */
  empty?: ChartEmptyInput;
  delay?: number;
}

/** Earnings over time — accrued per day across the window. */
export function EarningsCard({
  earnings,
  span,
  empty,
  delay = 0.15,
}: EarningsCardProps) {
  const earningsData = earnings.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const earningsEmpty = allZero(earningsData.map((p) => p.earnings));

  return (
    /**
     * ⛔ NO SUBTITLE ON THIS CARD. Owner, 2026-09-01: *"accured pay and
     * earnings over time yeah get rid of it"*. It read
     * `Accrued per day · ${span}`, the second and last copy of that line (the
     * earnings calendar lost its own first).
     *
     * The window is NOT lost with it: the dashboard's range selector
     * (components/dashboard/RangeControls.tsx, "1d · 1w · 2w · 1m · All time ·
     * Custom") sits above every windowed card and drives this one, and the X
     * axis prints the real dates. `span` is still read below, for the empty
     * state, where nothing else can say which window came back blank.
     */
    <ChartCard
      title="Earnings over time"
      icon={DollarSign}
      accent="var(--chart-earnings)"
      height={220}
      delay={delay}
      cardKey="moneyTrend"
    >
      {earningsEmpty ? (
        <ChartEmpty
          icon={DollarSign}
          {...chartEmptyCopy("earnings", empty ?? { span })}
        />
      ) : (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={earningsData}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
          >
            <defs>
              <linearGradient id="fill-earnings" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor={ACCENT.earnings}
                  stopOpacity={0.4}
                />
                <stop
                  offset="95%"
                  stopColor={ACCENT.earnings}
                  stopOpacity={0}
                />
              </linearGradient>
            </defs>
            <CartesianGrid
              stroke={GRID_STROKE}
              strokeDasharray="3 3"
              vertical={false}
            />
            <XAxis
              dataKey="label"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={axisInterval(earningsData.length)}
              minTickGap={16}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCurrencyCompact}
              width={48}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              itemStyle={chartTooltipItemStyle}
              labelStyle={chartTooltipLabelStyle}
              formatter={(v) => [fmtCurrency(Number(v ?? 0)), "Earnings"]}
            />
            <Area
              type="monotone"
              dataKey="earnings"
              stroke={ACCENT.earnings}
              strokeWidth={2}
              fill="url(#fill-earnings)"
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </ChartCard>
  );
}

interface SectionHeadingProps {
  eyebrow: string;
  title: string;
  /** Optional right-aligned control (e.g. the Trends window toggle). */
  action?: ReactNode;
}

/**
 * Section band header: a small uppercase kicker stacked above a confident
 * title, with a short accent rule. Breaks the long dashboard into scannable,
 * editorial bands and sets the strong-weight type hierarchy for the section.
 * An optional `action` slot sits opposite the title for a section-scoped control.
 */
export function SectionHeading({ eyebrow, title, action }: SectionHeadingProps) {
  return (
    <div className="flex items-center gap-3">
      {/* The eyebrow is a LABEL, not an action. It used to carry the accent
          on both the rule and the text, which made a decorative section header
          louder than the page's real button. Neutral hairline + muted mono
          caps — the same typographic status idiom `/editing` uses. */}
      <span
        aria-hidden
        className="h-8 w-1 rounded-full"
        style={{ background: "var(--border-strong)" }}
      />
      <div>
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-themed-dim">
          {eyebrow}
        </p>
        <h2 className="text-body-sm text-themed">
          {title}
        </h2>
      </div>
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}
