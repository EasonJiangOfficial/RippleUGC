"use client";

/**
 * Trends — visuals 1–4. Lead chart is the full-width stacked
 * views-by-platform area (Instagram / TikTok / YouTube, plus Facebook
 * whenever the window has FB views), then a 3-up row of
 * posting cadence (bars), earnings over time (area), and new-members growth
 * (area + cumulative line).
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
import { PostingCadenceCalendar } from "@/components/charts/PostingCadenceCalendar";
import { PostingCalendarSection } from "@/app/brand/dashboard/PostingCalendarSection";
import type { TrendsData } from "@/lib/community/dashboard-types";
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
} from "./chart-kit";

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
   * Dashboard variant. `"brand"` swaps the cadence card's Calendar view from
   * the 53-week heatmap strip to the month-grid posting calendar (the
   * "All Creators Videos Calendar" month-by-month browser, which fetches its
   * own per-month data — the windowed 30/90d cadence series can't span all
   * tracked history). The COMMUNITY dashboard never sets this and keeps the
   * existing heatmap untouched. The Bars view is identical on both variants.
   */
  variant?: DashboardVariant;
  /**
   * BRAND-only: render the "Engagement rate" over-time card (owner: "make
   * sure there's engagement rate over time as a graph on the brand side") in
   * the 3-up grid slot the removed Earnings card freed. The community
   * dashboard never sets this — its Trends band is byte-for-byte unchanged
   * (its per-creator engagement visual lives in CreatorsSection).
   */
  showEngagementRate?: boolean;
}

function windowLabel(window: TrendsData["window"]): string {
  return window === "90d" ? "last 90 days" : "last 30 days";
}

/** True when every numeric field across the series is zero (empty community). */
function allZero(values: number[]): boolean {
  return values.every((v) => !v);
}

