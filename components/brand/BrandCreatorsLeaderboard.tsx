"use client";

/**
 * BrandCreatorsLeaderboard — the single combined creators table on
 * /brand/creators. It merges what used to be TWO separate cards:
 *
 *   1. "Program performance" / Leaderboard — creators ranked by total views.
 *   2. "View as a creator" — the per-creator read-only impersonation action.
 *
 * into ONE leaderboard-style table where each row is a creator showing their
 * rank + full per-creator metric COLUMNS (accounts, videos, views, avg
 * views/video, total paid) AND a "View as" action button.
 *
 * Client-safe: imports only React / lucide / framer-motion + the client-safe
 * chart-kit formatters (which themselves import ONLY client-safe types, never
 * the `@/lib/community` server barrel). The impersonation start stays in the
 * page (`onViewAs`) so the security/endpoint is untouched — this component only
 * renders the button and delegates the click.
 *
 * Ranking: by total views (desc); ties broken by videoCount then earlier
 * join-date — identical ordering to the old program-leaderboard. The rank
 * badge always reflects that canonical views ranking. The column headers are
 * additionally sortable (the old leaderboard offered a re-sortable view); the
 * "Rank" column resets to the canonical views ranking.
 */
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Eye,
  Video,
  Users,
  DollarSign,
  TrendingUp,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import { fmtCompact, fmtCurrency } from "@/app/community/dashboard/charts/chart-kit";
import { cpm as computeCpm, fmtCpm } from "@/lib/brand/cpm";
import {
  avgViewsPerVideo,
  CREATOR_SORT_COLUMN_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  type CreatorSortKey,
} from "@/lib/org/creator-sort";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { ProgressLogFreshnessChip } from "@/components/org/ProgressLogFreshnessChip";
import type { LatestProgressLogEntryPayload } from "@/lib/org/progress-log";
import { PlatformGlyph } from "@/components/marketplace/PlatformGlyph";
import type { MarketplacePlatform } from "@/lib/marketplace/types";

/**
 * Minimal per-creator shape this table renders. Mirrors the `CreatorSummary`
 * returned by GET /api/brand/creators (kept structurally compatible so the page
 * can pass its `creators` straight through).
 */
export interface BrandLeaderboardCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  totalViews: number;
  videoCount: number;
  connectedAccountCount: number;
  platforms: string[];
  totalPaid: number;
  joinedAt: string;
  /** Public marketplace profile link, or null/absent when the creator isn't listed. */
  publicProfileUrl?: string | null;
  /** Org-assigned member status, or null/absent when none is set. */
  status?: MemberStatusOption | null;
  /** Most recent progress-log entry, or null/absent when never posted.
   *  Powers the roster freshness chip. */
  latestEntry?: LatestProgressLogEntryPayload | null;
}

/**
 * Every sortable dimension on this table: the SHARED set both rosters must
 * offer ({@link CreatorSortKey} — views/videos/avgViews/accounts/name), plus
 * this surface's own "rank" (the canonical views ranking behind the rank
 * badges) and the two money columns that live behind `showEarnings`.
 */
type SortKey = CreatorSortKey | "rank" | "paid" | "cpm";

interface Props {
  creators: BrandLeaderboardCreator[];
  /** Whether the brand-side earnings column should be shown. Brand-facing
   *  page already surfaced Total Paid on the leaderboard, so default true. */
  showEarnings?: boolean;
  /** Creator currently mid-impersonation (button shows a spinner). */
  viewingAs: string | null;
  /** Delegate the actual impersonation start to the page (keeps the
   *  POST /api/brand/impersonate/[creatorId] flow + security untouched). */
  onViewAs: (creatorId: string) => void;
  /** Whether the per-row "Remove" action is shown. Pass false while
   *  impersonating / read-only so the destructive action is hidden, not just
   *  disabled. Defaults to false so a caller must opt in. */
  canRemove?: boolean;
  /** Open the remove-confirm dialog for a creator (the page owns the dialog +
   *  DELETE /api/.../creators/[creatorId] + optimistic update). No-op when
   *  `canRemove` is false. */
  onRemove?: (creatorId: string) => void;
  /** Creator whose removal is in flight (its Remove button shows a spinner). */
  removingId?: string | null;
  /** Org-defined member statuses for the per-row Status dropdown. */
  statusOptions?: MemberStatusOption[];
  /** Assign/clear a creator's status (the page owns the PATCH + optimistic
   *  update). Omit (e.g. while impersonating / read-only) to render the
   *  current status pill without a dropdown. */
  onStatusChange?: (creatorId: string, statusId: string | null) => void;
}

