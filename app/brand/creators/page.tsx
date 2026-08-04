"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Eye, Video, DollarSign, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { Tabs } from "@/components/ui/Tabs";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/lib/toast-context";
import { InviteCreatorsCard } from "@/components/brand/InviteCreatorsCard";
import { BrandCreatorsLeaderboard } from "@/components/brand/BrandCreatorsLeaderboard";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { useImpersonation } from "@/components/ImpersonationBanner";
import {
  fmtCompact,
  fmtCurrency,
} from "@/app/community/dashboard/charts/chart-kit";
import type { MemberStatusOption } from "@/components/org/MemberStatusPicker";
import { CreatorTracker } from "@/components/org/CreatorTracker";
import type {
  TrackerFieldsPayload,
  TrackerPhasePayload,
} from "@/lib/org/tracker";
import type { LatestProgressLogEntryPayload } from "@/lib/org/progress-log";

interface CreatorSummary {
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
  publicProfileUrl: string | null;
  status: MemberStatusOption | null;
  tracker: TrackerFieldsPayload;
  latestEntry: LatestProgressLogEntryPayload | null;
}

/** Roster (leaderboard) vs. the traffic-light progress Tracker view. */
const VIEW_TABS = [
  { id: "roster", label: "Roster" },
  { id: "tracker", label: "Tracker" },
] as const;