export function TrendsSection({
  trends,
  windowControl,
  hideEarnings = false,
  variant = "community",
  showEngagementRate = false,
}: TrendsSectionProps) {
  const { window, viewsByPlatform, cadence, earnings, newMembers } = trends;
  // Optional series (older payload fixtures may omit it) — coalesce so the
  // brand card renders an empty state, never crashes.
  const engagementRate = trends.engagementRate ?? [];
  const span = windowLabel(window);
  // Cadence card view — GitHub-style calendar heatmap (default; reads cadence
  // at a glance) ↔ the original posts-per-day bars. Same toggle as the brand
  // creator-detail cadence section (owner: "there should be a calendar option
  // on here instead of just bars").
  const [cadenceView, setCadenceView] = useState<"calendar" | "bars">(
    "calendar",
  );
  // BRAND-only: the Calendar view is the month-grid browser instead of the
  // 53-week heatmap. It spans ALL tracked history (own per-month fetch), so it
  // must render even when the WINDOWED cadence series is empty — the windowed
  // empty state only applies to the heatmap/bars views.
  const brandMonthCalendar = variant === "brand" && cadenceView === "calendar";

  const viewsData = viewsByPlatform.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const cadenceData = cadence.map((p) => ({ ...p, label: fmtDayShort(p.date) }));
  const earningsData = earnings.map((p) => ({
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
  // FACEBOOK joins the stack/legend ONLY when the window actually has FB
  // views (older payloads may omit the key entirely) — a zero-FB dataset
  // renders exactly as before: three areas, three legend entries.
  const stackedPlatforms = PLATFORM_ORDER.filter(
    (p) => p !== "FACEBOOK" || viewsData.some((d) => (d.FACEBOOK ?? 0) > 0),
  );
  const cadenceEmpty = allZero(cadenceData.map((p) => p.posts));
  const earningsEmpty = allZero(earningsData.map((p) => p.earnings));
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

  return (
    <section className="space-y-5">
      <SectionHeading
        eyebrow="Trends"
        title="Reach & growth over time"
        action={windowControl}
      />

      {/* (1) Views over time, stacked by platform — full-width lead chart. */}
      <ChartCard
        title="Views by platform"
        subtitle={`Daily views, stacked by platform · ${span}`}
        icon={Layers}
        accent="var(--chart-views)"
        height={300}
        delay={0.05}
      >
        {viewsEmpty ? (
          <ChartEmpty
            icon={Layers}
            message="No views recorded in this window"
            hint="Once members' connected accounts sync posts, views appear here."
          />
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

      {/* 3-up: cadence · earnings (community) / engagement rate (brand) ·
          new members. Brand hides the earnings card (its own spend isn't a
          trend it tracks here) and the engagement-rate card takes its slot;
          a brand-less, engagement-less combination falls back to 2-up so the
          row stays balanced. */}
      <div
        className={`grid grid-cols-1 gap-4 ${
          2 + (hideEarnings ? 0 : 1) + (showEngagementRate ? 1 : 0) >= 3
            ? "lg:grid-cols-3"
            : "lg:grid-cols-2"
        }`}
      >
        {/* (2) Posting cadence — calendar (default) ↔ bars toggle. COMMUNITY
            keeps the GitHub-style heatmap strip; BRAND's Calendar view is the
            month-grid browser (PostingCalendarSection) spanning all tracked
            history. The original bar chart stays one click away on both. */}
        <ChartCard
          title="Posting cadence"
          subtitle={
            brandMonthCalendar
              ? "Month-by-month · all tracked history"
              : `Posts per day · ${span}`
          }
          icon={CalendarDays}
          accent="var(--chart-videos)"
          height={cadenceView === "calendar" ? "auto" : 220}
          delay={0.1}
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
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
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
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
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
          {(() => {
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

            if (variant === "brand") {
              /* BRAND month-grid calendar — fetches its own per-month data, so
                 it renders regardless of the windowed series' emptiness (an
                 empty month shows a full all-gray grid, never a blank card).
                 It stays MOUNTED (hidden) while Bars is active, so toggling
                 Calendar↔Bars never resets the opened month or refetches. */
              return (
                <>
                  <div hidden={cadenceView !== "calendar"}>
                    <PostingCalendarSection />
                  </div>
                  {cadenceView === "bars" &&
                    (cadenceEmpty ? (
                      <ChartEmpty
                        icon={CalendarDays}
                        message="No posts in this window"
                      />
                    ) : (
                      cadenceBars
                    ))}
                </>
              );
            }

            if (cadenceEmpty) {
              return (
                <ChartEmpty
                  icon={CalendarDays}
                  message="No posts in this window"
                />
              );
            }
            return cadenceView === "calendar" ? (
              <PostingCadenceCalendar
                // CadencePoint { date, posts } → CadenceDay { date, count }.
                // The series is already continuous + zero-seeded per UTC day.
                days={cadence.map((p) => ({ date: p.date, count: p.posts }))}
                totalPosts={cadence.reduce((sum, p) => sum + p.posts, 0)}
              />
            ) : (
              cadenceBars
            );
          })()}
        </ChartCard>

        {/* (3) Earnings over time (community-leader only — a brand hides it,
            see hideEarnings). */}
        {!hideEarnings && (
        <ChartCard
          title="Earnings over time"
          subtitle={`Accrued per day · ${span}`}
          icon={DollarSign}
          accent="var(--chart-earnings)"
          height={220}
          delay={0.15}
        >
          {earningsEmpty ? (
            <ChartEmpty
              icon={DollarSign}
              message="No earnings in this window"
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
        )}

        {/* (3b) Engagement rate over time (brand variant only — takes the grid
            slot the removed Earnings card freed; community untouched). */}
        {showEngagementRate && (
          <ChartCard
            title="Engagement rate"
            subtitle={`(Likes + comments) ÷ views, per day · ${span}`}
            icon={Heart}
            accent="var(--chart-6)"
            height={220}
            delay={0.15}
          >
            {engagementEmpty ? (
              <ChartEmpty
                icon={Heart}
                message="No engagement in this window"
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
        <ChartCard
          title="New members"
          subtitle={`Joins per day + cumulative · ${span}`}
          icon={UserPlus}
          accent="var(--chart-members)"
          height={220}
          delay={0.2}
        >
          {membersEmpty ? (
            <ChartEmpty icon={UserPlus} message="No new members in this window" />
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
      </div>
    </section>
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
      <span
        aria-hidden
        className="h-8 w-1 rounded-full"
        style={{ background: "var(--color-primary)" }}
      />
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
          {eyebrow}
        </p>
        <h2 className="text-xl font-bold leading-tight tracking-tight text-themed">
          {title}
        </h2>
      </div>
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}