/**
 * Per-creator CPM = totalPaid ÷ totalViews × 1000 (this creator's cost per 1,000
 * views). `null` when the creator has no views (rendered "—"); a $0-paid creator
 * with views is a real $0.00. Delegates to the shared {@link computeCpm} so the
 * column reconciles with the hero CPM tile.
 */
function creatorCpm(c: BrandLeaderboardCreator): number | null {
  return computeCpm(c.totalPaid, c.totalViews);
}

/**
 * Canonical program ranking — by total views desc, ties broken by videoCount
 * then earlier join-date. Matches the old program-leaderboard ordering so the
 * rank badge a creator sees is stable regardless of column sort.
 */
function rankCreators(
  creators: BrandLeaderboardCreator[],
): Array<BrandLeaderboardCreator & { rank: number }> {
  return [...creators]
    .sort((a, b) => {
      if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
      if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
      const aJoin = new Date(a.joinedAt).getTime();
      const bJoin = new Date(b.joinedAt).getTime();
      return aJoin - bJoin;
    })
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

/** Full platform name for the expanded Accounts summary (e.g. "Instagram"). */
function platformLabel(platform: string): string {
  switch (platform) {
    case "INSTAGRAM":
      return "Instagram";
    case "TIKTOK":
      return "TikTok";
    case "YOUTUBE":
      return "YouTube";
    case "FACEBOOK":
      return "Facebook";
    default:
      return platform;
  }
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1)
    return (
      <span className="text-lg" title="1st" role="img" aria-label="rank 1">
        🥇
      </span>
    );
  if (rank === 2)
    return (
      <span className="text-lg" title="2nd" role="img" aria-label="rank 2">
        🥈
      </span>
    );
  if (rank === 3)
    return (
      <span className="text-lg" title="3rd" role="img" aria-label="rank 3">
        🥉
      </span>
    );
  return (
    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}

/** The direction a column applies the first time it is selected. */
function initialDirection(key: SortKey): "asc" | "desc" {
  // Rank is a position (1 = best), so ascending reads best-first; Total Paid
  // and CPM are brand-only money columns that read highest-first.
  if (key === "rank") return "asc";
  if (key === "paid" || key === "cpm") return "desc";
  return CREATOR_SORT_PRIMARY_DIR[key];
}

function SortHeader({
  label,
  sortKey,
  active,
  direction,
  align = "left",
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  active: boolean;
  direction: "asc" | "desc";
  align?: "left" | "right";
  onSort: (k: SortKey) => void;
}) {
  const Icon = !active ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      className={`px-4 py-3 text-xs font-medium uppercase tracking-wide text-themed-dim ${
        align === "right" ? "text-right" : "text-left"
      }`}
      aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`group inline-flex items-center gap-1 transition-colors hover:text-themed ${
          align === "right" ? "flex-row-reverse" : ""
        } ${active ? "text-themed" : ""}`}
      >
        {label}
        <Icon
          className={`h-3 w-3 ${
            active ? "text-themed-muted" : "text-themed-dim opacity-0 group-hover:opacity-100"
          }`}
        />
      </button>
    </th>
  );
}

