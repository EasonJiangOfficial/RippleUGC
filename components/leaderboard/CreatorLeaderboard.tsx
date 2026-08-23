"use client";

/**
 * CreatorLeaderboard — the ONE combined 🏆 "All-Time Leaderboard" section used
 * by BOTH the brand dashboard and the community leader surfaces (dashboard +
 * /community/leaderboard). It unifies what used to be several overlapping
 * rankings into a single section with a VIEW toggle:
 *
 * - **Top 5** (default): the original card row — header with a trophy +
 *   right-aligned "Most Views" / "Most Videos" segmented toggle, then FIVE
 *   creator cards (5-up desktop → 2-up → 1-up). Each card: large avatar circle
 *   (initial fallback in a neutral blue hue), a numbered rank chip under
 *   the avatar, the name, and the big metric value in blue. Rank styling: #1
 *   keeps the gold border + soft gold gradient + crown above the avatar (the
 *   deliberate "top" accent); all other ranks neutral.
 *
 *   Identity is AVATAR + NAME and nothing else. The per-platform @handle list
 *   that used to sit under the name is deliberately GONE (owner: "on
 *   leaderboard can you remove the visuals for the user names… I only wanted
 *   the usernames removed") — a creator with seven connected accounts used to
 *   stack seven @handle lines under one card. `entry.accounts` is still
 *   carried by the payload and rendered by nobody here.
 * - **All creators** (opt-in via `showAllCreatorsView`): EVERY creator as
 *   ranked ROWS (shared `RankedCreatorRows`) with GOLD / SILVER / BRONZE medal
 *   chips on ranks 1/2/3, ~15 rows then "Show more". Same metric toggle —
 *   the sort follows it in both views.
 *
 * "Most Views" / "Most Videos" is a CLIENT-side re-sort of the same payload —
 * pass the FULL ranked roster (each row carrying BOTH metrics) so the toggle
 * and the all-creators view stay honest without a refetch; the card view
 * always DISPLAYS the top 5 per sort.
 *
 * Click affordances are the SAME on every surface that mounts this section:
 * the card/row itself is the PRIMARY, non-destructive open-the-detail-page
 * action (`onSelect`), and `onViewAs` adds an explicit SECONDARY "View as"
 * (read-only impersonation) control to each card and row. Brand and community
 * leaders get both; only the endpoint behind `onViewAs` differs per side.
 *
 * Client-safe and money-free by type: rows carry views / videos / handles —
 * no earnings, no emails.
 */
import { useMemo, useState } from "react";
import { Crown, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RankedCreatorRows } from "./RankedCreatorRows";
import {
  ViewAsButton,
  fmtCompact,
  fmtMoney,
  type CreatorLeaderboardEntry,
  type LeaderboardMetric,
} from "./shared";

export type { CreatorLeaderboardEntry } from "./shared";

interface CreatorLeaderboardProps {
  /** FULL ranked roster — re-sorted client-side; the card view shows the top 5. */
  entries: ReadonlyArray<CreatorLeaderboardEntry>;
  /** Card header title. */
  title?: string;
  /** Renders skeleton cards while the caller is still fetching. */
  isLoading?: boolean;
  /** PRIMARY click per creator card/row — the creator/member detail page. */
  onSelect?: (creatorId: string) => void;
  /**
   * SECONDARY explicit "View as" action rendered on every card AND row
   * (read-only impersonation). Optional and backwards-compatible: surfaces
   * that omit it render exactly what they always did. Both leader dashboards
   * pass it — this affordance is NOT side-specific.
   */
  onViewAs?: (creatorId: string) => void;
  /**
   * Offers the "Top 5" / "All creators" view toggle (the combined dashboards).
   * Leave unset where a fuller list already lives elsewhere on the page
   * (e.g. /community/leaderboard pairs the cards with its own windowed list).
   */
  showAllCreatorsView?: boolean;
}

const METRICS: ReadonlyArray<{ value: LeaderboardMetric; label: string }> = [
  { value: "views", label: "Most Views" },
  { value: "videos", label: "Most Videos" },
];

/** Offered only when the payload carries leader-only earnings. */
const METRICS_WITH_EARNINGS: ReadonlyArray<{
  value: LeaderboardMetric;
  label: string;
}> = [...METRICS, { value: "earnings", label: "Top Earning" }];

type LeaderboardView = "top5" | "all";

