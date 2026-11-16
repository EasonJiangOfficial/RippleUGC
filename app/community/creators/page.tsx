"use client";

/**
 * Community LEADER creator-list ROSTER.
 *
 * Deliberately convergent with app/brand/creators/page.tsx: the same page
 * chrome, the SAME hero KPI band (components/org/OrgCreatorsKpiRow), the same
 * invite surface (components/org/OrgInviteCreatorsCard), the SAME section
 * header and Roster|Tracker toggle (components/org/CreatorsSectionHeader), the
 * same silent post-removal reconcile, the same Retry card, the same
 * empty-state CTA — and, since the two roster payloads were converged
 * (lib/org/roster-row.ts), the SAME roster component
 * (components/org/OrgCreatorsRoster) — all in the SAME ORDER.
 *
 * This page used to open H1 → invite card: no KPI band above the fold (its
 * three tiles sat BELOW the invite surface) and no section heading over the
 * roster at all, while /brand/creators opened H1 → four tiles → invite →
 * "Creator performance". Both bands are shared components now, so the reading
 * order cannot drift again.
 *
 * MONEY-FREE (CR-8): this page never passes the roster's `showEarnings` flag,
 * which is the single sanctioned difference between the two sides. No
 * earnings value, column or sort option exists here.
 *
 * This page used to inline its own card grid and its own sort control, while
 * /brand/creators rendered a table — the same feature in two presentations,
 * with behavioural differences that had nothing to do with money. See
 * docs/plans/community-feature.md + tmp/community-features-plan-2026-07.md §4.1.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Users, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";
import { OrgInviteCreatorsCard } from "@/components/org/OrgInviteCreatorsCard";
import { OrgCreatorsRoster } from "@/components/org/OrgCreatorsRoster";
import { OrgCreatorsKpiRow } from "@/components/org/OrgCreatorsKpiRow";
import type { MemberStatusOption } from "@/components/org/MemberStatusPicker";
import { CreatorTracker } from "@/components/org/CreatorTracker";
import { CreatorsSectionHeader } from "@/components/org/CreatorsSectionHeader";
import type { TrackerPhasePayload } from "@/lib/org/tracker";
import type { OrgRosterCreator } from "@/lib/org/roster-row";
import { refreshStudent, waitForMatch } from "@/components/org/coach-api";
import { refreshAllCreators, refreshAllMessage } from "@/components/org/refresh-all";

/**
 * The roster row is the SHARED contract now (lib/org/roster-row.ts) — the SAME
 * shape GET /api/brand/creators returns, money aside. This page used to declare
 * its own private mirror of the community payload, which is how the two rosters
 * drifted into shapes neither container could render.
 */
type CreatorRow = OrgRosterCreator;

