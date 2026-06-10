"use client";

/**
 * TopFiveLeaderboard — the shared 🏆 "All-Time Leaderboard" top-5 CARD row used
 * by BOTH the brand dashboard and the community leader surfaces (dashboard +
 * /community/leaderboard). One presentational component, props for the rows —
 * no duplicated card markup between sides.
 *
 * Layout (owner's reference design): header with a trophy + right-aligned
 * "Most Views" / "Most Videos" segmented toggle, then FIVE creator cards in a
 * responsive row (5-up desktop → 2-up → 1-up). Each card: large avatar circle
 * (initial fallback in a distinct hue per rank), a numbered rank chip under
 * the avatar, the name, per-platform @handles (IG / TikTok / YouTube icons,
 * one line each), and the big metric value in indigo/violet. Rank styling:
 * #1 gold border + soft gold gradient + a crown above the avatar; #3 a warm
 * orange tint on its avatar/chip; others neutral.
 *
 * "Most Views" / "Most Videos" is a CLIENT-side re-sort of the same payload —
 * pass the top ~10 rows (each carrying BOTH metrics) so the toggle stays
 * honest without a refetch; the component always DISPLAYS the top 5 per sort.
 *
 * Client-safe and money-free by type: rows carry views / videos / handles —
 * no earnings, no emails.
 */
