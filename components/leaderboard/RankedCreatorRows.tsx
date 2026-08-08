"use client";

/**
 * RankedCreatorRows — the ALL-CREATORS medal-badge row list shared by the
 * unified leaderboard's "All creators" view (brand + community dashboards) and
 * the windowed full list on /community/leaderboard.
 *
 * Each row: rank chip · avatar · name · right-aligned primary metric (per the
 * active Most Views / Most Videos sort) with the other metric quiet beneath.
 * Rank #1 carries the gold "top" chip; #2/#3 (and the rest) are neutral
 * numbered chips. Long lists collapse to `pageSize` rows (~15) with a "Show
 * more" expander — purely client-side, the caller already holds the full
 * roster.
 *
 * Identity is AVATAR + NAME and nothing else. The per-platform @handle list
 * that used to sit under the name is deliberately GONE (owner: "on leaderboard
 * can you remove the visuals for the user names… I only wanted the usernames
 * removed") — a creator with seven connected accounts stacked seven @handle
 * lines in one row. `entry.accounts` is still carried by the payload and
 * rendered by nobody here.
 *
 * The ENTRIES PROP IS ALREADY SORTED — rank is positional (index + 1). The
 * unified leaderboard sorts by the active metric before passing entries; the
 * community list passes the server-ranked window payload as-is. This component
 * never re-sorts (and never mutates its inputs).
 *
 * Clickable rows are real <button>s (keyboard + AT for free) and delegate to
 * `onSelect(creatorId)` — the PRIMARY, non-destructive action, which on every
 * surface opens the creator/member DETAIL page. `onViewAs` adds the SECONDARY
 * explicit "View as" control as a SIBLING button (never nested inside the row
 * button — that would be invalid HTML), so brand and community leaders get the
 * SAME two affordances instead of one side getting navigation and the other
 * getting impersonation. Money- and email-free by type.
 */
import { useState } from "react";
import {
  ViewAsButton,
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
  /** PRIMARY row click — the creator/member detail page on every surface. */
  onSelect?: (creatorId: string) => void;
  /**
   * SECONDARY per-row "View as" action (read-only impersonation). Optional and
   * backwards-compatible: surfaces that don't pass it render exactly the rows
   * they always did. Both leader dashboards DO pass it — the affordance is not
   * side-specific.
   */
  onViewAs?: (creatorId: string) => void;
  /** Collapse depth for long lists. Defaults to {@link RANKED_ROWS_PAGE_SIZE}. */
  pageSize?: number;
}

const MEDALS = ["gold", "silver", "bronze"] as const;

/** NUL is not a legal character in a creatorId, so it's a safe join separator
 *  for deriving a stable roster identity from the ordered id sequence. */
const ROSTER_KEY_SEPARATOR = "\u0000";

/** Stable identity for "this roster, in this order" — used to tell a genuine
 *  roster change / metric re-sort (ids or their order differ) apart from a
 *  refetch that merely hands back a NEW array with the SAME creators in the
 *  SAME order. */
function rosterKeyOf(entries: ReadonlyArray<CreatorLeaderboardEntry>): string {
  return entries.map((entry) => entry.creatorId).join(ROSTER_KEY_SEPARATOR);
}

/** Rank chips — gold #1 keeps the deliberate "top" accent; #2/#3 (and the rest)
 *  are neutralized to the themed surface chip (off-palette silver/bronze tints
 *  dropped per the single blue + semantic identity). */
function rankBadgeClass(rank: number): string {
  if (rank === 1) return "border-amber-400 bg-amber-400 text-white";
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

      {/* Identity: the NAME only. No @handle list — the owner asked for the
          username lines to go; `entry.accounts` stays on the payload here,
          unrendered. */}
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-semibold text-themed">
          {entry.name ?? "Unknown Creator"}
        </span>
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
  onViewAs,
  pageSize = RANKED_ROWS_PAGE_SIZE,
}: RankedCreatorRowsProps) {
  const rosterKey = rosterKeyOf(entries);
  const [visibleCount, setVisibleCount] = useState(pageSize);
  // Tracks the roster/pageSize this component last reset FOR — compared
  // against the current render below ("Adjusting state when a prop changes",
  // per React's own docs on storing info from previous renders). Seeding it
  // with the CURRENT values means the very first render never counts as "a
  // change" — no reset fires on mount, so there is no extra render pass for
  // callers to race against.
  const [lastReset, setLastReset] = useState({ rosterKey, pageSize });

  // Reset the collapse depth when the roster ACTUALLY changes (different
  // creator ids, or the same ids in a different order — e.g. a metric
  // re-sort) or when `pageSize` changes. A refetch that merely hands back a
  // NEW array with the SAME creators in the SAME order must NOT collapse an
  // already-expanded list — array identity alone is not roster identity.
  //
  // This runs synchronously during render (not a useEffect): calling setState
  // here re-renders immediately, before commit, so there is no async gap in
  // which a user interaction (e.g. clicking "Show more") can land between
  // "roster changed" and "collapse depth reset" and get silently clobbered.
  if (lastReset.rosterKey !== rosterKey || lastReset.pageSize !== pageSize) {
    setLastReset({ rosterKey, pageSize });
    setVisibleCount(pageSize);
  }

  // Defensive floor: a roster that shrinks below the current collapse depth
  // (even without a key change, e.g. pageSize shrinking past entries.length)
  // must never slice past the end or claim more "remaining" rows than exist.
  const boundedVisibleCount = Math.min(visibleCount, entries.length);
  const visible = entries.slice(0, boundedVisibleCount);
  const remaining = entries.length - visible.length;

  // `min-w-0` lets the row shrink beside the optional View-as sibling (a flex
  // item's default min-width:auto would otherwise refuse to give up space and
  // push the control off the card).
  const rowClass =
    "flex w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 transition-colors";

  return (
    <>
      <ol className="space-y-1.5">
        {visible.map((entry, i) => (
          // The row button and the "View as" button are SIBLINGS (a button
          // inside a button is invalid HTML and swallows the inner click).
          <li key={entry.creatorId} className="flex items-center gap-1">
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
            {onViewAs && (
              <ViewAsButton entry={entry} onViewAs={onViewAs} withLabel />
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