export default function BrandCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [viewingAs, setViewingAs] = useState<string | null>(null);
  // Remove-creator flow: the creator pending confirmation (or null), and the
  // creator whose DELETE is currently in flight (drives the row spinner).
  const [pendingRemove, setPendingRemove] = useState<CreatorSummary | null>(
    null,
  );
  const [removingId, setRemovingId] = useState<string | null>(null);
  // Org-defined member statuses (populate the leaderboard's Status dropdowns;
  // [] → the picker shows its "Set up statuses…" settings link).
  const [statusOptions, setStatusOptions] = useState<MemberStatusOption[]>([]);
  // Org-defined tracker phases (populate the tracker table's Phase dropdowns).
  const [phaseOptions, setPhaseOptions] = useState<TrackerPhasePayload[]>([]);
  // Roster (leaderboard) vs. the traffic-light progress Tracker view.
  const [view, setView] = useState<"roster" | "tracker">("roster");

  // Load the org's status definitions once (secondary data — a failure just
  // leaves the empty-state settings link; no toast).
  useEffect(() => {
    let active = true;
    fetch("/api/org/member-statuses?orgKind=brand")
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
    fetch("/api/org/tracker-phases?orgKind=brand")
      .then((r) => (r.ok ? r.json() : { phases: [] }))
      .then((d: { phases?: TrackerPhasePayload[] }) => {
        if (active) setPhaseOptions(d.phases ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Fetch the brand's campaign (holds the invite code for the invite card)
  useEffect(() => {
    fetch("/api/brand/campaign")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.inviteCode) setInviteCode(data.inviteCode);
      })
      .catch(() => {});
  }, []);

  // The toast CONTEXT object changes identity every time a toast is added or
  // auto-dismissed (its value carries the toasts array), so depending on
  // `toast` from the load callback re-armed the fetch effect after every
  // error toast → an infinite "Failed to load creators" refetch/toast loop.
  // The individual methods are stable useCallbacks in ToastProvider — depend
  // on the one we need instead (mirrors PaymentsCreatorRoster's stable-deps
  // fetch + inline error/Retry pattern).
  const { error: toastError } = toast;

  const loadCreators = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      const silent = opts.silent === true;
      if (!silent) {
        setLoading(true);
        setLoadError(false);
      }
      try {
        const res = await fetch("/api/brand/creators");
        if (!res.ok) throw new Error("load-failed");
        const data: { creators: CreatorSummary[] } = await res.json();
        setCreators(data.creators);
        setLoadError(false);
      } catch {
        if (silent) {
          // SILENT reconcile (e.g. right after a successful removal): the
          // mutation already landed, so a failed refetch must not replace
          // the roster with the full-page error card (Bugbot, PR #344) —
          // the optimistic state stays and counts catch up on a later load.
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
    loadCreators();
  }, [loadCreators]);

  // Start a read-only "View as" session for a member creator. Mirrors the
  // community creators page: POST sets the signed httpOnly rc_impersonate cookie
  // server-side, then we soft-navigate into the creator dashboard. The
  // ImpersonationBanner (mounted in the app shell) reads the cookie via the
  // status endpoint and shows the read-only banner + Exit. The backend enforces
  // read-only regardless (middleware non-GET block).
  const viewAs = useCallback(
    async (creatorId: string) => {
      setViewingAs(creatorId);
      try {
        const res = await fetch(`/api/brand/impersonate/${creatorId}`, {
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

  // Assign/clear a creator's status. Optimistic: swap the pill immediately,
  // PATCH, roll the roster back + toast on failure (mirrors confirmRemove).
  const setCreatorStatus = useCallback(
    async (creatorId: string, statusId: string | null) => {
      const prev = creators;
      const next = statusId
        ? (statusOptions.find((o) => o.id === statusId) ?? null)
        : null;
      setCreators((cur) =>
        cur.map((c) => (c.id === creatorId ? { ...c, status: next } : c)),
      );
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/status?orgKind=brand`,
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

  // Confirm + execute removal. Optimistically drops the creator from the table,
  // DELETEs the membership, then refetches to reconcile (counts now exclude the
  // detached accounts). On failure we restore the prior roster.
  const confirmRemove = useCallback(async () => {
    if (!pendingRemove) return;
    if (removingId) return; // a removal is already in flight — ignore re-entry
    const creator = pendingRemove;
    const prev = creators;
    setRemovingId(creator.id);
    // Optimistic: drop the row immediately.
    setCreators((cur) => cur.filter((c) => c.id !== creator.id));
    try {
      const res = await fetch(`/api/brand/creators/${creator.id}`, {
        method: "DELETE",
      });
      // 404 = the creator was already removed (idempotent — e.g. a duplicate or
      // concurrent confirm). Treat it as success: keep the optimistic removal,
      // never roll the row back. Only a real error (500, etc.) rolls back.
      if (!res.ok && res.status !== 404) {
        const body = await res
          .json()
          .catch(() => ({ error: "Could not remove creator" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      toast.success(`${creator.name ?? "Creator"} removed from your roster`);
      setPendingRemove(null);
      // Reconcile with the server (detached-account counts, etc.) SILENTLY —
      // the removal succeeded; a failed refetch keeps the optimistic roster.
      await loadCreators({ silent: true });
    } catch (err: unknown) {
      // Roll back the optimistic removal.
      setCreators(prev);
      toast.error(
        err instanceof Error ? err.message : "Could not remove creator",
      );
    } finally {
      setRemovingId(null);
    }
  }, [pendingRemove, removingId, creators, toast, loadCreators]);

  const kpis = [
    {
      label: "Total Creators",
      value: fmtCompact(creators.length),
      icon: Users,
    },
    {
      label: "Total Videos",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.videoCount, 0)),
      icon: Video,
    },
    {
      label: "Total Views",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.totalViews, 0)),
      icon: Eye,
    },
    {
      label: "Total Paid",
      value: fmtCurrency(creators.reduce((sum, c) => sum + c.totalPaid, 0)),
      icon: DollarSign,
    },
  ];

  return (
    <div className="space-y-12">
      <PageHeader
        title="Your creators"
        description="Manage the creators in your UGC program."
      />

      {/* Hero KPI row — overall program health is the first thing a brand sees. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((kpi) => (
          <StatCard
            key={kpi.label}
            label={kpi.label}
            value={kpi.value}
            icon={kpi.icon}
          />
        ))}
      </div>

      {/* Creator leaderboard — ONE combined table that merges the old
          "Program performance" leaderboard and the separate "View as a creator"
          card. Each row is a creator ranked by total views, with the full
          per-creator metric columns AND a per-row read-only "View as" action
          (brand owners and team managers can open a member's dashboard
          read-only to help them). Rendered whenever creators exist (NOT gated on
          !loading) so a refetch — e.g. after an invite — keeps the prior roster
          visible instead of flashing the table away (Bugbot). */}
      {creators.length > 0 && (
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="font-mono text-micro uppercase text-themed-muted">
                {view === "roster" ? "Leaderboard" : "Tracker"}
              </p>
              <h2 className="mt-1 text-heading-2 text-themed">
                {view === "roster" ? "Creator performance" : "Progress tracker"}
              </h2>
            </div>
            {/* Roster | Tracker segmented toggle — swaps the view in place; the
                roster leaderboard behavior is untouched. */}
            <Tabs
              items={VIEW_TABS}
              value={view}
              onChange={setView}
              variant="segmented"
              label="Creators view"
              className="shrink-0"
            />
          </div>
          {view === "roster" ? (
            <BrandCreatorsLeaderboard
              creators={creators}
              viewingAs={viewingAs}
              onViewAs={viewAs}
              statusOptions={statusOptions}
              // Status is a mutation — read-only (view-as) sessions get the
              // static pill only, mirroring canRemove below.
              onStatusChange={readOnly ? undefined : setCreatorStatus}
              // Hide the destructive Remove action entirely while impersonating
              // (read-only) — not just disabled.
              canRemove={!readOnly}
              onRemove={(id) =>
                setPendingRemove(creators.find((c) => c.id === id) ?? null)
              }
              removingId={removingId}
            />
          ) : (
            <CreatorTracker
              orgKind="brand"
              creators={creators}
              phaseOptions={phaseOptions}
              readOnly={readOnly}
            />
          )}
        </section>
      )}

      {/* Remove-creator confirm dialog (shared with the community page). */}
      <RemoveCreatorDialog
        open={pendingRemove !== null}
        creatorName={pendingRemove?.name ?? pendingRemove?.email ?? "this creator"}
        noun="creator"
        isRemoving={removingId !== null}
        onConfirm={confirmRemove}
        onClose={() => setPendingRemove(null)}
      />

      {/* Invite Creators */}
      <section className="space-y-5">
        <div>
          <p className="font-mono text-micro uppercase text-themed-muted">
            Grow
          </p>
          <h2 className="mt-1 text-heading-2 text-themed">Invite creators</h2>
        </div>
        <InviteCreatorsCard
          inviteCode={inviteCode}
          onCodeRegenerated={setInviteCode}
          onInvited={() => loadCreators()}
        />
      </section>

      {/* Load failure — one toast already fired; offer a manual Retry instead
          of auto-refetching (mirrors PaymentsCreatorRoster). Only shown when
          we have no roster to display; a failed background refetch keeps the
          previous roster on screen. */}
      {!loading && loadError && creators.length === 0 && (
        <div className="border border-[var(--hairline)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="mb-3 text-body text-themed-muted">
            Failed to load creators
          </p>
          <Button variant="secondary" size="sm" onClick={() => loadCreators()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      )}

      {/* Empty state — shown when there are genuinely no creators yet
          (the combined leaderboard only renders once at least one exists).
          ui/EmptyState's `action` is href-only, and this affordance is a
          clipboard write, so the button sits directly under the panel. */}
      {!loading && !loadError && creators.length === 0 && (
        <div className="space-y-4">
          <EmptyState
            icon={Users}
            title="No creators yet"
            description="Share the invite code above or send an email invite to bring your first creator into the program."
          />
          <div className="flex justify-center">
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
        </div>
      )}
    </div>
  );
}
