"use client";

/**
 * Campaigns — visuals 9–12, the COMMUNITY leader's core lens (they place creators
 * into many named campaigns). Lead chart is per-campaign performance (horizontal
 * bars by views), then creators-per-campaign (10), brand breakdown (11), and a
 * campaign leaderboard (12) with a client-side views/earnings re-sort toggle.
 *
 * BRAND variant (`variant="brand"`): a brand owns ONE campaign, so the
 * "per-campaign across all members (top 8)" framing is wrong AND its source (the
 * ScheduledPost attribution lane) is empty for a brand. The brand variant instead
 * renders THIS campaign's per-creator performance from the PlatformPost-backed
 * `campaigns.brandCampaign` bundle (the same populated source as the hero KPIs),
 * and DROPS the two community-only cards — Brand breakdown (members-work-with-
 * brands is N/A for a brand) and the Campaign leaderboard (a single campaign can't
 * be ranked). All brand-variant additions are gated so the community dashboard +
 * its copy are byte-for-byte unchanged.
 *
 * Client-safe: types from `@/lib/community/dashboard-types`, primitives from
 * `./chart-kit`. Earnings are read-only METRICS (community) / accrued spend (brand).
 */
import { useMemo, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { Megaphone, Users, Building2, Trophy, DollarSign } from "lucide-react";
import type {
  CampaignsData,
  CampaignLeaderboardEntry,
  BrandCampaignData,
} from "@/lib/community/dashboard-types";
import { SectionHeading } from "./TrendsSection";
import {
  ChartCard,
  ChartEmpty,
  RankedBarList,
  Avatar,
  axisTick,
  chartTooltipStyle,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  fmtCompact,
  fmtCurrency,
  seqColor,
  GRID_STROKE,
} from "./chart-kit";
import type { RankedBarItem } from "./chart-kit";

/** Dashboard variant — community (default) renders visuals 9–12; brand renders the
 * single-campaign per-creator view and drops the community-only cards. */
export type DashboardVariant = "community" | "brand";

interface CampaignsSectionProps {
  campaigns: CampaignsData;
  /** Defaults to `"community"` (existing behavior — fully back-compatible). */
  variant?: DashboardVariant;
}

/** Truncate long campaign/brand names for y-axis ticks. */
function truncate(label: string, max = 16): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

type LeaderboardMetric = "views" | "earnings";

export function CampaignsSection({
  campaigns,
  variant = "community",
}: CampaignsSectionProps) {
  // BRAND variant: a single campaign, sourced from PlatformPost (populated).
  if (variant === "brand") {
    return <BrandCampaignSection data={campaigns.brandCampaign} />;
  }

  const { performance, creatorsPerCampaign, brands, leaderboard } = campaigns;

  const perfData = useMemo(
    () =>
      performance.slice(0, 8).map((p) => ({
        ...p,
        label: truncate(p.campaign),
      })),
    [performance],
  );

  const creatorItems: RankedBarItem[] = creatorsPerCampaign
    .slice(0, 8)
    .map((c, i) => ({
      id: c.campaign,
      label: truncate(c.campaign, 22),
      value: c.creatorCount,
      display: String(c.creatorCount),
      color: seqColor(i),
    }));

  const brandItems: RankedBarItem[] = brands.slice(0, 8).map((b, i) => ({
    id: b.brand,
    label: (
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <Building2 className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
        <span className="truncate">{b.brand}</span>
      </span>
    ),
    value: b.views,
    display: fmtCompact(b.views),
    color: seqColor(i),
  }));

  return (
    <section className="space-y-5">
      <SectionHeading eyebrow="Campaigns" title="Program performance" />

      {/* (9) Per-campaign performance — lead chart, horizontal bars by views. */}
      <ChartCard
        title="Campaign performance"
        subtitle="Views per campaign across all members (top 8)"
        icon={Megaphone}
        accent="var(--chart-1)"
        height={Math.max(220, perfData.length * 44 + 24)}
        delay={0.05}
      >
        {perfData.length === 0 ? (
          <ChartEmpty
            icon={Megaphone}
            message="No campaign activity yet"
            hint="Posts published into a campaign roll up here."
          />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              layout="vertical"
              data={perfData}
              margin={{ top: 4, right: 16, bottom: 0, left: 8 }}
            >
              <CartesianGrid
                stroke={GRID_STROKE}
                strokeDasharray="3 3"
                horizontal={false}
              />
              <XAxis
                type="number"
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                tickFormatter={fmtCompact}
              />
              <YAxis
                type="category"
                dataKey="label"
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                width={120}
              />
              <Tooltip
                cursor={{ fill: "var(--surface-hover)", radius: 4 }}
                contentStyle={chartTooltipStyle}
                itemStyle={chartTooltipItemStyle}
                labelStyle={chartTooltipLabelStyle}
                formatter={(v, _name, entry) => {
                  const row = entry?.payload as
                    | { videos?: number; earnings?: number; creatorCount?: number }
                    | undefined;
                  return [
                    `${Number(v ?? 0).toLocaleString()} views · ${
                      row?.videos ?? 0
                    } videos · ${fmtCurrency(row?.earnings ?? 0)} · ${
                      row?.creatorCount ?? 0
                    } creators`,
                    "Performance",
                  ];
                }}
              />
              <Bar dataKey="views" radius={[0, 4, 4, 0]} maxBarSize={26}>
                {perfData.map((_, i) => (
                  <Cell key={i} fill={seqColor(i)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* (10) Creators per campaign. */}
        <ChartCard
          title="Creators per campaign"
          subtitle="Distinct creators placed in each"
          icon={Users}
          accent="var(--chart-views)"
          height={260}
          delay={0.1}
        >
          {creatorItems.length === 0 ? (
            <ChartEmpty icon={Users} message="No campaigns yet" />
          ) : (
            <RankedBarList items={creatorItems} limit={7} />
          )}
        </ChartCard>

        {/* (11) Brand breakdown. */}
        <ChartCard
          title="Brand breakdown"
          subtitle="Views by brand members work with"
          icon={Building2}
          accent="var(--chart-videos)"
          height={260}
          delay={0.15}
        >
          {brandItems.length === 0 ? (
            <ChartEmpty icon={Building2} message="No brands linked yet" />
          ) : (
            <RankedBarList items={brandItems} limit={7} />
          )}
        </ChartCard>

        {/* (12) Campaign leaderboard. */}
        <ChartCard
          title="Campaign leaderboard"
          subtitle="Ranked, re-sortable"
          icon={Trophy}
          accent="var(--chart-5)"
          height={260}
          delay={0.2}
        >
          {leaderboard.length === 0 ? (
            <ChartEmpty icon={Trophy} message="No ranked campaigns yet" />
          ) : (
            <CampaignLeaderboard entries={leaderboard} />
          )}
        </ChartCard>
      </div>
    </section>
  );
}

interface CampaignLeaderboardProps {
  entries: CampaignLeaderboardEntry[];
}

/** Re-sortable campaign ranking (views ↔ earnings) — no refetch. */
function CampaignLeaderboard({ entries }: CampaignLeaderboardProps) {
  const [metric, setMetric] = useState<LeaderboardMetric>("views");

  const ranked = useMemo(() => {
    const sorted = [...entries].sort((a, b) =>
      metric === "views" ? b.views - a.views : b.earnings - a.earnings,
    );
    return sorted.map((e, i) => ({ ...e, displayRank: i + 1 }));
  }, [entries, metric]);

  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-end">
        <div className="flex items-center gap-1 rounded-lg surface-secondary p-0.5">
          {(["views", "earnings"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMetric(m)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                metric === m
                  ? "bg-[var(--surface)] text-themed shadow-sm"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <ul className="flex-1 space-y-1 overflow-y-auto pr-1">
        {ranked.map((e) => {
          const isPodium = e.displayRank <= 3;
          return (
            <li
              key={e.campaign}
              className="flex items-center gap-3 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[var(--surface-hover)]"
            >
              <span
                className={`nums inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold ${
                  isPodium
                    ? "bg-[color-mix(in_srgb,var(--chart-5)_16%,transparent)] text-amber-600 dark:text-amber-400"
                    : "bg-[var(--surface-secondary)] text-themed-dim"
                }`}
              >
                {e.displayRank}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
                {e.campaign}
              </span>
              <span className="nums shrink-0 text-sm font-semibold text-themed">
                {metric === "views"
                  ? `${fmtCompact(e.views)} views`
                  : fmtCurrency(e.earnings)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ───────────────────────────── BRAND variant ──────────────────────────────

interface BrandCampaignSectionProps {
  /** PlatformPost-backed single-campaign rollup; undefined when not a brand. */
  data?: BrandCampaignData;
}

/**
 * Brand single-campaign band. Two cards — THIS campaign's per-creator views (the
 * reframed visual 9, lead chart) and "Your creators" (the reframed visual 10).
 * No "across all members / per campaign (top 8)" framing, and NO Brand-breakdown
 * or Campaign-leaderboard cards (both community-only). Data comes from
 * PlatformPost (the same populated source the hero KPIs read), so a brand with
 * synced demo content shows real numbers instead of an empty ScheduledPost lane.
 */
function BrandCampaignSection({ data }: BrandCampaignSectionProps) {
  const byCreator = data?.byCreator ?? [];
  const campaignName = data?.campaignName ?? null;

  // Lead chart: per-creator views for the single campaign (horizontal bars).
  const perfData = useMemo(
    () =>
      byCreator.slice(0, 8).map((c) => ({
        ...c,
        label: truncate(c.name ?? "Unknown Creator", 16),
      })),
    [byCreator],
  );

  // "Your creators": same rows as a ranked bar list by views.
  const creatorItems: RankedBarItem[] = byCreator.slice(0, 8).map((c, i) => ({
    id: c.creatorId,
    label: (
      <span className="inline-flex items-center gap-2 min-w-0">
        <Avatar name={c.name} image={c.image} size={22} />
        <span className="truncate">{c.name ?? "Unknown Creator"}</span>
      </span>
    ),
    value: c.views,
    display: fmtCompact(c.views),
    color: seqColor(i),
  }));

  // "Top earners": the same roster ranked by ACCRUED SPEND. Money is fine
  // here — this is the brand's own payout ledger (the community variant never
  // reaches this component branch). Fills the second cell of the 2-up grid
  // that previously rendered empty (owner: "there's just an empty space next
  // to this block").
  const earnerItems: RankedBarItem[] = [...byCreator]
    .sort((a, b) => b.earnings - a.earnings)
    .slice(0, 8)
    .map((c, i) => ({
      id: c.creatorId,
      label: (
        <span className="inline-flex items-center gap-2 min-w-0">
          <Avatar name={c.name} image={c.image} size={22} />
          <span className="truncate">{c.name ?? "Unknown Creator"}</span>
        </span>
      ),
      value: c.earnings,
      display: fmtCurrency(c.earnings),
      color: seqColor(i),
    }));

  const perfSubtitle = campaignName
    ? `Views by creator · ${campaignName}`
    : "Views by creator";

  return (
    <section className="space-y-5">
      <SectionHeading eyebrow="Campaign" title="Your campaign" />

      {/* Reframed (9): THIS campaign's views by creator — lead chart. */}
      <ChartCard
        title="Campaign performance"
        subtitle={perfSubtitle}
        icon={Megaphone}
        accent="var(--chart-1)"
        height={Math.max(220, perfData.length * 44 + 24)}
        delay={0.05}
      >
        {perfData.length === 0 ? (
          <ChartEmpty
            icon={Megaphone}
            message="No campaign activity yet"
            hint="Your creators' posts roll up here as their content syncs."
          />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              layout="vertical"
              data={perfData}
              margin={{ top: 4, right: 16, bottom: 0, left: 8 }}
            >
              <CartesianGrid
                stroke={GRID_STROKE}
                strokeDasharray="3 3"
                horizontal={false}
              />
              <XAxis
                type="number"
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                tickFormatter={fmtCompact}
              />
              <YAxis
                type="category"
                dataKey="label"
                tick={axisTick}
                axisLine={false}
                tickLine={false}
                width={120}
              />
              <Tooltip
                cursor={{ fill: "var(--surface-hover)", radius: 4 }}
                contentStyle={chartTooltipStyle}
                itemStyle={chartTooltipItemStyle}
                labelStyle={chartTooltipLabelStyle}
                formatter={(v, _name, entry) => {
                  const row = entry?.payload as
                    | { videos?: number; earnings?: number }
                    | undefined;
                  return [
                    `${Number(v ?? 0).toLocaleString()} views · ${
                      row?.videos ?? 0
                    } videos · ${fmtCurrency(row?.earnings ?? 0)}`,
                    "Performance",
                  ];
                }}
              />
              <Bar dataKey="views" radius={[0, 4, 4, 0]} maxBarSize={26}>
                {perfData.map((_, i) => (
                  <Cell key={i} fill={seqColor(i)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Reframed (10): "Your creators" — ranked by views. */}
        <ChartCard
          title="Your creators"
          subtitle="Creators on this campaign, by views"
          icon={Users}
          accent="var(--chart-views)"
          height={260}
          delay={0.1}
        >
          {creatorItems.length === 0 ? (
            <ChartEmpty icon={Users} message="No creators yet" />
          ) : (
            <RankedBarList items={creatorItems} limit={7} />
          )}
        </ChartCard>

        {/* "Top earners" — accrued spend per creator. Fills the second grid
            cell that used to render as an empty gap (owner report). */}
        <ChartCard
          title="Top earners"
          subtitle="Creators on this campaign, by accrued earnings"
          icon={DollarSign}
          accent="var(--chart-earnings)"
          height={260}
          delay={0.15}
        >
          {earnerItems.length === 0 ? (
            <ChartEmpty icon={DollarSign} message="No earnings accrued yet" />
          ) : (
            <RankedBarList items={earnerItems} limit={7} />
          )}
        </ChartCard>
      </div>
    </section>
  );
}
