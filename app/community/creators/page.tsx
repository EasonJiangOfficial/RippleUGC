"use client";

/**
 * Community LEADER creator-list ROSTER — a CARD GRID (Feature 1), replacing the
 * legacy table. Each card shows the creator's identity, connected-account handle
 * chips, a single portfolio link, the creator-written About, and their
 * currently-active deal chips. Metrics-only + MONEY-FREE: no earnings anywhere.
 * The whole card navigates to the member's analytics; interactive children
 * (chips, portfolio link, footer actions) stop propagation. See
 * docs/plans/community-feature.md + tmp/community-features-plan-2026-07.md §4.1.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Users,
  Eye,
  Video,
  ArrowUpDown,
  Eye as EyeIcon,
  RefreshCw,
  Trash2,
  Link2,
  BarChart3,
  ChevronDown,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { OrgInviteCreatorsCard } from "@/components/org/OrgInviteCreatorsCard";
import { PlatformGlyph } from "@/components/marketplace/PlatformGlyph";
import type { MarketplacePlatform } from "@/lib/marketplace/types";
import { fmtCompact } from "@/components/leaderboard/format";
import {
  avgViewsPerVideo,
  rankByCanonicalOrder,
  CREATOR_SORT_OPTION_LABEL,
  CREATOR_SORT_PRIMARY_DIR,
  SHARED_CREATOR_SORT_KEYS,
  type CreatorSortKey,
} from "@/lib/org/creator-sort";
import { CreatorRankBadge } from "@/components/org/CreatorRankBadge";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { CreatorTracker } from "@/components/org/CreatorTracker";
import { CreatorsViewToggle } from "@/components/org/CreatorsViewToggle";
import type {
  TrackerFieldsPayload,
  TrackerPhasePayload,
} from "@/lib/org/tracker";
import { ProgressLogFreshnessChip } from "@/components/org/ProgressLogFreshnessChip";
import type { LatestProgressLogEntryPayload } from "@/lib/org/progress-log";

interface CreatorAccount {
  platform: string;
  username: string;
  profileUrl: string | null;
}
interface CreatorDeal {
  campaignName: string;
  brandName: string;
}
interface CreatorRow {
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  brandCount: number;
  brands: string[];
  campaigns: string[];
  campaignCount: number;
  platforms: string[];
  connectedAccountCount: number;
  about: { headline: string | null; bio: string | null };
  accounts: CreatorAccount[];
  portfolioUrl: string | null;
  deals: CreatorDeal[];
  status: MemberStatusOption | null;
  tracker: TrackerFieldsPayload;
  latestEntry: LatestProgressLogEntryPayload | null;
}

/**
 * Sort dimensions. The KEY SET is the shared one (lib/org/creator-sort.ts) —
 * the brand roster is a sortable table and this roster is a card grid with a
 * <select>, so the CONTROL differs but the OPTIONS must not (owner's parity
 * rule). This grid previously offered only name/videos/views.
 */
type SortDir = "asc" | "desc";

// Show at most this many deal chips before collapsing to "+N".
const MAX_VISIBLE_DEALS = 3;

// Short platform labels for the collapsed account summary ("IG ×5 · TT ×6").
// Canonical order too — the summary always lists platforms in this sequence
// regardless of the order accounts happen to appear in.
const PLATFORM_ABBREV: Record<string, string> = {
  INSTAGRAM: "IG",
  TIKTOK: "TT",
  YOUTUBE: "YT",
  FACEBOOK: "FB",
};
const PLATFORM_ORDER = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"];

