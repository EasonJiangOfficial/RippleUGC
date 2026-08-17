"use client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,

  RefreshCw,
  Search,
  Star,
  Trash2,
  Users,
} from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import { AffiliationTag } from "@/components/ui/AffiliationTag";
import { platformShortLabel } from "@/lib/platform-display";
import { timeAgo } from "@/lib/relative-time";
import {
  CREATOR_GROUP_DESCRIPTION,
  CREATOR_GROUP_LABEL,
  CREATOR_SORTS,
  DEFAULT_CREATOR_SORT,
  type CreatorHubGroup,
  type CreatorHubRow,
  type CreatorSortKey,
  canPromoteCreator,
  canRefreshCreator,
  creatorGroup,
  creatorTags,
  promotionEmptyCardWarning,
  refreshableIds,
  sortCreators,
} from "@/lib/inspiration/creator-hub";

/** Rows per group before paging kicks in. */
const PAGE_SIZE = 25;

/** How many creators the "Refresh top N" button targets. */
const BATCH_SIZE = 20;

/**
 * "All creators" — the consolidated creators hub.
 *
 * Owner ask (2026-07-24): the admin Public Creators list and the Inspiration
 * page's creator sections "are basically the same … it should not be on two
 * separate pages." That consolidation first landed on /inspiration — but the
 * owner then flagged (2026-07-25, screenshot of this exact panel) that
 * putting an admin management tool on a page Pro *users* visit was itself the
 * bug ("this should be on admin side not the actual inspo library for
 * users"). So the hub moved again, this time to the admin page's Inspiration
 * tab (`AdminInspirationTab`, "All Creators" sub-view) — its final home next
 * to the other creator-corpus tools (Niches, Popular Creators, Trending
 * Formats). It still carries the same refresh/delete tools plus what neither
 * predecessor had: every creator (not the 50 most recently scraped), the
 * connected-vs-external split, derived tags, and sort options that drive the
 * refresh order.
 *
 * ── Who sees this ──
 * This renders on /admin, which is already gated end-to-end (see
 * app/admin/page.tsx's password-gated `authenticated` state, backed by every
 * /api/admin/* route's `requireAdmin()`). The section ALSO probes
 * GET /api/admin/creators itself and renders NOTHING — no header, no
 * skeleton — for anyone the server doesn't accept. That client-side probe is
 * redundant with the page-level gate today, but it is real defense in depth
 * (a future admin-page layout regression, an iframe embed, whatever) and
 * costs nothing, so it stays.
 */
