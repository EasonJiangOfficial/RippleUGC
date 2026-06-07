"use client";

/**
 * Creators health — visuals 5–8: active-vs-dormant donut (5), engagement-rate
 * ranked list (6), momentum ▲/▼ most-improved list (7), and avg-views-per-video
 * ranked list (8). Two rows of 2-up cards, each list capped + scrollable.
 *
 * Client-safe: types from `@/lib/community/dashboard-types`, primitives from
 * `./chart-kit`.
 */
import { Activity, Heart, TrendingUp, Gauge, Users } from "lucide-react";
import type {
  CreatorsHealthData,
  EngagementRow,
  AvgViewsRow,
  MomentumRow,
} from "@/lib/community/dashboard-types";
import { SectionHeading } from "./TrendsSection";
import {
  ChartCard,
  ChartEmpty,
  Donut,
  RankedBarList,
  Avatar,
  DeltaPill,
  ACCENT,
  seqColor,
  fmtCompact,
  fmtRatePct,
} from "./chart-kit";
import type { RankedBarItem } from "./chart-kit";

interface CreatorsSectionProps {
  creators: CreatorsHealthData;
}

function memberLabel(name: string | null, image: string | null) {
  return (
    <span className="inline-flex items-center gap-2 min-w-0">
      <Avatar name={name} image={image} size={22} />
      <span className="truncate">{name ?? "Unknown Member"}</span>
    </span>
  );
}

function engagementItems(rows: EngagementRow[]): RankedBarItem[] {
  return rows.map((r, i) => ({
    id: r.creatorId,
    label: memberLabel(r.name, r.image),
    value: r.rate,
    display: fmtRatePct(r.rate),
    color: seqColor(i),
  }));
}

function avgViewsItems(rows: AvgViewsRow[]): RankedBarItem[] {
  return rows.map((r, i) => ({
    id: r.creatorId,
    label: memberLabel(r.name, r.image),
    value: r.avgViews,
    display: fmtCompact(r.avgViews),
    color: seqColor(i),
  }));
}

export function CreatorsSection({ creators }: CreatorsSectionProps) {
  const { activity, engagement, momentum, avgViews } = creators;

  const activitySlices = [
    {
      id: "active",
      label: `Active (≤${activity.activeWindowDays}d)`,
      value: activity.active,
      color: ACCENT.positive,
    },
    {
      id: "dormant",
      label: "Dormant",
      value: activity.dormant,
      color: "#94A3B8",
    },
  ];
  const activityEmpty = activity.total === 0;

  return (
    <section className="space-y-4">
      <SectionHeading eyebrow="Creators" title="Roster health" />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* (5) Active vs dormant donut. */}
        <ChartCard
          title="Active vs. dormant"
          subtitle={`Posted within ${activity.activeWindowDays} days`}
          icon={Activity}
          iconColor="text-emerald-500 dark:text-emerald-400"
          height={240}
          delay={0.05}
        >
          {activityEmpty ? (
            <ChartEmpty icon={Users} message="No members to classify yet" />
          ) : (
            <Donut
              slices={activitySlices}
              centerValue={fmtCompact(activity.total)}
              centerLabel="members"
              valueFormatter={(n) => String(Math.round(n))}
            />
          )}
        </ChartCard>

        {/* (8) Avg views per video. */}
        <ChartCard
          title="Avg. views per video"
          subtitle="Total views ÷ video count, per member"
          icon={Gauge}
          iconColor="text-cyan-500 dark:text-cyan-400"
          height={240}
          delay={0.1}
        >
          {avgViews.length === 0 ? (
            <ChartEmpty icon={Gauge} message="No videos yet" />
          ) : (
            <RankedBarList items={avgViewsItems(avgViews)} limit={6} />
          )}
        </ChartCard>

        {/* (6) Engagement rate. */}
        <ChartCard
          title="Engagement rate"
          subtitle="(Likes + comments) ÷ views, per member"
          icon={Heart}
          iconColor="text-pink-500 dark:text-pink-400"
          height={260}
          delay={0.15}
        >
          {engagement.length === 0 ? (
            <ChartEmpty icon={Heart} message="No engagement data yet" />
          ) : (
            <RankedBarList items={engagementItems(engagement)} limit={6} />
          )}
        </ChartCard>

        {/* (7) Momentum / most-improved. */}
        <ChartCard
          title="Momentum"
          subtitle="Last 7 days vs. the 7 before, by views"
          icon={TrendingUp}
          iconColor="text-violet-500 dark:text-violet-400"
          height={260}
          delay={0.2}
        >
          {momentum.length === 0 ? (
            <ChartEmpty icon={TrendingUp} message="No recent movement" />
          ) : (
            <MomentumList rows={momentum.slice(0, 6)} />
          )}
        </ChartCard>
      </div>
    </section>
  );
}

interface MomentumListProps {
  rows: MomentumRow[];
}

/** Ranked ▲/▼ list: member + recent-window views + delta pill. */
function MomentumList({ rows }: MomentumListProps) {
  return (
    <ul className="space-y-3 overflow-y-auto pr-1" style={{ maxHeight: "100%" }}>
      {rows.map((r) => (
        <li key={r.creatorId} className="flex items-center gap-3">
          <Avatar name={r.name} image={r.image} size={28} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-themed">
              {r.name ?? "Unknown Member"}
            </p>
            <p className="text-xs text-themed-dim tabular-nums">
              {fmtCompact(r.recentViews)} views ·{" "}
              {r.delta >= 0 ? "+" : "−"}
              {fmtCompact(Math.abs(r.delta))} vs prior
            </p>
          </div>
          <DeltaPill direction={r.direction} deltaPct={r.deltaPct} />
        </li>
      ))}
    </ul>
  );
}
