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
import {
  Users,
  Eye,
  Video,
  ArrowUpDown,
  Eye as EyeIcon,
  Trash2,
  Link2,
  BarChart3,
  ChevronDown,
} from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { StatCard } from "@/components/ui/StatCard";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { CommunityInviteCard } from "@/components/community/CommunityInviteCard";
import { PlatformGlyph } from "@/components/marketplace/PlatformGlyph";
import type { MarketplacePlatform } from "@/lib/marketplace/types";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { CreatorTracker } from "@/components/org/CreatorTracker";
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

type SortKey = "name" | "videoCount" | "totalViews";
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

/** Roster (card grid) vs. the traffic-light progress Tracker view. */
const VIEW_TABS = [
  { id: "roster", label: "Roster" },
  { id: "tracker", label: "Tracker" },
] as const;

/** Tag chip — 1px hairline border, 2px radius, transparent fill (spec §Status).
 *  NOT uppercased: these carry handles and campaign names, which are data. */
const CHIP =
  "inline-flex items-center gap-1 rounded-[2px] border border-current px-1.5 py-0.5 font-mono text-mono-data text-themed-muted";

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

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export default function CommunityCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>("totalViews");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [viewingAs, setViewingAs] = useState<string | null>(null);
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

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/community/creators");
      if (!res.ok) throw new Error("load-failed");
      const data: { creators: CreatorRow[] } = await res.json();
      setCreators(data.creators);
    } catch {
      toast.error("Failed to load creators");
    } finally {
      setLoading(false);
    }
  }, [toast]);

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
      await load();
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
        case "videoCount":
          cmp = a.videoCount - b.videoCount;
          break;
        case "totalViews":
          cmp = a.totalViews - b.totalViews;
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [creators, sortKey, sortDir]);

  // Summary bar — Total Earnings intentionally DROPPED (CR-8). Money-free.
  const stats = [
    { label: "Creators", value: String(creators.length), icon: Users },
    {
      label: "Total Videos",
      value: formatNumber(creators.reduce((s, c) => s + c.videoCount, 0)),
      icon: Video,
    },
    {
      label: "Total Views",
      value: formatNumber(creators.reduce((s, c) => s + c.totalViews, 0)),
      icon: Eye,
    },
  ];

  if (loading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Your creators"
        description="Every creator in your community, aggregated across all their brands."
      />

      {/* Invite creators — code + link + email, plus the sent-invites list.
          Hidden while "viewing as" a member: the acting session is the member's,
          so the leader-guarded invites API isn't theirs to call. */}
      {!readOnly && <CommunityInviteCard onInvited={load} />}

      {/* One framed, divided strip of bare StatCards (the ui/StatCard
          layout="row" + bare specimen). Stacks at phone width so three
          figures never crush into a 390px viewport. */}
      <div className="border border-[var(--hairline)] bg-[var(--surface)]">
        <div className="grid grid-cols-1 divide-y divide-[var(--hairline)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {stats.map((stat) => (
            <StatCard
              key={stat.label}
              bare
              layout="row"
              label={stat.label}
              value={stat.value}
              icon={stat.icon}
            />
          ))}
        </div>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No creators yet"
          description="Creators with a campaign under this community appear here automatically, no approval needed."
        />
      ) : (
        <>
          {/* Roster (card grid) | Tracker segmented toggle + (roster only) the
              sort control. The card-grid roster behavior is untouched. */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              items={VIEW_TABS}
              value={view}
              onChange={setView}
              variant="segmented"
              label="Creators view"
              className="shrink-0"
            />

            {view === "roster" && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="creator-sort"
                  className="font-mono text-micro uppercase text-themed-muted"
                >
                  Sort by
                </label>
                <div className="relative inline-flex items-center">
                  <ArrowUpDown className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-themed-dim" />
                  <select
                    id="creator-sort"
                    value={`${sortKey}:${sortDir}`}
                    onChange={(e) => {
                      const [k, d] = e.target.value.split(":") as [
                        SortKey,
                        SortDir,
                      ];
                      setSortKey(k);
                      setSortDir(d);
                    }}
                    className="glass-input h-9 py-0 pl-8 pr-3 text-body-sm text-themed"
                  >
                    <option value="totalViews:desc">Most views</option>
                    <option value="totalViews:asc">Fewest views</option>
                    <option value="videoCount:desc">Most videos</option>
                    <option value="videoCount:asc">Fewest videos</option>
                    <option value="name:asc">Name (A–Z)</option>
                    <option value="name:desc">Name (Z–A)</option>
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
      // Depth is structural: the card sharpens its border and takes the 2px
      // Klein top edge on hover (visual spec § Space, edge, depth). Focus is
      // the global :focus-visible outline — no bespoke ring.
      className="surface-card flex cursor-pointer flex-col gap-3 p-4 transition-[background-color,border-color,box-shadow] duration-state ease-state hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:shadow-[inset_0_2px_0_var(--color-primary)]"
    >
      {/* Identity */}
      <div className="flex items-center gap-3">
        <Avatar name={m.name} src={m.image} size={44} />
        <div className="min-w-0">
          <p className="truncate text-body font-medium text-themed">
            {m.name ?? "Unknown Member"}
          </p>
          <p className="truncate font-mono text-mono-data tabular-nums text-themed-dim">
            {m.videoCount.toLocaleString()} videos ·{" "}
            {m.totalViews.toLocaleString()} views
          </p>
        </div>
      </div>

      {/* About — headline bold, bio line-clamped */}
      {m.about.headline || m.about.bio ? (
        <div className="min-w-0">
          {m.about.headline && (
            <p className="truncate text-body-sm font-medium text-themed">
              {m.about.headline}
            </p>
          )}
          {m.about.bio && (
            <p className="line-clamp-3 text-body-sm text-themed-muted">
              {m.about.bio}
            </p>
          )}
        </div>
      ) : (
        <p className="text-body-sm italic text-themed-dim">No about yet</p>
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
            className="inline-flex flex-wrap items-center gap-1.5 border border-[var(--border-strong)] px-2 py-1 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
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
              className={`h-3 w-3 shrink-0 transition-transform duration-state ease-state ${accountsExpanded ? "rotate-180" : ""}`}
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
                    className={`${CHIP} transition-colors duration-state ease-state hover:text-[var(--link)] hover:underline`}
                    aria-label={`Open @${a.username} on ${a.platform}`}
                  >
                    {body}
                  </a>
                ) : (
                  <span key={key} className={CHIP}>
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
          className="inline-flex w-fit items-center gap-1.5 text-body-sm font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline"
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
                className={`${CHIP} max-w-full truncate text-themed`}
                title={`${d.campaignName} — ${d.brandName}`}
              >
                {d.campaignName} — {d.brandName}
              </span>
            ))}
            {extraDeals > 0 && (
              <span
                className="font-mono text-mono-data text-themed-dim"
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
          <p className="text-body-sm text-themed-dim">No active campaigns</p>
        )}
      </div>

      {/* Footer actions */}
      <div
        className="mt-auto flex flex-wrap items-center gap-2 border-t border-themed pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onOpenAnalytics(m.creatorId)}
        >
          <BarChart3 className="mr-1.5 h-3.5 w-3.5" />
          Analytics
        </Button>
        <Button
          variant="secondary"
          size="sm"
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
            // ui/Button's danger variant still carries rounded-xl (Wave 0 did
            // not restyle Button); radius is 0 in V2.1.
            className="ml-auto rounded-none"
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