const VIEWS: ReadonlyArray<{ value: LeaderboardView; label: string }> = [
  { value: "top5", label: "Top 5" },
  { value: "all", label: "All creators" },
];

/** The card view always displays the top FIVE of the active sort. */
const DISPLAY_COUNT = 5;

/** Distinct initial-avatar hue per rank — #1 gold ("top"), the rest neutral
 *  blue (off-palette sky/violet/orange/emerald rank tints collapsed to the
 *  single blue identity accent). */
const RANK_AVATAR_HUES = [
  "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
  "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
  "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
  "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
] as const;

/** Rank-chip treatment — gold #1 ("top"), neutral otherwise. */
function rankChipClass(rank: number): string {
  if (rank === 1) return "border-amber-400 bg-amber-400 text-white";
  return "border-themed bg-[var(--surface)] text-themed-muted";
}

/** Card chrome — #1 gets the gold border + soft gold gradient, rest neutral. */
function cardClass(rank: number): string {
  return rank === 1
    ? "border-amber-400/80 bg-gradient-to-b from-amber-400/15 via-amber-300/5 to-transparent"
    : "border-themed bg-[var(--surface-secondary)]";
}

/** One ranked creator card (see the file docblock for the reference layout). */
function LeaderCard({
  entry,
  rank,
  metric,
  onSelect,
  onViewAs,
}: {
  entry: CreatorLeaderboardEntry;
  rank: number;
  metric: LeaderboardMetric;
  onSelect?: (creatorId: string) => void;
  onViewAs?: (creatorId: string) => void;
}) {
  const body = (
    <>
      {/* Crown above the #1 avatar; a spacer keeps other avatars aligned. */}
      {rank === 1 ? (
        <Crown
          data-testid="top5-crown"
          aria-label="1st place"
          className="mb-1 h-5 w-5 text-amber-500"
        />
      ) : (
        <span aria-hidden className="mb-1 h-5 w-5" />
      )}

      {/* Big avatar — image, or an initial in the rank's hue. */}
      {entry.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={entry.image}
          alt={entry.name ?? "Creator"}
          className={`h-16 w-16 rounded-full object-cover ${
            rank === 1 ? "ring-2 ring-amber-400" : ""
          }`}
        />
      ) : (
        <span
          className={`flex h-16 w-16 items-center justify-center rounded-full text-xl font-bold ${
            RANK_AVATAR_HUES[(rank - 1) % RANK_AVATAR_HUES.length]
          } ${rank === 1 ? "ring-2 ring-amber-400" : ""}`}
        >
          {(entry.name ?? "?")[0]?.toUpperCase()}
        </span>
      )}

      {/* Numbered rank chip, tucked under the avatar. */}
      <span
        data-testid="top5-rank-chip"
        aria-label={`Rank ${rank}`}
        className={`z-10 -mt-2.5 flex h-6 w-6 items-center justify-center rounded-full border text-xs font-bold shadow-sm ${rankChipClass(
          rank,
        )}`}
      >
        {rank}
      </span>

      <span className="mt-2 w-full truncate text-sm font-semibold text-themed">
        {entry.name ?? "Unknown Creator"}
      </span>

      {/* NO @handle list here — identity is avatar + name. A creator with
          several connected accounts used to stack one @handle line per
          account under this name; the owner asked for exactly those username
          lines to go. `entry.accounts` stays on the payload, unrendered. */}

      {/* Big metric — the blue identity accent. */}
      <span className="mt-auto flex flex-col items-center pt-2">
        <span className="text-2xl font-bold leading-tight tabular-nums text-blue-600 dark:text-blue-400">
          {metric === "earnings"
            ? fmtMoney(entry.totalEarnings ?? 0)
            : metric === "views"
              ? fmtCompact(entry.totalViews)
              : entry.videoCount.toLocaleString()}
        </span>
        <span className="text-[11px] text-themed-dim">
          {metric === "earnings"
            ? "earned"
            : metric === "views"
              ? "views"
              : "videos"}
        </span>
        {/* Leader-only money line: always visible when the payload carries
            earnings and money is not already the big metric. */}
        {metric !== "earnings" && entry.totalEarnings != null && (
          <span className="mt-0.5 text-xs font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {fmtMoney(entry.totalEarnings)} earned
          </span>
        )}
      </span>
    </>
  );

  const className = `flex w-full flex-col items-center rounded-2xl border p-4 text-center transition-colors ${cardClass(
    rank,
  )} ${onSelect ? "cursor-pointer hover:bg-[var(--surface-hover)]" : ""}`;

  // Clickable cards are real <button>s (keyboard + AT for free); static cards
  // stay plain <div>s. Both carry data hooks for the rank-styling tests.
  const card = onSelect ? (
    <button
      type="button"
      data-testid="top5-card"
      data-rank={rank}
      onClick={() => onSelect(entry.creatorId)}
      className={className}
    >
      {body}
    </button>
  ) : (
    <div data-testid="top5-card" data-rank={rank} className={className}>
      {body}
    </div>
  );

  if (!onViewAs) return card;
  // "View as" is a SIBLING pinned to the card's top-right corner (the crown /
  // avatar column is centered, so the corner is free) — never nested inside
  // the card button.
  return (
    <div className="relative flex">
      {card}
      <span className="absolute right-2 top-2 z-10">
        <ViewAsButton entry={entry} onViewAs={onViewAs} />
      </span>
    </div>
  );
}