export default function CommunityCreatorsPage() {
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [creators, setCreators] = useState<CreatorRow[]>([]);
  const [loading, setLoading] = useState(true);
  // The roster GET failed and we have nothing to show → the Retry card. A
  // SILENT reconcile (post-removal) never sets it. Mirrors /brand/creators.
  const [loadError, setLoadError] = useState(false);
  // Sorting + the canonical ranking live INSIDE the shared roster now
  // (components/org/OrgCreatorsRoster) — the same code path /brand/creators
  // runs, so the two sides cannot offer different options or rank differently.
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
  // "Refresh all": how far the run is (null when idle); "matching" once every
  // student is refreshed and some matching is still running.
  const [refreshAll, setRefreshAll] = useState<{ finished: number; total: number } | "matching" | null>(null);
  // Made in the effect, so StrictMode's dev re-mount gets a live one.
  const unmounted = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    unmounted.current = ctrl;
    return () => ctrl.abort();
  }, []);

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

  // Owner, 2026-11-12: "also add a refresh all creators on my creators page
  // for community". Each creator runs the coach's own per-creator refresh
  // (every account, then the matching), three at a time: see
  // components/org/refresh-all.ts for why not one community-wide request.
  const runRefreshAll = useCallback(async () => {
    if (refreshAll || creators.length === 0) return;
    const ids = creators.map((c) => c.id);
    setRefreshAll({ finished: 0, total: ids.length });
    const summary = await refreshAllCreators(ids, refreshStudent, (finished, total) =>
      setRefreshAll({ finished, total }),
    );
    const message = refreshAllMessage(summary);
    toast[message.tone](message.text);
    void load({ silent: true });
    // Owner, 2026-11-16: "when I reload it doesnt autoatmically match the vids
    // for some reason instantly, it should do that, I shouldnt have to
    // refresh". Wait for every student still matching, then reload once.
    if (summary.matching.length > 0) {
      setRefreshAll("matching");
      const signal = unmounted.current?.signal;
      await Promise.all(summary.matching.map((j) => waitForMatch(j.creatorId, j.jobId, signal)));
      if (signal?.aborted) return;
      void load({ silent: true });
    }
    setRefreshAll(null);
  }, [refreshAll, creators, toast, load]);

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

  return (
    <div className="space-y-12">
      <PageHeader
        title="Your creators"
        description="Every creator in your community, aggregated across all their brands."
        actions={
          // Hidden under "View as": the acting session is the member's.
          !readOnly && creators.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="border border-themed"
              onClick={() => void runRefreshAll()}
              isLoading={refreshAll !== null}
              disabled={refreshAll !== null}
              title="Refresh every student's videos and views"
              data-testid="refresh-all-creators"
            >
              {refreshAll === null && <RefreshCw className="mr-2 h-4 w-4" aria-hidden />}
              {refreshAll === null
                ? "Refresh all students"
                : refreshAll === "matching"
                  ? "Matching videos…"
                  : `Refreshing ${refreshAll.finished} of ${refreshAll.total}…`}
            </Button>
          ) : undefined
        }
      />

      {/* Hero KPI band — the SAME component /brand/creators renders
          (components/org/OrgCreatorsKpiRow), in the SAME place: directly under
          the H1, ABOVE the invite surface. This page used to hand-roll its own
          three tiles BELOW the invite card, under a different first label
          ("Creators") and a different formatter, so the two sides opened
          differently for no product reason.

          MONEY-FREE (CR-8): `showEarnings` is deliberately NOT passed, which is
          the SAME opt-in the roster below withholds — one flag, not two. The
          band therefore renders the money-free subset (Total Creators / Total
          Videos / Total Views) and cannot grow a "Total Paid" tile here. */}
      <OrgCreatorsKpiRow creators={creators} />

      {/* Invite creators — code + link + email, plus the sent-invites list.
          The SAME card the brand roster renders (components/org/OrgInviteCreatorsCard),
          which owns its own "Invite creators" heading — neither page wraps it
          in a second one. Hidden while "viewing as" a member: the acting
          session is the member's, so the leader-guarded invites API isn't
          theirs to call. */}
      {!readOnly && (
        <OrgInviteCreatorsCard
          orgKind="community"
          onCodeChange={setInviteCode}
          onInvited={() => load()}
        />
      )}

      {/* Roster band: the shared section header (eyebrow + title + the
          Roster | Tracker toggle) and the roster itself. Rendered whenever
          members exist — NOT gated on `!loading` — so a refetch (an invite, a
          Retry, a post-removal reconcile) keeps the roster, the invite card
          and the KPI band on screen instead of blanking the whole page to a
          loader. This page used to early-return a full-screen loader for the
          ENTIRE route on every non-silent load; /brand/creators never did.

          The header used to be a BARE toggle here — no eyebrow, no title —
          while /brand/creators announced "Creator performance" above the same
          rows. One component now owns both. */}
      {creators.length > 0 && (
        <section className="space-y-5">
          <CreatorsSectionHeader view={view} onChange={setView} />
          {view === "roster" ? (
            /* The SHARED roster — the exact component /brand/creators renders.
               `showEarnings` is deliberately NOT passed: money never reaches
               the community lens (CR-8), so no money column, sort option or
               value exists here. Everything else is identical by construction. */
            <OrgCreatorsRoster
              orgKind="community"
              creators={creators}
              viewingAs={viewingAs}
              onViewAs={viewAs}
              // Status moved to the TRACKER (owner, 2026-08-14: "remove status,
              // thats the light system in the tracker") — the card duplicated
              // a signal the tracker already owns.
              // Hide the destructive Remove entirely while impersonating.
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
              orgKind="community"
              // `email` is still dropped on purpose: the community roster
              // payload carries none (no PII on this lens). Everything else the
              // tracker's columns need rides along.
              creators={creators.map((m) => ({
                id: m.id,
                name: m.name,
                image: m.image,
                joinedAt: m.joinedAt,
                latestEntry: m.latestEntry,
                status: m.status,
                tracker: m.tracker,
              }))}
              phaseOptions={phaseOptions}
              statusOptions={statusOptions}
              // Status is a mutation — read-only (view-as) sessions get the
              // static pill only.
              onStatusChange={readOnly ? undefined : setMemberStatus}
              readOnly={readOnly}
            />
          )}
        </section>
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

      {/* Load failure — one toast already fired; offer a manual Retry instead
          of auto-refetching. Only shown when we have no roster to display; a
          failed background refetch keeps the previous roster on screen.
          Mirrors /brand/creators. */}
      {!loading && loadError && creators.length === 0 && (
        <div className="border border-[var(--hairline)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="mb-3 text-body text-themed-muted">
            Failed to load creators
          </p>
          <Button variant="secondary" size="sm" onClick={() => load()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      )}

      {/* Empty state. The old copy ("creators … appear here automatically, no
          approval needed") told the leader there was nothing to do, directly
          under an invite card telling them to share a code — same
          CTA-less contradiction the brand roster already fixed. */}
      {/* ui/EmptyState's `action` is href-only, and this affordance is a
          clipboard write, so the button sits directly under the panel —
          exactly as on /brand/creators. */}
      {!loading && !loadError && creators.length === 0 && (
        <div className="space-y-4">
          <EmptyState
            icon={Users}
            title="No creators yet"
            description="Share the invite code above or send an email invite to bring your first creator into your community."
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
