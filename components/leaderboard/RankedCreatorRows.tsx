"use client";

/**
 * RankedCreatorRows — the ALL-CREATORS medal-badge row list shared by the
 * unified leaderboard's "All creators" view (brand + community dashboards) and
 * the windowed full list on /community/leaderboard.
 *
 * Each row: rank chip · avatar · name · per-platform @handles · right-aligned
 * primary metric (per the active Most Views / Most Videos sort) with the other
 * metric quiet beneath. Ranks 1/2/3 carry GOLD / SILVER / BRONZE medal-colored
 * chips; the rest are plain numbers. Long lists collapse to `pageSize` rows
 * (~15) with a "Show more" expander — purely client-side, the caller already
 * holds the full roster.
 *
 * The ENTRIES PROP IS ALREADY SORTED — rank is positional (index + 1). The
 * unified leaderboard sorts by the active metric before passing entries; the
 * community list passes the server-ranked window payload as-is. This component
 * never re-sorts (and never mutates its inputs).
 *
 * Clickable rows are real <button>s (keyboard + AT for free) and delegate to
 * `onSelect(creatorId)` — the caller owns the per-surface behavior (brand →
 * creator detail page; community → "View as" session). Money- and email-free
 * by type.
 */
import { useEffect, useState } from "react";
import {
  AccountHandle,
  fmtCompact,
  fmtMoney,
  type CreatorLeaderboardEntry,
  type LeaderboardMetric,
} from "./shared";

/** Rows shown initially and added per "Show more" click. */
export const RANKED_ROWS_PAGE_SIZE = 15;

interface RankedCreatorRowsProps {
  /** FULL roster, ALREADY sorted — rank is positional (index + 1). */
  entries: ReadonlyArray<CreatorLeaderboardEntry>;
  /** Which metric leads the right-hand column. Defaults to views. */
  metric?: LeaderboardMetric;
  /** Optional click handler per row (e.g. "View as" / detail page). */
  onSelect?: (creatorId: string) => void;
  /** Collapse depth for long lists. Defaults to {@link RANKED_ROWS_PAGE_SIZE}. */
  pageSize?: number;
}

const MEDALS = ["gold", "silver", "bronze"] as const;

/** Medal-colored rank chips — gold #1, silver #2, bronze #3, rest neutral. */
function rankBadgeClass(rank: number): string {
  if (rank === 1) return "border-amber-400 bg-amber-400 text-white";
  if (rank === 2)
    return "border-slate-300 bg-slate-300 text-slate-700 dark:border-slate-400 dark:bg-slate-400 dark:text-slate-900";
  if (rank === 3) return "border-orange-400 bg-orange-400 text-white";
  return "border-themed bg-[var(--surface)] text-themed-muted";
}

/** One ranked row's body (chip · avatar · identity · metrics). */
function RowBody({
  entry,
  rank,
  metric,
}: {
  entry: CreatorLeaderboardEntry;
  rank: number;
  metric: LeaderboardMetric;
}) {
  const accounts = entry.accounts ?? [];
  const medal = rank <= 3 ? MEDALS[rank - 1] : undefined;
  return (
    <>
      {/* Rank chip — medal-colored for the podium, plain number beyond. */}
      <span
        data-testid="lb-rank-badge"
        data-medal={medal}
        aria-label={medal ? `Rank ${rank}, ${medal} medal` : `Rank ${rank}`}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold shadow-sm ${rankBadgeClass(
          rank,
        )}`}
      >
        {rank}
      </span>

      {/* Avatar — image, or an initial fallback. */}
      {entry.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={entry.image}
          alt={entry.name ?? "Creator"}
          className="h-8 w-8 shrink-0 rounded-full object-cover"
        />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
          {(entry.name ?? "?")[0]?.toUpperCase()}
        </span>
      )}

      {/* Identity: name + per-platform @handles. */}
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-semibold text-themed">
          {entry.name ?? "Unknown Creator"}
        </span>
        {accounts.length > 0 && (
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {accounts.map((a) => (
              <AccountHandle key={`${a.platform}:${a.username}`} account={a} />
            ))}
          </span>
        )}
      </span>

      {/* Metrics — the active sort's metric dominant, the other quiet below.
          Leader-only earnings render as an extra emerald line whenever the
          payload carries them (and lead when Top Earning is the sort). */}
      <span className="shrink-0 text-right">
        <span className="block text-sm font-bold leading-tight tabular-nums text-themed">
          {metric === "earnings"
            ? fmtMoney(entry.totalEarnings ?? 0)
            : metric === "views"
              ? fmtCompact(entry.totalViews)
              : entry.videoCount.toLocaleString()}
        </span>
        <span className="block text-[10px] leading-tight text-themed-dim">
          {metric === "earnings"
            ? "earned"
            : metric === "views"
              ? "views"
              : "videos"}
        </span>
        <span className="mt-0.5 block text-[11px] tabular-nums text-themed-muted">
          {metric === "views"
            ? `${entry.videoCount.toLocaleString()} video${
                entry.videoCount === 1 ? "" : "s"
              }`
            : `${fmtCompact(entry.totalViews)} views`}
        </span>
        {metric !== "earnings" && entry.totalEarnings != null && (
          <span className="mt-0.5 block text-[11px] font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {fmtMoney(entry.totalEarnings)} earned
          </span>
        )}
      </span>
    </>
  );
}

export function RankedCreatorRows({
  entries,
  metric = "views",
  onSelect,
  pageSize = RANKED_ROWS_PAGE_SIZE,
}: RankedCreatorRowsProps) {
  const [visibleCount, setVisibleCount] = useState(pageSize);

  // A new roster (window change / metric re-sort produces a NEW array) resets
  // the collapse depth so the expansion never carries over unpredictably.
  useEffect(() => {
    setVisibleCount(pageSize);
  }, [entries, pageSize]);

  const visible = entries.slice(0, visibleCount);
  const remaining = entries.length - visible.length;

  const rowClass =
    "flex w-full items-center gap-3 rounded-xl px-2 py-2 transition-colors";

  return (
    <>
      <ol className="space-y-1.5">
        {visible.map((entry, i) => (
          <li key={entry.creatorId}>
            {onSelect ? (
              <button
                type="button"
                data-testid="lb-row"
                data-rank={i + 1}
                onClick={() => onSelect(entry.creatorId)}
                className={`${rowClass} cursor-pointer hover:bg-[var(--surface-hover)]`}
              >
                <RowBody entry={entry} rank={i + 1} metric={metric} />
              </button>
            ) : (
              <div data-testid="lb-row" data-rank={i + 1} className={rowClass}>
                <RowBody entry={entry} rank={i + 1} metric={metric} />
              </div>
            )}
          </li>
        ))}
      </ol>

      {remaining > 0 && (
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + pageSize)}
            className="rounded-lg surface-secondary px-4 py-2 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
          >
            Show more
          </button>
        </div>
      )}
    </>
  );
}
