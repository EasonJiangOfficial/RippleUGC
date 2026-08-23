"use client";

/**
 * MONEY-FREE Trends band for the CREATOR-FACING member view. The money-stripped
 * twin of the leader dashboard's `TrendsSection`: the full-width views-by-platform
 * stacked area (1), posting cadence (2), and new-members growth (4) — but the
 * leader's "Earnings over time" band (3) is INTENTIONALLY OMITTED, and the
 * `MemberTrendsData` it consumes carries no earnings series.
 *
 * Reuses the EXACT chart designs + the SHARED chart-kit primitives (themed axes,
 * tooltips, gradients, empty states, the `SectionHeading` band header, the
 * `WindowToggle`) so the member view matches the dashboard. The remaining two
 * sub-charts sit in a 2-up grid (the leader's 3-up minus the earnings card).
 *
 * Client-safe: types from `@/lib/community/member-view/dashboard-types`,
 * primitives from `@/app/community/dashboard/charts/*` — NEVER the
 * `@/lib/community` server barrel.
 */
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
import { Layers, CalendarDays, UserPlus } from "lucide-react";
import type { MemberTrendsData } from "@/lib/community/member-view/dashboard-types";
import { SectionHeading, trendPairRowClass } from "@/app/community/dashboard/charts/TrendsSection";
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
  fmtDayShort,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";

/**
 * Accepted trends input: the community `MemberTrendsData` (new-members series
 * present), OR a campaign-scoped bundle where `newMembers` is OMITTED — the
 * per-campaign creator analytics reuses this section without a membership
 * growth lane (a campaign cohort has no joins series). When `newMembers` is
 * absent the new-members chart is not rendered and the cadence chart goes
 * full-width.
 */
export interface MemberTrendsInput
  extends Omit<MemberTrendsData, "newMembers"> {
  newMembers?: MemberTrendsData["newMembers"];
}

interface MemberTrendsSectionProps {
  trends: MemberTrendsInput;
  /** Section-scoped control rendered on the heading (the 30d/90d window toggle). */
  windowControl?: ReactNode;
  /** Heading title override — defaults to the community wording. */
  title?: string;
  /**
   * Stable block keys to omit from the pair-row (cadence / joins). Omitted
   * cards are not mounted, so the leftover sibling goes full width.
   */
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

function windowLabel(window: MemberTrendsData["window"]): string {
  return window === "90d" ? "last 90 days" : "last 30 days";
}

/** True when every numeric field across the series is zero (empty community). */
function allZero(values: number[]): boolean {
  return values.every((v) => !v);
}

export function MemberTrendsSection({
  trends,
  windowControl,
  title = "Reach & growth over time",
  hiddenCards,
}: MemberTrendsSectionProps) {
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const { window, viewsByPlatform, cadence, newMembers } = trends;
  const span = windowLabel(window);

  const viewsData = viewsByPlatform.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const cadenceData = cadence.map((p) => ({ ...p, label: fmtDayShort(p.date) }));
  const membersData = (newMembers ?? []).map((p) => ({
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
  // Empty ONLY when there are no joins AND no standing roster (mirrors the
  // leader dashboard — an established community with no joins in the window
  // still shows a meaningful flat cumulative line).
  const membersEmpty =
    allZero(membersData.map((p) => p.joined)) &&
    allZero(membersData.map((p) => p.cumulative));
  const showViewsTrend = !hidden.has("viewsTrend");
  const showCadence = !hidden.has("cadence");
  const showJoins = Boolean(newMembers) && !hidden.has("joins");
  const pairCount = Number(showCadence) + Number(showJoins);
  if (!showViewsTrend && pairCount === 0) {
    return null;
  }

  return (
    <section className="space-y-5">
      <SectionHeading eyebrow="Trends" title={title} action={windowControl} />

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
          <ChartEmpty
            icon={Layers}
            message={`No views in the ${span}`}
            hint="Views land here as members' connected accounts sync their posts. Switch the range above to look further back."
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
                    id={`mv-fill-${p}`}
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
                  fill={`url(#mv-fill-${p})`}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </ChartCard>
      )}

      {pairCount > 0 && (
      <div
        data-testid="trend-pair-row"
        className={trendPairRowClass(pairCount)}
      >
        {/* (2) Posting cadence. */}
        {showCadence && (
        <ChartCard
          title="Posting cadence"
          subtitle={`Posts per day · ${span}`}
          icon={CalendarDays}
          accent="var(--chart-videos)"
          height={220}
          delay={0.1}
          cardKey="cadence"
        >
          {cadenceEmpty ? (
            <ChartEmpty
              icon={CalendarDays}
              message={`No posts in the ${span}`}
              hint="Nobody published in these dates. Switch the range above to look further back."
            />
          ) : (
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
          )}
        </ChartCard>
        )}

        {/* (4) New members over time — only when the series exists (community
            scope; a campaign cohort has no joins lane). */}
        {showJoins && (
        <ChartCard
          title="New members"
          subtitle={`Joins per day + cumulative · ${span}`}
          icon={UserPlus}
          accent="var(--chart-members)"
          height={220}
          delay={0.15}
          cardKey="joins"
        >
          {membersEmpty ? (
            <ChartEmpty
              icon={UserPlus}
              message={`Nobody joined in the ${span}`}
              hint="This counts sign-ups to the community, not posts. Switch the range above to see earlier joins."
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
