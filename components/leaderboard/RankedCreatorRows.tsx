"use client";

/**
 * RankedCreatorRows — the ALL-CREATORS medal-badge row list shared by the
 * unified leaderboard's "All creators" view (brand + community dashboards) and
 * the windowed full list on /community/leaderboard.
 *
 * Each row: rank chip · AVATAR · name · right-aligned primary metric (per the
 * active Most Views / Most Videos sort) with the other metric quiet beneath.
 * IDENTITY IS AVATAR + NAME, NOTHING ELSE (owner, 2026-08: the profile picture
 * stays, "I only wanted the usernames removed") — the per-platform @handle
 * list that used to sit under the name is gone, because a creator with seven
 * connected accounts stacked seven @handle lines per row. `entry.accounts` is
 * carried by the payload and rendered by nobody here; `entry.image` IS
 * rendered, through the shared `components/ui/Avatar` plate. Rank #1 carries
 * the gold "top" chip; #2/#3 (and the rest) are neutral numbered chips. Long
 * lists collapse to `pageSize` rows (~15) with a "Show more" expander — purely
 * client-side, the caller already holds the full roster.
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
import { Avatar } from "@/components/ui/Avatar";
import {
  RankBadge,
  ViewAsButton,
  fmtCompact,
  fmtMoney,
  type CreatorLeaderboardEntry,
  type LeaderboardMetric,
} from "./shared";
import { UserAvatar } from "@/components/ui/UserAvatar";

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
  /**
   * The VIEWER's own creatorId, when the viewer is themselves on this board.
   * Their row gets the selection treatment plus a "You" tag — the same
   * affordance the brand-campaign creator board gives ("the viewer's own row
   * highlighted").
   *
   * Optional and additive: the LEADER dashboards never pass it (a brand or
   * community leader is not a creator on their own leaderboard), so they render
   * exactly the rows they always did. It exists because the creator-facing
   * community leaderboard IS a board the viewer appears on.
   */
  viewerCreatorId?: string;
}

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

/** One ranked row's body (chip · avatar · name · metrics). */
function RowBody({
  entry,
  rank,
  metric,
  isViewer = false,
}: {
  entry: CreatorLeaderboardEntry;
  rank: number;
  metric: LeaderboardMetric;
  /** Renders the "You" tag beside the name. Only ever true on a board the
   *  viewer is themselves a competitor on (the creator-facing ones). */
  isViewer?: boolean;
}) {
  return (
    <>
      {/* Rank chip — the SHARED marker (components/leaderboard/shared.tsx), the
          very same component the creator-facing member view renders, so the
          two sides cannot drift apart again. */}
      <RankBadge rank={rank} />

      {/* Avatar — image, or an initial fallback. */}
      <UserAvatar
        image={entry.image}
        name={entry.name}
        alt={entry.name ?? "Creator"}
        className="h-8 w-8 shrink-0 rounded-full"
      />

      {/* Identity: the name, and — when the viewer is on this board — the
          "You" tag. Tag variant: 1px current-colour border, 2px radius,
          transparent fill; never a filled pill (visual spec § Status). */}
      <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <span className="block truncate text-sm font-semibold text-themed">
          {entry.name ?? "Unknown Creator"}
        </span>
        {isViewer && (
          <span
            data-testid="lb-you-tag"
            className="shrink-0 rounded-sm border border-current px-1.5 py-px font-mono text-micro uppercase text-[var(--link)]"
          >
            You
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
          <span className="mt-0.5 block text-[11px] font-semibold tabular-nums text-[var(--color-success)]">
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
  viewerCreatorId,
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

  // THE CARD IS THE <li>, not the row button. The owner reported the "View as"
  // control "after the row finishes and added to the end" — it was a sibling of
  // the row button and therefore OUTSIDE the card's padding and tint, floating
  // in the page gutter, which read as page furniture rather than as part of the
  // row it acts on. Most visible on the viewer's own tinted row, where the
  // control sat plainly outside the wash.
  //
  // It stays a SIBLING of the row button (a button inside a button is invalid
  // HTML and browsers reparent it), and the metrics stay INSIDE the row button
  // (CreatorLeaderboard.test.tsx asserts `$100 earned` is within `lb-row`), so
  // the card chrome — radius, padding, tint, hover — moves up to the <li> and
  // now encloses both. The control lands in a predictable column at the card's
  // inner right edge instead of past its edge.
  const cardClass =
    "flex items-center gap-2 rounded-xl px-2 py-2 transition-colors";
  // `min-w-0` + `flex-1` let the row give up space to the View-as sibling; a
  // flex item's default min-width:auto would refuse to shrink and push the
  // control back out of the card. A long creator name truncates instead.
  const rowClass = "flex min-w-0 flex-1 items-center gap-3 text-left";

  return (
    <>
      <ol className="space-y-1.5">
        {visible.map((entry, i) => {
          const isViewer =
            viewerCreatorId != null && entry.creatorId === viewerCreatorId;
          // The viewer's own row is TINTED, not outlined — the "this row is
          // you" wash the creator-facing member list already used, kept so the
          // affordance reads the same after the two surfaces merged here.
          //
          // Spelled as an explicit `color-mix`, NOT `bg-[var(--primary)]/5`.
          // Tailwind will not apply an opacity modifier to an arbitrary
          // `var()` — it cannot know the value is a colour — so that class
          // NAME appeared on the element while NO RULE was ever generated for
          // it, and the tint had been silently transparent. Verified in the
          // browser: `getComputedStyle(li).backgroundColor` was
          // `rgba(0, 0, 0, 0)` on the viewer's own row, and no matching rule
          // existed in any stylesheet. The color-mix form is what the rest of
          // the codebase already emits and it resolves.
          const selClass = isViewer
            ? " bg-[color-mix(in_srgb,var(--primary)_5%,transparent)]"
            : "";
          return (
            // The row button and the "View as" button are SIBLINGS (a button
            // inside a button is invalid HTML and swallows the inner click).
            <li
              key={entry.creatorId}
              className={`${cardClass}${selClass}${
                onSelect ? " hover:bg-[var(--surface-hover)]" : ""
              }`}
            >
              {onSelect ? (
                <button
                  type="button"
                  data-testid="lb-row"
                  data-rank={i + 1}
                  data-viewer={isViewer ? "true" : undefined}
                  onClick={() => onSelect(entry.creatorId)}
                  className={`${rowClass} cursor-pointer`}
                >
                  <RowBody
                    entry={entry}
                    rank={i + 1}
                    metric={metric}
                    isViewer={isViewer}
                  />
                </button>
              ) : (
                <div
                  data-testid="lb-row"
                  data-rank={i + 1}
                  data-viewer={isViewer ? "true" : undefined}
                  className={rowClass}
                >
                  <RowBody
                    entry={entry}
                    rank={i + 1}
                    metric={metric}
                    isViewer={isViewer}
                  />
                </div>
              )}
              {onViewAs && (
                <ViewAsButton entry={entry} onViewAs={onViewAs} withLabel />
              )}
            </li>
          );
        })}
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