export function BrandCreatorsLeaderboard({
  creators,
  showEarnings = true,
  viewingAs,
  onViewAs,
  canRemove = false,
  onRemove,
  removingId = null,
  statusOptions = [],
  onStatusChange,
}: Props) {
  // Default sort = canonical rank (views ranking, ascending rank = best first).
  // Both fields live in ONE state object so a single atomic updater can derive
  // the next direction from the current sort — robust to React's batching and
  // StrictMode double-invocation of updater functions.
  const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" }>(
    { key: "rank", direction: "asc" },
  );
  const sortKey = sort.key;
  const direction = sort.direction;
  const router = useRouter();
  // Where the latest mousedown landed — lets the row-click handler tell a
  // plain click from the click that ENDS a text-selection drag. (Checking
  // document.getSelection() in onClick alone is not enough: the browser
  // clears the previous selection on mousedown, so it reads empty — Bugbot.)
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  // Accounts column — which rows currently show the expanded platform
  // breakdown (multiple rows can be open independently, unlike the
  // single-open campaign leaderboard pattern this borrows its chevron from).
  const [expandedAccounts, setExpandedAccounts] = useState<Set<string>>(
    new Set(),
  );

  const ranked = useMemo(() => rankCreators(creators), [creators]);

  const sorted = useMemo(() => {
    const rows = [...ranked];
    const dir = direction === "asc" ? 1 : -1;
    // CPM is null when a creator has no views. Such rows carry no comparable
    // cost, so they ALWAYS sink to the bottom regardless of sort direction
    // (rather than masquerading as a $0 or +Infinity cost). Handled before the
    // numeric compare below.
    const cpmValue = (
      c: BrandLeaderboardCreator & { rank: number },
    ): number | null => creatorCpm(c);
    const value = (
      c: BrandLeaderboardCreator & { rank: number },
    ): number => {
      switch (sortKey) {
        case "rank":
          return c.rank;
        case "accounts":
          return c.connectedAccountCount;
        case "videos":
          return c.videoCount;
        case "views":
          return c.totalViews;
        case "avgViews":
          return avgViewsPerVideo(c);
        case "paid":
          return c.totalPaid;
        case "name":
          // Unreachable for the numeric math (handled by the name branch in
          // the comparator), but keep the switch exhaustive.
          return c.rank;
        case "cpm":
          // Unreachable for the sort math (handled by the null-aware branch),
          // but keep the switch exhaustive — null coalesces to 0 here.
          return creatorCpm(c) ?? 0;
        default:
          return c.rank;
      }
    };
    rows.sort((a, b) => {
      if (sortKey === "name") {
        // Identity, not a metric: locale compare on the display name, with an
        // unnamed creator falling back to their email (what the cell shows).
        const an = a.name ?? a.email ?? "";
        const bn = b.name ?? b.email ?? "";
        const diff = an.localeCompare(bn);
        if (diff !== 0) return diff * dir;
        return a.rank - b.rank;
      }
      if (sortKey === "cpm") {
        const av = cpmValue(a);
        const bv = cpmValue(b);
        // No-views rows (null CPM) always last, both directions.
        if (av === null && bv === null) return a.rank - b.rank;
        if (av === null) return 1;
        if (bv === null) return -1;
        const diff = av - bv;
        if (diff !== 0) return diff * dir;
        return a.rank - b.rank;
      }
      const diff = value(a) - value(b);
      if (diff !== 0) return diff * dir;
      // Stable tie-break on canonical rank so ordering never flickers.
      return a.rank - b.rank;
    });
    return rows;
  }, [ranked, sortKey, direction]);

  const onSort = (key: SortKey) => {
    // Single atomic updater so back-to-back clicks (and React's batching) always
    // derive the next direction from the latest committed sort, never a stale
    // render closure.
    setSort((prev) => {
      if (prev.key === key) {
        return { key, direction: prev.direction === "asc" ? "desc" : "asc" };
      }
      // New column: rank reads best-first ascending, the money columns read
      // highest-first, and every SHARED dimension takes its direction from the
      // shared contract (so "Creator" reads A–Z here exactly as the community
      // grid's "Name (A–Z)" does).
      return { key, direction: initialDirection(key) };
    });
  };

  // Column count drives the min-width so the table scrolls horizontally on
  // small screens rather than crushing the metric columns.
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      className="surface-card relative p-6"
    >
      <p className="mb-4 text-sm text-themed-muted">
        Every creator in your program, ranked by total views. Open a member&apos;s
        dashboard in a read-only session with{" "}
        <span className="font-medium text-themed">View as</span>. You can browse
        but not change anything; exit anytime from the banner.
      </p>
      <div className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[1080px]">
          <thead>
            <tr className="border-b border-themed">
              <SortHeader
                label="Rank"
                sortKey="rank"
                active={sortKey === "rank"}
                direction={direction}
                onSort={onSort}
              />
              {/* Identity IS a sort dimension on both rosters (the community
                  grid offers Name A–Z / Z–A) — the labels come from the shared
                  contract so the two option sets cannot drift. */}
              <SortHeader
                label={CREATOR_SORT_COLUMN_LABEL.name}
                sortKey="name"
                active={sortKey === "name"}
                direction={direction}
                onSort={onSort}
              />
              {/* Org-assigned member status (not sortable — a management
                  field, not a metric). */}
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Status
              </th>
              <SortHeader
                label={CREATOR_SORT_COLUMN_LABEL.accounts}
                sortKey="accounts"
                active={sortKey === "accounts"}
                direction={direction}
                onSort={onSort}
              />
              <SortHeader
                label={CREATOR_SORT_COLUMN_LABEL.videos}
                sortKey="videos"
                active={sortKey === "videos"}
                direction={direction}
                onSort={onSort}
              />
              <SortHeader
                label={CREATOR_SORT_COLUMN_LABEL.views}
                sortKey="views"
                active={sortKey === "views"}
                direction={direction}
                onSort={onSort}
              />
              <SortHeader
                label={CREATOR_SORT_COLUMN_LABEL.avgViews}
                sortKey="avgViews"
                active={sortKey === "avgViews"}
                direction={direction}
                onSort={onSort}
              />
              {showEarnings && (
                <SortHeader
                  label="Total Paid"
                  sortKey="paid"
                  active={sortKey === "paid"}
                  direction={direction}
                  onSort={onSort}
                />
              )}
              {showEarnings && (
                <SortHeader
                  label="CPM"
                  sortKey="cpm"
                  active={sortKey === "cpm"}
                  direction={direction}
                  onSort={onSort}
                />
              )}
              <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-themed-dim">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((c) => (
              <tr
                key={c.id}
                // Whole row is a click target → the creator's detail page (a
                // convenience for pointer users). The name stays a real <Link>
                // for keyboard nav / cmd-click new-tab, so we deliberately do
                // NOT add role/tabIndex here (a row containing buttons can't
                // validly be a link; this avoids a redundant second tab stop).
                // Interactive children (name link, action buttons)
                // stopPropagation so they keep their own behavior. Only a
                // PLAIN left-click navigates: modifier clicks carry
                // open-in-new-tab intent (use the name link for that), and a
                // press-drag-release (text selection) isn't navigation intent
                // — detected by mousedown→click travel, since the browser
                // clears the old selection on mousedown (Bugbot).
                onMouseDown={(e) => {
                  pressOrigin.current = { x: e.clientX, y: e.clientY };
                }}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  const origin = pressOrigin.current;
                  if (
                    origin &&
                    (Math.abs(e.clientX - origin.x) > 5 ||
                      Math.abs(e.clientY - origin.y) > 5)
                  ) {
                    return;
                  }
                  if (document.getSelection()?.toString()) return;
                  router.push(`/brand/creators/${c.id}`);
                }}
                className="cursor-pointer border-b border-themed transition-colors last:border-0 hover:bg-[var(--surface-hover)]"
              >
                {/* Rank */}
                <td className="px-4 py-3">
                  <RankBadge rank={c.rank} />
                </td>

                {/* Creator (avatar + name/email + platform handles) */}
                <td className="px-4 py-3 text-sm">
                  <div className="flex items-center gap-3">
                    {c.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={c.image}
                        alt={c.name ?? "Creator"}
                        className="h-8 w-8 rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-8 w-8 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
                        {(c.name ?? c.email ?? "?")[0]?.toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      {/* Blue is the app's link accent; emerald is reserved
                          for MONEY (the Total Paid cell below, the earnings
                          KPI). A creator's name is neither — it read as a
                          money affordance on hover. */}
                      <Link
                        href={`/brand/creators/${c.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="block truncate font-medium text-themed hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                      >
                        {c.name ?? "Unknown Creator"}
                      </Link>
                      <span className="block truncate text-xs text-themed-dim">
                        {c.username ? `@${c.username}` : c.email}
                      </span>
                    </div>
                  </div>
                </td>

                {/* Org-assigned status — pill + dropdown (pill-only when the
                    page passes no onStatusChange, e.g. read-only view-as).
                    Lives "outside" the row navigation like the actions cell. */}
                <td className="px-4 py-3 text-sm">
                  <div
                    className="inline-flex items-center"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <MemberStatusPicker
                      status={c.status ?? null}
                      options={statusOptions}
                      readOnly={!onStatusChange}
                      settingsHref="/settings"
                      ariaLabel={`Set status for ${c.name ?? c.email}`}
                      onChange={(statusId) => onStatusChange?.(c.id, statusId)}
                    />
                  </div>
                  {/* Progress-log freshness — sourced from the roster embed
                      (no extra fetch per row). */}
                  <div className="mt-1">
                    <ProgressLogFreshnessChip latestEntry={c.latestEntry ?? null} />
                  </div>
                </td>

                {/* Accounts — collapsed to a platform-icon + count summary;
                    click reveals each connected platform's full name. Unlike
                    the community roster cards, this leaderboard only ever
                    carries the AGGREGATE distinct-platform set (GET
                    /api/brand/creators dedupes per-platform, no per-account
                    handles) — there is no chip wall to hide here, so
                    expanding surfaces the fullest detail this data supports. */}
                <td className="px-4 py-3 text-sm text-themed-muted">
                  {c.platforms.length > 0 ? (
                    <div onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedAccounts((cur) => {
                            const next = new Set(cur);
                            if (next.has(c.id)) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          })
                        }
                        aria-expanded={expandedAccounts.has(c.id)}
                        aria-label={`${
                          expandedAccounts.has(c.id) ? "Hide" : "Show"
                        } connected platforms for ${c.name ?? c.email}`}
                        className="inline-flex items-center gap-1.5 tabular-nums transition hover:text-themed"
                      >
                        <Users className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                        {c.connectedAccountCount}
                        <span className="inline-flex items-center gap-1">
                          {c.platforms.map((p) => (
                            <PlatformGlyph
                              key={p}
                              platform={p as MarketplacePlatform}
                              className="h-3 w-3"
                            />
                          ))}
                        </span>
                        <ChevronDown
                          className={`h-3 w-3 shrink-0 transition-transform ${
                            expandedAccounts.has(c.id) ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                      {expandedAccounts.has(c.id) && (
                        <p className="mt-1 text-xs text-themed-dim">
                          {c.platforms.map(platformLabel).join(" · ")}
                        </p>
                      )}
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <Users className="h-3.5 w-3.5 text-themed-dim" />
                      {c.connectedAccountCount}
                    </span>
                  )}
                </td>

                {/* Videos */}
                <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Video className="h-3.5 w-3.5 text-themed-dim" />
                    {c.videoCount.toLocaleString()}
                  </span>
                </td>

                {/* Views */}
                <td className="px-4 py-3 text-sm font-semibold text-themed tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5 text-themed-dim" />
                    {fmtCompact(c.totalViews)}
                  </span>
                </td>

                {/* Avg views / video */}
                <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <TrendingUp className="h-3.5 w-3.5 text-themed-dim" />
                    {fmtCompact(avgViewsPerVideo(c))}
                  </span>
                </td>

                {/* Total Paid (brand-facing — earnings allowed here) */}
                {showEarnings && (
                  <td className="px-4 py-3 text-sm text-themed tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <DollarSign className="h-3.5 w-3.5 text-emerald-500" />
                      {fmtCurrency(c.totalPaid)}
                    </span>
                  </td>
                )}

                {/* CPM = paid ÷ views × 1000 (cost per 1K views). "—" when the
                    creator has no views (no reach to amortize spend over). */}
                {showEarnings && (
                  <td
                    className="px-4 py-3 text-sm text-themed-muted tabular-nums"
                    title="Cost per 1,000 views (Total Paid ÷ Views × 1000)"
                  >
                    {fmtCpm(creatorCpm(c))}
                  </td>
                )}

                {/* Actions — View-as (read-only impersonation, unchanged) plus,
                    for owners/managers when NOT impersonating, a destructive
                    Remove that opens the page's confirm dialog. */}
                <td className="whitespace-nowrap px-4 py-3 text-right">
                  {/* Actions live "outside" the row-navigation: a click here
                      must run the button, never open the detail page. */}
                  <div
                    className="inline-flex items-center justify-end gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <ViewProfileButton href={c.publicProfileUrl ?? null} />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="border border-themed"
                      isLoading={viewingAs === c.id}
                      disabled={viewingAs !== null || removingId !== null}
                      onClick={() => onViewAs(c.id)}
                    >
                      <Eye className="mr-1.5 h-3.5 w-3.5" />
                      View as
                    </Button>
                    {canRemove && onRemove && (
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={`Remove ${c.name ?? "creator"}`}
                        isLoading={removingId === c.id}
                        disabled={viewingAs !== null || removingId !== null}
                        onClick={() => onRemove(c.id)}
                      >
                        <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                        Remove
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </motion.div>
  );
}