/** Group accounts by platform (canonical order first) → [{platform, count}]. */
function summarizeAccounts(
  accounts: CreatorAccount[],
): { platform: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of accounts) {
    counts.set(a.platform, (counts.get(a.platform) ?? 0) + 1);
  }
  const ordered = [...counts.keys()].sort((a, b) => {
    const ai = PLATFORM_ORDER.indexOf(a);
    const bi = PLATFORM_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
  return ordered.map((platform) => ({ platform, count: counts.get(platform)! }));
}

export default function CommunityCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorRow[]>([]);
  const [loading, setLoading] = useState(true);
  // The roster GET failed and we have nothing to show → the Retry card. A
  // SILENT reconcile (post-removal) never sets it. Mirrors /brand/creators.
  const [loadError, setLoadError] = useState(false);
  const [sortKey, setSortKey] = useState<CreatorSortKey>("views");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  // Reported up by the invite card so the empty-roster CTA can copy the code.
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  // Remove-member flow: pending-confirmation row (or null) + the row whose
  // DELETE is in flight (drives the spinner).
  const [pendingRemove, setPendingRemove] = useState<CreatorRow | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  // Org-defined member statuses (populate every card's dropdown; [] → the
  // picker shows its "Set up statuses…" settings link).
  const [statusOptions, setStatusOptions] = useState<MemberStatusOption[]>([]);
  // Org-defined tracker phases (populate the tracker table's Phase dropdowns).
  const [phaseOptions, setPhaseOptions] = useState<TrackerPhasePayload[]>([]);
  // Roster (card grid) vs. the traffic-light progress Tracker view.
  const [view, setView] = useState<"roster" | "tracker">("roster");

  // The toast CONTEXT object changes identity every time a toast is added or
  // auto-dismissed (its value carries the toasts array), so depending on the
  // whole `toast` object from the load callback re-arms the fetch effect after
  // every error toast → an infinite "Failed to load creators" refetch/toast
  // loop. The individual methods are stable useCallbacks in ToastProvider —
  // depend on the one we need (the fix already shipped on /brand/creators).
  const { error: toastError } = toast;

  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      const silent = opts.silent === true;
      if (!silent) {
        setLoading(true);
        setLoadError(false);
      }
      try {
        const res = await fetch("/api/community/creators");
        if (!res.ok) throw new Error("load-failed");
        const data: { creators: CreatorRow[] } = await res.json();
        setCreators(data.creators);
        setLoadError(false);
      } catch {
        if (silent) {
          // SILENT reconcile (e.g. right after a successful removal): the
          // mutation already landed, so a failed refetch must not replace the
          // roster with the full-page error card — the optimistic state stays
          // and the counts catch up on a later load.
          return;
        }
        // ONE toast per attempt — retries are user-initiated via the Retry
        // button below, never an automatic loop.
        setLoadError(true);
        toastError("Failed to load creators");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [toastError],
  );

  useEffect(() => {
    load();
  }, [load]);

  // Load the org's status definitions once (secondary data — a failure just
  // leaves the empty-state settings link; no toast).
  useEffect(() => {
    let active = true;
    fetch("/api/org/member-statuses?orgKind=community")
      .then((r) => (r.ok ? r.json() : { statuses: [] }))
      .then((d: { statuses?: MemberStatusOption[] }) => {
        if (active) setStatusOptions(d.statuses ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Load the org's tracker phases once (same secondary-data pattern).
  useEffect(() => {
    let active = true;
    fetch("/api/org/tracker-phases?orgKind=community")
      .then((r) => (r.ok ? r.json() : { phases: [] }))
      .then((d: { phases?: TrackerPhasePayload[] }) => {
        if (active) setPhaseOptions(d.phases ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Assign/clear a member's status. Optimistic: swap the pill immediately,
  // PATCH, roll the roster back + toast on failure (mirrors confirmRemove).
  const setMemberStatus = useCallback(
    async (creatorId: string, statusId: string | null) => {
      const prev = creators;
      const next = statusId
        ? (statusOptions.find((o) => o.id === statusId) ?? null)
        : null;
      setCreators((cur) =>
        cur.map((c) => (c.creatorId === creatorId ? { ...c, status: next } : c)),
      );
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/status?orgKind=community`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ statusId }),
          },
        );
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not update status" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
      } catch (err: unknown) {
        setCreators(prev);
        toast.error(
          err instanceof Error ? err.message : "Could not update status",
        );
      }
    },
    [creators, statusOptions, toast],
  );

  const openAnalytics = useCallback(
    (creatorId: string) => router.push(`/community/creators/${creatorId}`),
    [router],
  );

  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/community/impersonate/${creatorId}`, {
          method: "POST",
        });
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not start view-as session" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const body: { redirect?: string } = await res.json();
        router.push(body.redirect ?? "/dashboard");
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setViewingAs(null);
      }
    },
    [router, toast],
  );

  // Confirm + execute removal of a member. Optimistically drops the row, DELETEs
  // the membership, then refetches. Rolls back the prior roster on failure.
  const confirmRemove = useCallback(async () => {
    if (!pendingRemove) return;
    if (removingId) return; // a removal is already in flight — ignore re-entry
    const member = pendingRemove;
    const prev = creators;
    setRemovingId(member.creatorId);
    setCreators((cur) => cur.filter((c) => c.creatorId !== member.creatorId));
    try {
      const res = await fetch(`/api/community/creators/${member.creatorId}`, {
        method: "DELETE",
      });
      // 404 = already removed (idempotent — duplicate/concurrent confirm). Treat
      // as success: keep the optimistic removal, never roll back. Only a real
      // error rolls back.
      if (!res.ok && res.status !== 404) {
        const body = await res
          .json()
          .catch(() => ({ error: "Could not remove member" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      toast.success(`${member.name ?? "Member"} removed from your community`);
      setPendingRemove(null);
      // Reconcile with the server SILENTLY — the removal succeeded, so a
      // failed refetch keeps the optimistic roster instead of flashing the
      // whole page back to the loader and then to the error card.
      await load({ silent: true });
    } catch (err: unknown) {
      setCreators(prev);
      toast.error(
        err instanceof Error ? err.message : "Could not remove member",
      );
    } finally {
      setRemovingId(null);
    }
  }, [pendingRemove, removingId, creators, toast, load]);

  const sorted = useMemo(() => {
    return [...creators].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = (a.name ?? "").localeCompare(b.name ?? "");
          break;
        case "videos":
          cmp = a.videoCount - b.videoCount;
          break;
        case "views":
          cmp = a.totalViews - b.totalViews;
          break;
        case "avgViews":
          cmp = avgViewsPerVideo(a) - avgViewsPerVideo(b);
          break;
        case "accounts":
          cmp = a.connectedAccountCount - b.connectedAccountCount;
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [creators, sortKey, sortDir]);

  /**
   * Each member's place in the org's CANONICAL program ordering — the shared
   * rule the brand table's rank badges have always used
   * (lib/org/creator-sort.ts). Derived from the whole roster, NOT from
   * `sorted`, so a creator's standing is stable no matter which sort option
   * the leader has picked — exactly as the brand table behaves. Rank is not
   * money, so it is not one of the CR-8 brand-only exceptions.
   */
  const rankByCreatorId = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of rankByCanonicalOrder(creators)) {
      map.set(row.creatorId, row.rank);
    }
    return map;
  }, [creators]);

  // Summary bar — Total Earnings intentionally DROPPED (CR-8). Money-free.
  const stats = [
    { label: "Creators", value: String(creators.length), icon: Users, color: "text-blue-500" },
    {
      label: "Total Videos",
      value: fmtCompact(creators.reduce((s, c) => s + c.videoCount, 0)),
      icon: Video,
      color: "text-blue-500",
    },
    {
      label: "Total Views",
      value: fmtCompact(creators.reduce((s, c) => s + c.totalViews, 0)),
      icon: Eye,
      color: "text-blue-500",
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your{" "}
          <span className="font-display italic text-blue-600 dark:text-blue-400">
            creators
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Every creator in your community, aggregated across all their brands.
        </p>
      </div>

      {/* Invite creators — code + link + email, plus the sent-invites list.
          The SAME card the brand roster renders (components/org/OrgInviteCreatorsCard).
          Hidden while "viewing as" a member: the acting session is the member's,
          so the leader-guarded invites API isn't theirs to call. */}
      {!readOnly && (
        <OrgInviteCreatorsCard
          orgKind="community"
          onCodeChange={setInviteCode}
          onInvited={() => load()}
        />
      )}

      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-3 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Load failure — one toast already fired; offer a manual Retry instead
          of auto-refetching. Only shown when we have no roster to display; a
          failed background refetch keeps the previous roster on screen.
          Mirrors /brand/creators. */}
      {!loading && loadError && creators.length === 0 && (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="mb-3 text-sm text-themed-muted">
              Failed to load creators
            </p>
            <Button variant="secondary" size="sm" onClick={() => load()}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        </GlassCard>
      )}

      {/* Empty state. The old copy ("creators … appear here automatically, no
          approval needed") told the leader there was nothing to do, directly
          under an invite card telling them to share a code — same
          CTA-less contradiction the brand roster already fixed. */}
      {!loading && !loadError && creators.length === 0 && (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Users className="h-10 w-10 text-themed-dim mb-3" />
            <h2 className="text-base font-semibold text-themed mb-1">
              No creators yet
            </h2>
            <p className="mb-4 max-w-md text-sm text-themed-muted">
              Share the invite code above or send an email invite to bring your
              first creator into your community.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                if (inviteCode) {
                  navigator.clipboard.writeText(inviteCode);
                  toast.success("Invite code copied");
                }
              }}
              disabled={!inviteCode}
            >
              Copy Invite Code
            </Button>
          </div>
        </GlassCard>
      )}

      {/* Roster (card grid) | Tracker segmented toggle + (roster only) the
          sort control, plus the grid itself. Rendered whenever members exist
          — NOT gated on `!loading` — so a refetch (an invite, a Retry, a
          post-removal reconcile) keeps the roster, the invite card and the
          summary bar on screen instead of blanking the whole page to a
          loader. This page used to early-return a full-screen loader for the
          ENTIRE route on every non-silent load; /brand/creators never did. */}
      {creators.length > 0 && (
        <>
          {/* The card-grid roster behavior is untouched. */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CreatorsViewToggle view={view} onChange={setView} />

            {view === "roster" && (
              <div className="flex items-center gap-2">
                <label htmlFor="creator-sort" className="text-xs text-themed-dim">
                  Sort by
                </label>
                <div className="relative inline-flex items-center">
                  <ArrowUpDown className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-themed-dim" />
                  <select
                    id="creator-sort"
                    value={`${sortKey}:${sortDir}`}
                    onChange={(e) => {
                      const [k, d] = e.target.value.split(":") as [
                        CreatorSortKey,
                        SortDir,
                      ];
                      setSortKey(k);
                      setSortDir(d);
                    }}
                    className="glass-input rounded-lg py-1.5 pl-8 pr-3 text-xs text-themed"
                  >
                    {/* Rendered from the SHARED key set — both directions per
                        dimension, so this select and the brand table's sortable
                        columns offer the same options by construction. */}
                    {SHARED_CREATOR_SORT_KEYS.flatMap((key) =>
                      (CREATOR_SORT_PRIMARY_DIR[key] === "asc"
                        ? (["asc", "desc"] as const)
                        : (["desc", "asc"] as const)
                      ).map((dir) => (
                        <option key={`${key}:${dir}`} value={`${key}:${dir}`}>
                          {CREATOR_SORT_OPTION_LABEL[key][dir]}
                        </option>
                      )),
                    )}
                  </select>
                </div>
              </div>
            )}
          </div>

          {view === "roster" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {sorted.map((m) => (
                <CreatorCard
                  key={m.creatorId}
                  creator={m}
                  rank={rankByCreatorId.get(m.creatorId) ?? sorted.length}
                  readOnly={readOnly}
                  viewingAs={viewingAs}
                  removingId={removingId}
                  statusOptions={statusOptions}
                  onSetStatus={setMemberStatus}
                  onOpenAnalytics={openAnalytics}
                  onViewAs={viewAs}
                  onRequestRemove={setPendingRemove}
                />
              ))}
            </div>
          ) : (
            <CreatorTracker
              orgKind="community"
              creators={sorted.map((m) => ({
                id: m.creatorId,
                name: m.name,
                image: m.image,
                tracker: m.tracker,
              }))}
              phaseOptions={phaseOptions}
              readOnly={readOnly}
            />
          )}
        </>
      )}

      {/* Remove-member confirm dialog (shared with the brand creators page). */}
      <RemoveCreatorDialog
        open={pendingRemove !== null}
        creatorName={pendingRemove?.name ?? "this member"}
        noun="member"
        isRemoving={removingId !== null}
        onConfirm={confirmRemove}
        onClose={() => setPendingRemove(null)}
      />
    </div>
  );
}

interface CreatorCardProps {
  creator: CreatorRow;
  /** Place in the canonical program ordering (shared with the brand table). */
  rank: number;
  readOnly: boolean;
  viewingAs: string | null;
  removingId: string | null;
  statusOptions: MemberStatusOption[];
  onSetStatus: (creatorId: string, statusId: string | null) => void;
  onOpenAnalytics: (creatorId: string) => void;
  onViewAs: (creatorId: string) => void;
  onRequestRemove: (creator: CreatorRow) => void;
}

function CreatorCard({
  creator: m,
  rank,
  readOnly,
  viewingAs,
  removingId,
  statusOptions,
  onSetStatus,
  onOpenAnalytics,
  onViewAs,
  onRequestRemove,
}: CreatorCardProps) {
  const busy = viewingAs !== null || removingId !== null;
  const visibleDeals = m.deals.slice(0, MAX_VISIBLE_DEALS);
  const extraDeals = m.deals.length - visibleDeals.length;
  // Connected-account chips are collapsed behind a click by default — a
  // creator with 20+ accounts previously rendered every chip (owner +
  // community leader Jomar report). Local to the card: each card's toggle
  // is independent and doesn't need to survive a remount.
  const [accountsExpanded, setAccountsExpanded] = useState(false);
  const accountSummary = useMemo(
    () => summarizeAccounts(m.accounts),
    [m.accounts],
  );

  return (
    <div
      role="link"
      tabIndex={0}
      aria-label={`View ${m.name ?? "member"} analytics`}
      onClick={() => onOpenAnalytics(m.creatorId)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenAnalytics(m.creatorId);
        }
      }}
      className="surface-card flex cursor-pointer flex-col gap-3 rounded-2xl p-4 transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50"
    >
      {/* Identity — the rank badge leads the row exactly as the Rank column
          leads a brand table row (same badge component, same ranking). */}
      <div className="flex items-center gap-3">
        <CreatorRankBadge rank={rank} />
        {m.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={m.image}
            alt={m.name ?? "Member"}
            className="h-11 w-11 shrink-0 rounded-full object-cover"
          />
        ) : (
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full surface-secondary text-sm font-bold text-themed-muted">
            {(m.name ?? "?")[0]?.toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <p className="truncate font-semibold text-themed">
            {m.name ?? "Unknown Member"}
          </p>
          <p className="text-xs text-themed-dim tabular-nums">
            {m.videoCount.toLocaleString()} videos ·{" "}
            {m.totalViews.toLocaleString()} views
          </p>
        </div>
      </div>

      {/* About — headline bold, bio line-clamped */}
      {m.about.headline || m.about.bio ? (
        <div className="min-w-0">
          {m.about.headline && (
            <p className="truncate text-sm font-medium text-themed">
              {m.about.headline}
            </p>
          )}
          {m.about.bio && (
            <p className="line-clamp-3 text-xs text-themed-muted">
              {m.about.bio}
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs italic text-themed-dim">No about yet</p>
      )}

      {/* Org-assigned status — pill + dropdown (pill-only under read-only
          view-as; a settings link when the org has no definitions yet). */}
      {(!readOnly || m.status) && (
        <div
          className="flex items-center"
          onClick={(e) => e.stopPropagation()}
        >
          <MemberStatusPicker
            status={m.status}
            options={statusOptions}
            readOnly={readOnly}
            settingsHref="/settings"
            ariaLabel={`Set status for ${m.name ?? "member"}`}
            onChange={(statusId) => onSetStatus(m.creatorId, statusId)}
          />
        </div>
      )}

      {/* Progress-log freshness — "who's gone quiet", sourced from the
          roster embed (no extra fetch per card). */}
      <ProgressLogFreshnessChip latestEntry={m.latestEntry} />

      {/* Connected-account handle chips — collapsed by default behind a
          compact platform-icon + count summary; the full @handle chip list
          only renders once the summary button is clicked. */}
      {m.accounts.length > 0 && (
        <div onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => setAccountsExpanded((v) => !v)}
            aria-expanded={accountsExpanded}
            aria-label={`${accountsExpanded ? "Hide" : "Show"} connected accounts for ${m.name ?? "member"}`}
            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg surface-secondary px-2 py-1 text-xs text-themed-muted transition hover:text-themed"
          >
            {accountSummary.map(({ platform, count }) => (
              <span key={platform} className="inline-flex items-center gap-1">
                <PlatformGlyph
                  platform={platform as MarketplacePlatform}
                  className="h-3 w-3"
                />
                {PLATFORM_ABBREV[platform] ?? platform.slice(0, 2)} ×{count}
              </span>
            ))}
            <span aria-hidden className="text-themed-dim">
              ·
            </span>
            <span>
              {m.accounts.length} account{m.accounts.length === 1 ? "" : "s"}
            </span>
            <ChevronDown
              className={`h-3 w-3 shrink-0 transition-transform ${accountsExpanded ? "rotate-180" : ""}`}
            />
          </button>

          {accountsExpanded && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {m.accounts.map((a) => {
                const key = `${a.platform}:${a.username}`;
                const body = (
                  <>
                    <PlatformGlyph
                      platform={a.platform as MarketplacePlatform}
                      className="h-3 w-3"
                    />
                    <span className="max-w-[7rem] truncate">@{a.username}</span>
                  </>
                );
                return a.profileUrl ? (
                  <a
                    key={key}
                    href={a.profileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded surface-secondary px-1.5 py-0.5 text-xs text-themed-muted transition hover:text-themed hover:underline"
                    aria-label={`Open @${a.username} on ${a.platform}`}
                  >
                    {body}
                  </a>
                ) : (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1 rounded surface-secondary px-1.5 py-0.5 text-xs text-themed-muted"
                  >
                    {body}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Portfolio link — hidden when empty */}
      {m.portfolioUrl && (
        <a
          href={m.portfolioUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex w-fit items-center gap-1.5 text-xs font-medium text-blue-600 transition hover:underline dark:text-blue-400"
        >
          <Link2 className="h-3.5 w-3.5" />
          Portfolio ↗
        </a>
      )}

      {/* Active deals */}
      <div>
        {m.deals.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {visibleDeals.map((d) => (
              <span
                key={`${d.campaignName}::${d.brandName}`}
                className="inline-flex max-w-full items-center truncate rounded-full surface-secondary px-2 py-0.5 text-xs text-themed"
                title={`${d.campaignName} — ${d.brandName}`}
              >
                {d.campaignName} — {d.brandName}
              </span>
            ))}
            {extraDeals > 0 && (
              <span
                className="text-xs text-themed-dim"
                title={m.deals
                  .slice(MAX_VISIBLE_DEALS)
                  .map((d) => `${d.campaignName} — ${d.brandName}`)
                  .join(", ")}
              >
                +{extraDeals} more
              </span>
            )}
          </div>
        ) : (
          <p className="text-xs text-themed-dim">No active campaigns</p>
        )}
      </div>

      {/* Footer actions */}
      <div
        className="mt-auto flex flex-wrap items-center gap-2 border-t border-themed pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={() => onOpenAnalytics(m.creatorId)}
        >
          <BarChart3 className="mr-1.5 h-3.5 w-3.5" />
          Analytics
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          isLoading={viewingAs === m.creatorId}
          disabled={busy}
          onClick={() => onViewAs(m.creatorId)}
        >
          <EyeIcon className="mr-1.5 h-3.5 w-3.5" />
          View as
        </Button>
        {/* Hide the destructive Remove entirely while impersonating (read-only). */}
        {!readOnly && (
          <Button
            variant="danger"
            size="sm"
            className="ml-auto"
            aria-label={`Remove ${m.name ?? "member"}`}
            isLoading={removingId === m.creatorId}
            disabled={busy}
            onClick={() => onRequestRemove(m)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