import { useMemo, useState } from "react";
import { Crown, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import type { LeaderboardAccount } from "@/lib/community/types";

/**
 * Compact metric formatter (8123456 → "8.1M"). Local copy (mirrors chart-kit's
 * `fmtCompact`) so this card row never drags the recharts-importing chart-kit
 * module into recharts-free pages like /community/leaderboard.
 */
function fmtCompact(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

/**
 * One creator row the card leaderboard renders. A structural subset of
 * `CommunityLeaderboardEntry` (whose ranked output is directly assignable), so
 * both the community payloads and the brand dashboard payload pass through
 * unchanged. Deliberately NO earnings and NO email fields.
 */
export interface TopFiveLeaderboardEntry {
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  /** Per-platform handles (no "@"); rows without a lookup render none. */
  accounts?: LeaderboardAccount[];
}

interface TopFiveLeaderboardProps {
  /** Top rows, ~10 deep — re-sorted client-side; only the top 5 display. */
  entries: ReadonlyArray<TopFiveLeaderboardEntry>;
  /** Card header title. */
  title?: string;
  /** Renders skeleton cards while the caller is still fetching. */
  isLoading?: boolean;
  /** Optional click handler per creator card (e.g. "View as" / detail page). */
  onSelect?: (creatorId: string) => void;
}

type LeaderboardMetric = "views" | "videos";

const METRICS: ReadonlyArray<{ value: LeaderboardMetric; label: string }> = [
  { value: "views", label: "Most Views" },
  { value: "videos", label: "Most Videos" },
];

/** The card row always displays the top FIVE of the active sort. */
const DISPLAY_COUNT = 5;

/**
 * How many top rows callers should pass (`entries.slice(0, …)`) — deep enough
 * that the "Most Videos" re-sort stays honest without a refetch, matching the
 * server's handle-decoration depth (`LEADERBOARD_ACCOUNTS_LIMIT`).
 */
export const TOP_FIVE_SOURCE_ROWS = 10;

/** Distinct initial-avatar hue per rank — #1 gold, #3 warm (reference). */
const RANK_AVATAR_HUES = [
  "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  "bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  "bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300",
  "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
] as const;

/** Rank-chip treatment — gold #1, warm #3, neutral otherwise (reference). */
function rankChipClass(rank: number): string {
  if (rank === 1) return "border-amber-400 bg-amber-400 text-white";
  if (rank === 3)
    return "border-orange-300 bg-orange-100 text-orange-700 dark:border-orange-400/60 dark:bg-orange-500/20 dark:text-orange-300";
  return "border-themed bg-[var(--surface)] text-themed-muted";
}

/** Card chrome — #1 gets the gold border + soft gold gradient, rest neutral. */
function cardClass(rank: number): string {
  return rank === 1
    ? "border-amber-400/80 bg-gradient-to-b from-amber-400/15 via-amber-300/5 to-transparent"
    : "border-themed bg-[var(--surface-secondary)]";
}

/** One platform-icon + @handle line (platform-colored, like Top Creators). */
function AccountHandle({ account }: { account: LeaderboardAccount }) {
  const cls = "h-3 w-3 shrink-0";
  if (account.platform === "TIKTOK") {
    return (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-[11px] font-medium text-cyan-600 dark:text-cyan-400">
        <TikTokIcon className={cls} />
        <span className="truncate">@{account.username}</span>
      </span>
    );
  }
  if (account.platform === "INSTAGRAM") {
    return (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-[11px] font-medium text-pink-600 dark:text-pink-400">
        <InstagramIcon className={cls} />
        <span className="truncate">@{account.username}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400">
      <YouTubeIcon className={cls} />
      <span className="truncate">@{account.username}</span>
    </span>
  );
}

/** One ranked creator card (see the file docblock for the reference layout). */
function LeaderCard({
  entry,
  rank,
  metric,
  onSelect,
}: {
  entry: TopFiveLeaderboardEntry;
  rank: number;
  metric: LeaderboardMetric;
  onSelect?: (creatorId: string) => void;
}) {
  const accounts = entry.accounts ?? [];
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

      {/* Per-platform @handles — one line each. */}
      {accounts.length > 0 && (
        <span className="mt-1 flex w-full flex-col items-center gap-0.5">
          {accounts.map((a) => (
            <AccountHandle key={`${a.platform}:${a.username}`} account={a} />
          ))}
        </span>
      )}

      {/* Big metric — indigo/violet, per the reference. */}
      <span className="mt-auto flex flex-col items-center pt-2">
        <span className="text-2xl font-bold leading-tight tabular-nums text-indigo-600 dark:text-violet-400">
          {metric === "views"
            ? fmtCompact(entry.totalViews)
            : entry.videoCount.toLocaleString()}
        </span>
        <span className="text-[11px] text-themed-dim">
          {metric === "views" ? "views" : "videos"}
        </span>
      </span>
    </>
  );

  const className = `flex w-full flex-col items-center rounded-2xl border p-4 text-center transition-colors ${cardClass(
    rank,
  )} ${onSelect ? "cursor-pointer hover:bg-[var(--surface-hover)]" : ""}`;

  // Clickable cards are real <button>s (keyboard + AT for free); static cards
  // stay plain <div>s. Both carry data hooks for the rank-styling tests.
  return onSelect ? (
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
}

export function TopFiveLeaderboard({
  entries,
  title = "All-Time Leaderboard",
  isLoading = false,
  onSelect,
}: TopFiveLeaderboardProps) {
  const [metric, setMetric] = useState<LeaderboardMetric>("views");

  // Client-side re-sort of the supplied top rows (NEW array — inputs are never
  // mutated): active metric desc, the other metric breaking ties, then name
  // for a stable order. Display caps at the top 5.
  const ranked = useMemo(() => {
    const primary = (e: TopFiveLeaderboardEntry) =>
      metric === "views" ? e.totalViews : e.videoCount;
    const secondary = (e: TopFiveLeaderboardEntry) =>
      metric === "views" ? e.videoCount : e.totalViews;
    return [...entries]
      .sort(
        (a, b) =>
          primary(b) - primary(a) ||
          secondary(b) - secondary(a) ||
          (a.name ?? "").localeCompare(b.name ?? ""),
      )
      .slice(0, DISPLAY_COUNT);
  }, [entries, metric]);

  return (
    <GlassCard className="p-0 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-themed px-5 py-4">
        <span role="img" aria-label="trophy" className="text-base leading-none">
          🏆
        </span>
        <h3 className="text-sm font-semibold text-themed">{title}</h3>
        <div
          role="group"
          aria-label="Leaderboard metric"
          className="ml-auto flex items-center gap-1 rounded-lg surface-secondary p-0.5"
        >
          {METRICS.map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={metric === m.value}
              onClick={() => setMetric(m.value)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                metric === m.value
                  ? "bg-[var(--surface)] text-themed shadow-sm"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {m.label}
            </button>
          ))}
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
        ) : ranked.length === 0 ? (
          <div className="py-8 text-center">
            <Users className="mx-auto mb-3 h-10 w-10 text-themed-dim" />
            <p className="text-themed-muted">No leaderboard activity yet</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {ranked.map((entry, i) => (
              <LeaderCard
                key={entry.creatorId}
                entry={entry}
                rank={i + 1}
                metric={metric}
                onSelect={onSelect}
              />
            ))}
          </div>
        )}
      </div>
    </GlassCard>
  );
}