export function AllCreatorsSection() {
  // "probing" until the admin check resolves, so a non-admin never sees a
  // flash of section chrome that then disappears.
  const [phase, setPhase] = useState<"probing" | "denied" | "ready">("probing");
  const [rows, setRows] = useState<CreatorHubRow[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sort, setSort] = useState<CreatorSortKey>(DEFAULT_CREATOR_SORT);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/creators");
      if (res.status === 401 || res.status === 403) {
        setPhase("denied");
        return;
      }
      if (!res.ok) throw new Error("Failed to load creators");
      const data = await res.json();
      setRows(data.creators ?? []);
      setTotal(data.total ?? 0);
      setTruncated(Boolean(data.truncated));
      setPhase("ready");
    } catch (err) {
      // A network error is NOT a permission answer — show the retry rather
      // than silently hiding the section from a real admin.
      setPhase("ready");
      setError(err instanceof Error ? err.message : "Failed to load creators");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Search first, then sort: the sort defines the refresh queue, so it has to
  // be applied to exactly the rows on screen.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.username.toLowerCase().includes(q) ||
        (r.displayName ?? "").toLowerCase().includes(q),
    );
  }, [rows, query]);

  const sorted = useMemo(() => sortCreators(filtered, sort), [filtered, sort]);

  const groups = useMemo(() => {
    const connected: CreatorHubRow[] = [];
    const external: CreatorHubRow[] = [];
    for (const row of sorted) {
      (creatorGroup(row) === "connected" ? connected : external).push(row);
    }
    return { connected, external };
  }, [sorted]);

  const refreshCreators = useCallback(
    async (creatorIds: string[], label: string) => {
      if (creatorIds.length === 0) {
        setNotice("Nothing to refresh — no creator here has a scraper.");
        return;
      }
      setNotice(null);
      try {
        const res = await fetch("/api/admin/creators", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creatorIds }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "Refresh failed");
        const skipped = (data.skipped ?? []).length;
        setNotice(
          `Queued ${data.queued} ${label}${skipped > 0 ? ` (${skipped} skipped)` : ""}. The worker picks them up in the background.`,
        );
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Refresh failed");
      }
    },
    [],
  );

  const handleRefreshOne = useCallback(
    async (creatorId: string) => {
      setBusyId(creatorId);
      await refreshCreators([creatorId], "creator");
      setBusyId(null);
    },
    [refreshCreators],
  );

  // Takes the first N REFRESHABLE rows in the current order — that is the
  // whole point of the sort control.
  const handleRefreshBatch = useCallback(async () => {
    setBatchBusy(true);
    await refreshCreators(refreshableIds(sorted, BATCH_SIZE), "creators");
    setBatchBusy(false);
  }, [refreshCreators, sorted]);

  /**
   * Promote one creator to Popular, straight from this list.
   *
   * Owner ask 2026-07-26: "for all creators section in admin add but in the
   * row of each creator to promote them to popular creator manually if I
   * want". Routes to the SAME override endpoint the Popular Creators tab and
   * the review queue use, so the promotion writes the durable
   * `promotedByAdmin` column and survives the daily reconcile — a promotion
   * that only flipped `isPopular` would be undone within 24 hours.
   *
   * Guarded against dead cards: a creator on a platform with no scraper AND
   * zero videos can never fill a Creator Card, so the click is confirmed with
   * the specific reason rather than silently accepted.
   */
  const handlePromote = useCallback(async (creator: CreatorHubRow) => {
    const warning = promotionEmptyCardWarning(creator);
    if (
      warning &&
      !confirm(
        `Promote @${creator.username} anyway?\n\n${warning}\n\nYou can demote them again at any time from Popular Creators.`,
      )
    ) {
      return;
    }
    setBusyId(creator.id);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/inspiration/popular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId: creator.id, override: "PROMOTE" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Promote failed");
      // Mirror the SERVER's answer: promoting a disconnected connected-account
      // row keeps the stamp but does not put it on the page, and only the
      // server knows that.
      const promoted = Boolean(data?.creator?.isPopular);
      setRows((prev) =>
        prev.map((r) =>
          r.id === creator.id
            ? {
                ...r,
                isPopular: promoted,
                promotedByAdmin: true,
                excludedByAdmin: false,
              }
            : r,
        ),
      );
      setNotice(
        promoted
          ? `@${creator.username} is now a Popular Creator.`
          : `@${creator.username} is marked popular, but its connected account is disconnected, so it stays off the page until it reconnects.`,
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Promote failed");
    } finally {
      setBusyId(null);
    }
  }, []);

  const handleDelete = useCallback(
    async (creator: CreatorHubRow) => {
      if (
        !confirm(
          `Delete @${creator.username} (${creator.platform})? This will remove all their videos and inspiration links.`,
        )
      ) {
        return;
      }
      setBusyId(creator.id);
      try {
        const res = await fetch("/api/admin/inspiration", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creatorId: creator.id }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "Delete failed");
        setRows((prev) => prev.filter((r) => r.id !== creator.id));
        setTotal((t) => Math.max(0, t - 1));
        setNotice(data.message ?? "Creator deleted");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Delete failed");
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  // Not an admin — the section does not exist for this user.
  if (phase === "probing" || phase === "denied") return null;

  return (
    // `id` is a stable hook for this section (tests, a future in-app deep
    // link) — nothing links to it today; the old admin→inspiration pointer
    // that used to target it (`AllCreatorsAdminPointer`) was removed when the
    // section moved here. `aria-label` rather than `aria-labelledby` because
    // SectionHeader renders no id.
    <section
      id="all-creators"
      aria-label="All creators"
      className="scroll-mt-24 space-y-5"
    >
      <SectionHeader
        eyebrow="Admin tools"
        icon={Users}
        accent="blue"
        title={
          <>
            All <em>creators</em>
          </>
        }
        description="Every account in the inspiration corpus, split by how it got here. Sort to set the refresh order, then refresh any of them."
        meta={
          !loading && !error ? (
            <span className="hidden rounded-full surface-secondary px-3 py-1 text-xs font-medium text-themed-muted sm:inline">
              {total} creators
            </span>
          ) : undefined
        }
      />

      {loading ? (
        <SkeletonGrid
          count={3}
          shape="card"
          gridClassName="grid grid-cols-1 gap-4"
        />
      ) : error ? (
        <ErrorRetry message={error} onRetry={load} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No creators in the corpus yet"
          description="Connected accounts are added automatically, and admins can curate external handles from the admin panel."
        />
      ) : (
        <>
          {/* Toolbar — search, sort, batch refresh. */}
          <div className="flex flex-col gap-3 rounded-[14px] border border-themed surface-card p-3 sm:flex-row sm:items-center">
            <label className="relative flex-1">
              <span className="sr-only">Search creators</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by handle or name…"
                className="w-full rounded-xl border border-themed surface-secondary py-2 pl-9 pr-3 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--link)]/50 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-2 text-xs text-themed-muted">
              <span className="shrink-0">Sort</span>
              <Select value={sort || "__empty__"} onValueChange={(v) => setSort(v as CreatorSortKey)}>
                <SelectTrigger className="rounded-xl border border-themed surface-secondary px-2.5 py-2 text-sm text-themed focus:border-[var(--link)]/50 focus:outline-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                {CREATOR_SORTS.map((option) => (
                  <SelectItem key={option.key} value={option.key}>
                    {option.label}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </label>

            <button
              type="button"
              onClick={handleRefreshBatch}
              disabled={batchBusy}
              title={`Enqueue a rescrape for the first ${BATCH_SIZE} refreshable creators in the current order.`}
              className="flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-themed surface-secondary px-3 py-2 text-xs font-medium text-themed transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:opacity-50 dark:hover:bg-white/[0.06]"
            >
              {batchBusy ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Refresh top {BATCH_SIZE}
            </button>
          </div>

          {notice && (
            <p className="rounded-[14px] border border-themed surface-secondary px-3 py-2 text-xs text-themed-muted">
              {notice}
            </p>
          )}

          {truncated && (
            <p className="text-xs text-themed-dim">
              Showing the {rows.length} stalest of {total} creators.
            </p>
          )}

          <div className="space-y-8">
            <CreatorGroup
              group="connected"
              rows={groups.connected}
              busyId={busyId}
              onRefresh={handleRefreshOne}
              onPromote={handlePromote}
              onDelete={handleDelete}
            />
            <CreatorGroup
              group="external"
              rows={groups.external}
              busyId={busyId}
              onRefresh={handleRefreshOne}
              onPromote={handlePromote}
              onDelete={handleDelete}
            />
          </div>
        </>
      )}
    </section>
  );
}

interface CreatorGroupProps {
  group: CreatorHubGroup;
  rows: CreatorHubRow[];
  busyId: string | null;
  onRefresh: (creatorId: string) => void;
  onPromote: (creator: CreatorHubRow) => void;
  onDelete: (creator: CreatorHubRow) => void;
}

/** One labelled group with its own client-side paging. */
function CreatorGroup({
  group,
  rows,
  busyId,
  onRefresh,
  onPromote,
  onDelete,
}: CreatorGroupProps) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));

  // The list re-sorts and re-filters under this component; a page number that
  // no longer exists would render an empty group.
  useEffect(() => {
    setPage((p) => Math.min(p, pageCount));
  }, [pageCount]);

  const visible = useMemo(
    () => rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [rows, page],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-baseline gap-2.5">
        <h3 className="text-sm font-semibold text-themed">
          {CREATOR_GROUP_LABEL[group]}
        </h3>
        <span className="rounded-full surface-secondary px-2 py-0.5 text-[11px] font-medium tabular-nums text-themed-muted">
          {rows.length}
        </span>
      </div>
      <p className="max-w-2xl text-xs leading-relaxed text-themed-dim">
        {CREATOR_GROUP_DESCRIPTION[group]}
      </p>

      {rows.length === 0 ? (
        <p className="rounded-[14px] border border-dashed border-themed surface-secondary px-4 py-6 text-center text-xs text-themed-dim">
          No creators in this group.
        </p>
      ) : (
        <>
          <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[14px] border border-themed surface-card">
            {visible.map((creator) => (
              <CreatorRow
                key={creator.id}
                creator={creator}
                busy={busyId === creator.id}
                onRefresh={onRefresh}
                onPromote={onPromote}
                onDelete={onDelete}
              />
            ))}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                aria-label={`Previous page of ${CREATOR_GROUP_LABEL[group]}`}
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-medium tabular-nums text-themed-muted">
                Page {page} of {pageCount}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                disabled={page === pageCount}
                aria-label={`Next page of ${CREATOR_GROUP_LABEL[group]}`}
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface CreatorRowProps {
  creator: CreatorHubRow;
  busy: boolean;
  onRefresh: (creatorId: string) => void;
  onPromote: (creator: CreatorHubRow) => void;
  onDelete: (creator: CreatorHubRow) => void;
}

function CreatorRow({
  creator,
  busy,
  onRefresh,
  onPromote,
  onDelete,
}: CreatorRowProps) {
  const tags = creatorTags(creator);
  const refreshable = canRefreshCreator(creator);
  const promotable = canPromoteCreator(creator);
  // Non-null only when promoting this creator would create a permanently
  // empty Creator Card — surfaced on the button itself (amber) as well as in
  // the confirm, so the owner sees the risk BEFORE clicking, not after.
  const emptyCardWarning = promotionEmptyCardWarning(creator);

  return (
    <div className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-[var(--loud)]/[0.02]">
      <span className="shrink-0 rounded border border-themed bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[10px] font-bold uppercase text-themed-muted">
        {platformShortLabel(creator.platform)}
      </span>

      {/* Handle + tags share the flexible column so the metrics on the right
          stay in their own fixed lanes — a variable number of tags must not
          shove the numbers to a different x on every row. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="truncate text-sm text-themed">@{creator.username}</span>
        {/* Derived tags — same chip as the Manage tab's affiliation pills. */}
        {tags.map((tag) => (
          <AffiliationTag key={tag.key} tone={tag.tone} title={tag.title}>
            {tag.label}
          </AffiliationTag>
        ))}
      </div>

      {/* Fixed-width, right-aligned lanes so the numbers line up down the
          column regardless of how many tags the handle beside them carries.
          `whitespace-nowrap` matters: a seven-figure view count wrapped onto a
          second line and made that one row taller than its neighbours. */}
      <div className="flex shrink-0 items-center gap-3 text-xs">
        <span className="w-16 whitespace-nowrap text-right text-themed-muted">
          <span className="font-mono tabular-nums">{creator.videoCount}</span>{" "}
          videos
        </span>
        <span
          className="hidden w-28 whitespace-nowrap text-right text-themed-dim sm:inline"
          title="Highest single-video view count (drives the popular-creator threshold)."
        >
          <span className="tabular-nums">
            {creator.maxVideoViews.toLocaleString()}
          </span>{" "}
          views
        </span>
        <span className="hidden w-24 whitespace-nowrap text-right text-themed-dim sm:inline">
          {creator.lastScrapedAt
            ? timeAgo(creator.lastScrapedAt)
            : "never scraped"}
        </span>
      </div>

      {/* Promote — the owner's per-row control. A LABELLED button, not another
          bare icon: the two icon buttons beside it are destructive-adjacent
          (refresh, delete) and a third silhouette would be unreadable. Hidden
          entirely once the creator is popular (see canPromoteCreator) so the
          list doesn't fill with inert controls. */}
      {promotable && (
        <button
          type="button"
          onClick={() => onPromote(creator)}
          disabled={busy}
          className={`shrink-0 flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
            emptyCardWarning
              ? "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)] hover:bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)]"
              : "border-[var(--color-success)]/40 bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)]"
          }`}
          title={
            emptyCardWarning
              ? `${emptyCardWarning} You'll be asked to confirm.`
              : `Show @${creator.username} on the Inspiration page's Popular Creators section.`
          }
        >
          {busy ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
          ) : (
            <Star className="h-3 w-3" />
          )}
          Promote
        </button>
      )}

      <button
        type="button"
        onClick={() => onRefresh(creator.id)}
        disabled={busy || !refreshable}
        className="shrink-0 rounded p-1 text-themed-muted transition-colors hover:bg-[var(--surface-secondary)] hover:text-[var(--link)] disabled:opacity-50"
        title={
          refreshable
            ? `Refresh @${creator.username}`
            : `No ${platformShortLabel(creator.platform)} scraper yet — this creator can't be refreshed`
        }
        aria-label={`Refresh @${creator.username}`}
      >
        {busy ? (
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
        ) : (
          <RefreshCw className="h-3.5 w-3.5" />
        )}
      </button>

      <button
        type="button"
        onClick={() => onDelete(creator)}
        disabled={busy}
        className="shrink-0 rounded p-1 text-themed-muted transition-colors hover:bg-[var(--surface-secondary)] hover:text-[var(--color-danger)] disabled:opacity-50"
        title={`Delete @${creator.username}`}
        aria-label={`Delete @${creator.username}`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