/** A small segmented toggle (shared chrome for the view + metric controls). */
function SegmentedToggle<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-center gap-1 rounded-lg surface-secondary p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
            value === o.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function CreatorLeaderboard({
  entries,
  title = "All-Time Leaderboard",
  isLoading = false,
  onSelect,
  onViewAs,
  showAllCreatorsView = false,
}: CreatorLeaderboardProps) {
  const [metric, setMetric] = useState<LeaderboardMetric>("views");
  const [view, setView] = useState<LeaderboardView>("top5");

  // Client-side re-sort of the FULL roster (NEW array — inputs are never
  // mutated): active metric desc, the other metric breaking ties, then name
  // for a stable order. The card view displays the top 5; the all-creators
  // rows view renders the whole ranking.
  const rankedAll = useMemo(() => {
    const primary = (e: CreatorLeaderboardEntry) =>
      metric === "earnings"
        ? (e.totalEarnings ?? 0)
        : metric === "views"
          ? e.totalViews
          : e.videoCount;
    const secondary = (e: CreatorLeaderboardEntry) =>
      metric === "views" ? e.videoCount : e.totalViews;
    return [...entries].sort(
      (a, b) =>
        primary(b) - primary(a) ||
        secondary(b) - secondary(a) ||
        (a.name ?? "").localeCompare(b.name ?? ""),
    );
  }, [entries, metric]);

  // The Top Earning toggle exists only when the payload is leader-scoped
  // (any entry carrying the leader-only earnings field).
  const hasEarnings = useMemo(
    () => entries.some((e) => e.totalEarnings != null),
    [entries],
  );

  const topFive = rankedAll.slice(0, DISPLAY_COUNT);
  const showRows = showAllCreatorsView && view === "all";

  return (
    <GlassCard className="p-0 overflow-hidden" data-dashboard-card="leaderboard">
      <div className="flex flex-wrap items-center gap-3 border-b border-themed px-5 py-4">
        <span role="img" aria-label="trophy" className="text-base leading-none">
          🏆
        </span>
        <h3 className="text-sm font-semibold text-themed">{title}</h3>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {showAllCreatorsView && (
            <SegmentedToggle
              label="Leaderboard view"
              options={VIEWS}
              value={view}
              onChange={setView}
            />
          )}
          <SegmentedToggle
            label="Leaderboard metric"
            options={hasEarnings ? METRICS_WITH_EARNINGS : METRICS}
            value={metric}
            onChange={setMetric}
          />
        </div>
      </div>

      <div className="p-5">
        {isLoading ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {Array.from({ length: DISPLAY_COUNT }).map((_, i) => (
              <div
                key={i}
                className="h-48 animate-pulse rounded-2xl bg-black/10 dark:bg-white/10"
              />
            ))}
          </div>
        ) : rankedAll.length === 0 ? (
          <div className="py-8 text-center">
            <Users className="mx-auto mb-3 h-10 w-10 text-themed-dim" />
            <p className="text-themed-muted">No leaderboard activity yet</p>
          </div>
        ) : showRows ? (
          <RankedCreatorRows
            entries={rankedAll}
            metric={metric}
            onSelect={onSelect}
            onViewAs={onViewAs}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {topFive.map((entry, i) => (
              <LeaderCard
                key={entry.creatorId}
                entry={entry}
                rank={i + 1}
                metric={metric}
                onSelect={onSelect}
                onViewAs={onViewAs}
              />
            ))}
          </div>
        )}
      </div>
    </GlassCard>
  );
}
