"use client";

/**
 * Brand creator ROSTER page. Deliberately convergent with
 * app/community/creators/page.tsx — same page chrome, same hero KPI row, same
 * section headings, same Roster|Tracker toggle, the SAME invite surface
 * (components/org/OrgInviteCreatorsCard), the same silent post-removal
 * reconcile, the same Retry card and the same empty-state CTA, and the SAME
 * roster (components/org/OrgCreatorsRoster). The genuinely brand-only parts are
 * money: the "Total Paid" KPI and the roster's Total Paid / CPM, which ride the
 * roster's `showEarnings` flag that the community page simply does not pass.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, Eye, Video, DollarSign, RefreshCw } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { OrgInviteCreatorsCard } from "@/components/org/OrgInviteCreatorsCard";
import { OrgCreatorsRoster } from "@/components/org/OrgCreatorsRoster";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { useImpersonation } from "@/components/ImpersonationBanner";
import {
  BrandSectionHeading,
  BrandKpiRow,
} from "@/components/brand/BrandSection";
import type { BrandKpi } from "@/components/brand/BrandSection";
import {
  ACCENT,
  fmtCompact,
  fmtCurrency,
} from "@/app/community/dashboard/charts/chart-kit";
import type { MemberStatusOption } from "@/components/org/MemberStatusPicker";
import { CreatorTracker } from "@/components/org/CreatorTracker";
import { CreatorsViewToggle } from "@/components/org/CreatorsViewToggle";
import type { TrackerPhasePayload } from "@/lib/org/tracker";
import type { OrgRosterCreator } from "@/lib/org/roster-row";

/**
 * The roster row is the SHARED contract now (lib/org/roster-row.ts) — the SAME
 * shape GET /api/community/creators returns, plus MONEY (`totalPaid`, CR-8).
 * This page used to declare its own private mirror of the brand payload, which
 * is how the two rosters drifted into shapes neither container could render.
 */
type CreatorSummary = OrgRosterCreator;

export default function BrandCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Reported up by the invite card so the empty-roster CTA can copy the code.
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

  const kpis: BrandKpi[] = [
    {
      label: "Total Creators",
      value: fmtCompact(creators.length),
      icon: Users,
      accent: ACCENT.members,
    },
    {
      label: "Total Videos",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.videoCount, 0)),
      icon: Video,
      accent: ACCENT.videos,
    },
    {
      label: "Total Views",
      value: fmtCompact(creators.reduce((sum, c) => sum + c.totalViews, 0)),
      icon: Eye,
      accent: ACCENT.views,
    },
    {
      label: "Total Paid",
      value: fmtCurrency(creators.reduce((sum, c) => sum + (c.totalPaid ?? 0), 0)),
      icon: DollarSign,
      accent: ACCENT.earnings,
    },
  ];

  return (
    <div className="space-y-10">
      {/* Header */}
      <div>
        <p className="mb-1 text-micro uppercase text-themed-dim">
          Brand roster
        </p>
        <h1 className="text-heading-2 text-themed">
          Your{" "}
          <span className="text-themed-muted">
            creators
          </span>
        </h1>
        <p className="mt-1.5 text-sm text-themed-muted">
          Manage the creators in your UGC program.
        </p>
      </div>

      {/* Hero KPI row — overall program health is the first thing a brand sees. */}
      <BrandKpiRow kpis={kpis} />

      {/* Invite creators — ABOVE the roster on both sides, always open, and
          hidden while "viewing as" a member: the acting session is the
          member's, so the owner-guarded invites API isn't theirs to call. */}
      {!readOnly && (
        <section className="space-y-5">
          <BrandSectionHeading eyebrow="Grow" title="Invite creators" />
          <OrgInviteCreatorsCard
            orgKind="brand"
            onCodeChange={setInviteCode}
            onInvited={() => loadCreators()}
          />
        </section>
      )}

      {/* Creator roster — the SHARED components/org/OrgCreatorsRoster, the
          exact component /community/creators renders. Each card is a creator
          ranked by total views, with the per-creator metrics, the money
          columns (behind showEarnings — the community lens omits them), and a
          per-row read-only "View as" (owners and team managers can open a
          member's dashboard read-only to help them). Rendered whenever
          creators exist (NOT gated on !loading) so a refetch — e.g. after an
          invite — keeps the prior roster visible instead of flashing it away
          (Bugbot). */}
      {creators.length > 0 && (
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <BrandSectionHeading
              eyebrow={view === "roster" ? "Leaderboard" : "Tracker"}
              title={
                view === "roster" ? "Creator performance" : "Progress tracker"
              }
            />
            <CreatorsViewToggle view={view} onChange={setView} />
          </div>
          {view === "roster" ? (
            <OrgCreatorsRoster
              orgKind="brand"
              creators={creators}
              // MONEY (CR-8) — the ONE thing this roster shows that the
              // community roster does not. The community page renders the
              // SAME component and simply omits this prop.
              showEarnings
              viewingAs={viewingAs}
              onViewAs={viewAs}
              // Status moved to the TRACKER (owner, 2026-08-14: "remove status,
              // thats the light system in the tracker") — the card duplicated
              // a signal the tracker already owns.
              // Hide the destructive Remove action entirely while impersonating
              // (read-only) — not just disabled.
              canRemove={!readOnly}
              onRemove={(id) =>
                setPendingRemove(creators.find((c) => c.id === id) ?? null)
              }
              removingId={removingId}
              // Phase — the org's own TrackerPhase rows, set by ORG STAFF. The
              // picker is hidden for a read-only (view-as) session; the real
              // gate is the server's `requireOrgSession` on
              // PATCH /api/org/members/[creatorId]/tracker.
              phaseOptions={phaseOptions}
              canEditPhase={!readOnly}
            />
          ) : (
            <CreatorTracker
              orgKind="brand"
              creators={creators}
              phaseOptions={phaseOptions}
              statusOptions={statusOptions}
              // Status is a mutation — read-only (view-as) sessions get the
              // static pill only.
              onStatusChange={readOnly ? undefined : setCreatorStatus}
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

      {/* Load failure — one toast already fired; offer a manual Retry instead
          of auto-refetching (mirrors PaymentsCreatorRoster). Only shown when
          we have no roster to display; a failed background refetch keeps the
          previous roster on screen. */}
      {!loading && loadError && creators.length === 0 && (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-sm text-themed-muted mb-3">
              Failed to load creators
            </p>
            <Button variant="secondary" size="sm" onClick={() => loadCreators()}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
              Retry
            </Button>
          </div>
        </GlassCard>
      )}

      {/* Empty state — shown when there are genuinely no creators yet
          (the combined leaderboard only renders once at least one exists). */}
      {!loading && !loadError && creators.length === 0 && (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Users className="h-10 w-10 text-themed-dim mb-3" />
            <h2 className="text-body-sm text-themed mb-1">
              No creators yet
            </h2>
            <p className="text-sm text-themed-muted mb-4 max-w-md">
              Share the invite code above or send an email invite to bring your
              first creator into the program.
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
    </div>
  );
}
