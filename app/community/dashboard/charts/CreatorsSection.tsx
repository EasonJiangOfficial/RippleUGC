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
  /** Org-hidden roster cards. Off omits that card; siblings reflow. */
  hiddenCards?: ReadonlySet<string> | readonly string[];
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

export function CreatorsSection({ creators, hiddenCards }: CreatorsSectionProps) {
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const showActivity = !hidden.has("rosterActivity");
  const showAvgViews = !hidden.has("rosterAvgViews");
  const showEngagement = !hidden.has("rosterEngagement");
  const showMomentum = !hidden.has("rosterMomentum");
  const { activity, engagement, momentum, avgViews } = creators;
  if (!showActivity && !showAvgViews && !showEngagement && !showMomentum) {
    return null;
  }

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
      color: "var(--chart-neutral)",
    },
  ];
  const activityEmpty = activity.total === 0;

  return (
    <section className="space-y-5">
      <SectionHeading eyebrow="Creators" title="Roster health" />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* (5) Active vs dormant donut. */}
        {showActivity && (
        <ChartCard
          title="Active vs. dormant"
          subtitle={`Posted within ${activity.activeWindowDays} days`}
          icon={Activity}
          accent="var(--chart-earnings)"
          height={240}
          delay={0.05}
          cardKey="rosterActivity"
        >
          {activityEmpty ? (
            <ChartEmpty
              icon={Users}
              message="No members to classify yet"
              hint="This splits your roster into members who posted recently and members who did not. Add members to see it."
            />
          ) : (
            <Donut
              slices={activitySlices}
              centerValue={fmtCompact(activity.total)}
              centerLabel="members"
              valueFormatter={(n) => String(Math.round(n))}
            />
          )}
        </ChartCard>
        )}

        {/* (8) Avg views per video. */}
        {showAvgViews && (
        <ChartCard
          title="Avg. views per video"
          subtitle="Total views ÷ video count, per member"
          icon={Gauge}
          accent="var(--chart-views)"
          height={240}
          delay={0.1}
          cardKey="rosterAvgViews"
        >
          {avgViews.length === 0 ? (
            <ChartEmpty
              icon={Gauge}
              message="No videos yet"
              hint="Average views per video appears once your members have published something."
            />
          ) : (
            <RankedBarList items={avgViewsItems(avgViews)} limit={6} />
          )}
        </ChartCard>
        )}

        {/* (6) Engagement rate. */}
        {showEngagement && (
        <ChartCard
          title="Engagement rate"
          subtitle="(Likes + comments) ÷ views, per member"
          icon={Heart}
          accent="var(--chart-6)"
          height={260}
          delay={0.15}
          cardKey="rosterEngagement"
        >
          {engagement.length === 0 ? (
            <ChartEmpty
              icon={Heart}
              message="No engagement data yet"
              hint="Likes and comments per member appear once their published posts pick some up."
            />
          ) : (
            <RankedBarList items={engagementItems(engagement)} limit={6} />
          )}
        </ChartCard>
        )}

        {/* (7) Momentum / most-improved. */}
        {showMomentum && (
        <ChartCard
          title="Momentum"
          subtitle="Last 7 days vs. the 7 before, by views"
          icon={TrendingUp}
          accent="var(--chart-videos)"
          height={260}
          delay={0.2}
          cardKey="rosterMomentum"
        >
          {momentum.length === 0 ? (
            <ChartEmpty
              icon={TrendingUp}
              message="No movement in the last 7 days"
              hint="This compares the last 7 days against the 7 before. No member's views moved enough to rank."
            />
          ) : (
            <MomentumList rows={momentum.slice(0, 6)} />
          )}
        </ChartCard>
        )}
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
            <p className="nums text-xs text-themed-dim">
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
