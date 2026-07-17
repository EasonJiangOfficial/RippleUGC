"use client";

/**
 * AlertsDigestToggle — brand/community-WIDE "Daily Discord digest" bulk
 * control, living in the Discord section of the Alerts page (AlertsDiscordCard)
 * for BOTH variants. `variant` selects the workspace's bulk endpoint —
 * GET/PATCH /api/{brand|community}/alerts/digest — so a dual brand+community
 * leader on /community/alerts sets their COMMUNITY org's members (the brand
 * endpoint's `requireBrandSession` would resolve their brand-preferred org).
 *
 * State display: ON if every creator in the org has the digest enabled, OFF
 * if none do. When it's MIXED (some on, some off — e.g. a creator was opted
 * out individually via the per-creator list below), the switch itself
 * renders in the OFF position but a caption discloses the split ("On for X
 * of Y creators") so the control never lies about state. Toggling ALWAYS
 * bulk-sets every creator to the new value — clicking from mixed always
 * moves to fully-on first (matches the switch's own checked=false rendering
 * while mixed).
 *
 * Owns the "Manage per creator" list (AlertsDigestCreatorList) rendered
 * inside this same card (owner decision 2026-07-16: relocated here from the
 * creator-detail pages' CreatorDigestToggleCard / CreatorInfoCard checkbox,
 * both removed). Sync between the bulk switch and the per-creator rows is
 * pure local state (no extra fetches, see the two callbacks below) so this
 * component's existing mount-fetch / toggle-PATCH contract is unchanged.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import {
  AlertsDigestCreatorList,
  type BulkDigestChange,
} from "./AlertsDigestCreatorList";
import {
  useDigestMutationGuard,
  DIGEST_PATCH_TIMEOUT_MS,
  DIGEST_RECONCILE_BACKOFF_MS,
  DIGEST_RECONCILE_READ_TIMEOUT_MS,
  reconcileWithBackoff,
} from "./useDigestMutationGuard";
import type { AlertsVariant } from "./useUnreadAlerts";

interface DigestCounts {
  enabledCount: number;
  totalCount: number;
}

/** Keep an aggregate count inside [0, totalCount] so a divergent row event
 *  (e.g. a stale-flag row click) can never make the caption read "X of Y"
 *  with X < 0 or X > Y. */
const clampCount = (n: number, total: number): number =>
  Math.max(0, Math.min(n, total));

interface AlertsDigestToggleProps {
  /** Which workspace's endpoints to call ("brand" | "community"). */
  variant: AlertsVariant;
}

export function AlertsDigestToggle({ variant }: AlertsDigestToggleProps) {
  const toast = useToast();
  const bulkUrl =
    variant === "brand"
      ? "/api/brand/alerts/digest"
      : "/api/community/alerts/digest";
  const [loaded, setLoaded] = useState(false);
  const [counts, setCounts] = useState<DigestCounts>({
    enabledCount: 0,
    totalCount: 0,
  });
  const [saving, setSaving] = useState(false);
  // True while a per-creator row PATCH is in flight (reported up from the
  // list) — freezes the bulk switch so a bulk set and a row set can't
  // interleave and leave the DB / rows / count disagreeing.
  const [rowBusy, setRowBusy] = useState(false);
  // Bumped after a successful bulk PATCH so the (possibly-expanded)
  // per-creator list below mirrors the new value onto every row it already
  // loaded — purely local, no second GET.
  const [bulkChange, setBulkChange] = useState<BulkDigestChange | null>(null);
  // Synchronous, ref-backed guard shared with the per-creator list: a
  // bulk-vs-row mutual-exclusion lock (the loser of a same-batch race no-ops)
  // and a mutation epoch that invalidates any list GET in flight when a
  // mutation lands. Parent-owned so both the bulk switch here and the rows
  // below coordinate through the SAME refs.
  const guard = useDigestMutationGuard();
  // Parent-owned reconciliation counter (round 6). Bumped on EITHER timeout —
  // the bulk PATCH here OR a per-creator row PATCH (reported up via
  // `onRequestReconcile`). Passed to the list below so the child's authoritative
  // list re-read and this component's counts re-read are ONE coherent operation
  // driven by a single signal — never the child synthesizing row values.
  const [reconcileSignal, setReconcileSignal] = useState(0);
  // True when the bounded-backoff counts re-read could not establish
  // authoritative state (every GET failed). Drives a retry affordance instead
  // of leaving confidently-stale counts on screen (round 6, finding 3).
  const [countsReconcileFailed, setCountsReconcileFailed] = useState(false);
  // Generation token so only the latest counts reconcile loop writes the
  // failed/converged outcome (a retry started while a prior loop is mid-flight
  // must not have the stale loop stomp its result).
  const countsReconcileGen = useRef(0);
  // A counts reconcile was requested (or yielded) while a mutation was still in
  // flight (round 7, directive A). The guard's settle subscription re-runs it
  // the instant every superseding mutation has settled, so a reconcile can never
  // apply stale counts over a still-committing PATCH.
  const countsReconcilePendingRef = useRef(false);
  // Ref to the latest `requestCountsReconcile` so the reconcile loop can re-arm
  // itself on a `yielded` outcome without a circular useCallback dependency.
  const requestCountsReconcileRef = useRef<() => void>(() => {});
  // Set on unmount so a reconcile backoff loop still sleeping between reads
  // stops immediately (its next `shouldYield` short-circuits) and the yield
  // re-arm is suppressed — no orphaned reconcile GET fires after the component
  // is gone (and, in tests, no read bleeds into the next test's fetch mock).
  const unmountedRef = useRef(false);
  // AbortController(s) of any reconcile GET(s) currently in flight. The unmount
  // cleanup aborts them so an in-flight reconcile read is cancelled the instant
  // the component leaves, rather than running up to DIGEST_RECONCILE_READ_TIMEOUT_MS
  // afterwards (closes the r7 "trailing no-op timers post-unmount" concern).
  const activeReconcileControllersRef = useRef<Set<AbortController>>(new Set());
  useEffect(() => {
    // MUST reset on EVERY setup: React Strict Mode's dev setup→cleanup→setup
    // cycle PRESERVES the ref, so without this reset the cleanup's `true` would
    // persist onto the still-mounted re-run and permanently disable reconcile.
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      // Cancel any in-flight reconcile GET immediately on unmount.
      for (const c of activeReconcileControllersRef.current) c.abort();
      activeReconcileControllersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(bulkUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((d: DigestCounts) => {
        if (cancelled) return;
        setCounts({
          enabledCount: d.enabledCount ?? 0,
          totalCount: d.totalCount ?? 0,
        });
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [bulkUrl]);

  // Run the bounded-backoff re-read of the authoritative aggregate counts after
  // an AMBIGUOUS PATCH (timeout) where blind-reverting the optimistic value could
  // lie if the write actually committed (finding 3). Aborting the browser fetch
  // does not cancel the server write, so a late commit can land after the first
  // re-read — the LAST successful read wins. Each read gets its OWN
  // AbortController timeout (round 7, directive D) so a reconcile GET that never
  // settles can't block the schedule forever. If every read fails, flag the
  // failure so a retry affordance shows. If a newer mutation supersedes us
  // (epoch advanced) we YIELD and re-arm — the re-run fires once that mutation
  // settles (directive A), so a yield never strands stale counts.
  //
  // Invariant: `runCountsReconcile` is only ever invoked when the guard is idle
  // (via `requestCountsReconcile`), so it never races a mutation that is still
  // dispatching.
  const runCountsReconcile = useCallback((): Promise<void> => {
    const gen = ++countsReconcileGen.current;
    const epochAtStart = guard.readEpoch();
    const shouldYield = () =>
      gen !== countsReconcileGen.current ||
      unmountedRef.current ||
      guard.readEpoch() !== epochAtStart;
    setCountsReconcileFailed(false);
    return reconcileWithBackoff(
      async () => {
        const controller = new AbortController();
        activeReconcileControllersRef.current.add(controller);
        const t = setTimeout(
          () => controller.abort(),
          DIGEST_RECONCILE_READ_TIMEOUT_MS,
        );
        try {
          const r = await fetch(bulkUrl, { signal: controller.signal });
          if (!r.ok) return false;
          const d = (await r.json()) as DigestCounts;
          if (shouldYield()) return false;
          setCounts({
            enabledCount: d.enabledCount ?? 0,
            totalCount: d.totalCount ?? 0,
          });
          return true;
        } catch {
          return false;
        } finally {
          clearTimeout(t);
          activeReconcileControllersRef.current.delete(controller);
        }
      },
      shouldYield,
      DIGEST_RECONCILE_BACKOFF_MS,
    ).then((outcome) => {
      if (gen !== countsReconcileGen.current) return;
      if (outcome === "failed") setCountsReconcileFailed(true);
      // Superseded by a newer mutation — re-arm; the settle subscription (or an
      // immediate idle re-check) runs it again once that mutation settles.
      else if (outcome === "yielded") requestCountsReconcileRef.current();
    });
  }, [bulkUrl, guard]);

  // Gate the counts reconcile on idle (round 7, directive A). If any mutation is
  // in flight, mark it pending; the guard's settle subscription re-runs it the
  // instant the last mutation releases. Only when the guard is idle do we start
  // the bounded-backoff read immediately.
  const requestCountsReconcile = useCallback(() => {
    if (unmountedRef.current) return;
    if (!guard.isIdle()) {
      countsReconcilePendingRef.current = true;
      return;
    }
    countsReconcilePendingRef.current = false;
    void runCountsReconcile();
  }, [guard, runCountsReconcile]);
  requestCountsReconcileRef.current = requestCountsReconcile;

  // Re-run a deferred counts reconcile the moment every superseding mutation has
  // settled (directive A). Nothing happens unless a reconcile was actually
  // pending, so ordinary successful mutations don't trigger a re-read.
  useEffect(() => {
    return guard.onSettle(() => {
      if (countsReconcilePendingRef.current) {
        countsReconcilePendingRef.current = false;
        requestCountsReconcile();
      }
    });
  }, [guard, requestCountsReconcile]);

  // Single coherent reconciliation entry point (round 6). Drives BOTH state
  // slices from one call: bumps the parent-owned signal so the per-creator list
  // re-reads its rows, and requests the aggregate counts re-read here. Invoked on
  // a bulk timeout, on a per-creator row timeout (via `onRequestReconcile` from
  // the list), and by the retry affordances. Both slices are idle-gated
  // (directive A): if a mutation is still in flight the reconcile defers until it
  // settles, never clobbering a still-committing PATCH.
  const reconcile = useCallback(() => {
    setReconcileSignal((s) => s + 1);
    requestCountsReconcile();
  }, [requestCountsReconcile]);

  const { enabledCount, totalCount } = counts;
  const allEnabled = totalCount > 0 && enabledCount === totalCount;
  const noneEnabled = enabledCount === 0;
  const mixed = totalCount > 0 && !allEnabled && !noneEnabled;

  const toggle = async (next: boolean) => {
    // Synchronously take the exclusive bulk lock BEFORE any network call. If a
    // per-creator row grabbed the lock earlier this batch, we no-op — the
    // effect-driven `rowBusy` disable can lag a render, so this ref is the real
    // guarantee that a bulk set and a row set never both dispatch.
    if (!guard.tryAcquireBulk()) return;
    // Optimistic — revert on failure so the switch never lies about state.
    // next ? totalCount : 0 is inherently within [0, totalCount].
    const prev = counts;
    const optimistic: DigestCounts = {
      enabledCount: next ? totalCount : 0,
      totalCount,
    };
    setCounts(optimistic);
    setSaving(true);
    // Bump the shared epoch at DISPATCH, exactly like a row mutation (round 7,
    // directive B — removes the old bulk-vs-row asymmetry). A counts reconcile
    // or per-creator list GET already in flight is invalidated the INSTANT the
    // bulk set is dispatched, not only when it commits, so a stale read started
    // before this click can never apply old counts over the optimistic value.
    guard.bumpEpoch();
    // Bound the PATCH: a stalled fetch that never settles would otherwise hold
    // the bulk lock (and the `saving` freeze) until reload (finding 3).
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      DIGEST_PATCH_TIMEOUT_MS,
    );
    try {
      const res = await fetch(bulkUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("save failed");
      toast.success(
        next ? "Daily digest on for all creators" : "Daily digest off for all creators",
      );
      // Completion bump (round 7, directive B — symmetry with the row path): a
      // list GET / counts reconcile that STARTED after the dispatch bump
      // snapshots the post-dispatch epoch, so only a completion bump marks it
      // stale.
      guard.bumpEpoch();
      // Reassert the authoritative post-bulk counts (round 7, directive C). A
      // concurrent reconcile read may have applied stale counts while this PATCH
      // was in flight; the committed bulk value wins. (`optimistic` IS the
      // authoritative post-bulk aggregate: every creator set to `next`.) If a
      // reconcile is still pending it re-runs after this mutation settles
      // (directive A) and reads the same truth.
      setCounts(optimistic);
      setBulkChange((prevChange) => ({
        value: next,
        version: (prevChange?.version ?? 0) + 1,
      }));
    } catch {
      if (controller.signal.aborted) {
        // Timeout — an AMBIGUOUS write: the bulk PATCH may or may not have
        // committed. Do NOT blind-revert the optimistic counts (that would lie
        // if it DID commit). Reconcile BOTH slices — the aggregate counts here
        // AND the already-loaded per-creator rows (finding 2: refreshing counts
        // alone left every loaded row stale). The epoch bump invalidates any
        // list GET already in flight; `reconcile()` then re-reads both with a
        // bounded backoff so a late server commit is still picked up (finding 3).
        guard.bumpEpoch();
        reconcile();
        toast.error("Digest update timed out — refreshing");
      } else {
        setCounts(prev);
        // The rollback is itself a state change a stale GET must not undo
        // (symmetry with the row path — directive B).
        guard.bumpEpoch();
        toast.error("Could not update the digest setting");
      }
    } finally {
      clearTimeout(timer);
      setSaving(false);
      // Releasing to idle fires the guard's settle subscription, which re-runs
      // any reconcile that was deferred because this mutation was in flight.
      guard.releaseBulk();
    }
  };

  // A per-creator row changed in the list below — adjust the aggregate count
  // locally (no GET) so the mixed caption never goes stale.
  const handleCreatorChanged = (wasEnabled: boolean, isEnabled: boolean) => {
    if (wasEnabled === isEnabled) return;
    setCounts((c) => ({
      ...c,
      // Clamp so the aggregate can never leave [0, totalCount] even if a row
      // reports a transition from a stale base value.
      enabledCount: clampCount(
        c.enabledCount + (isEnabled ? 1 : -1),
        c.totalCount,
      ),
    }));
  };

  // Stable identity so the list's busy-reporting effect doesn't re-fire every
  // render.
  const handleBusyChange = useCallback((busy: boolean) => {
    setRowBusy(busy);
  }, []);

  if (!loaded) return null;

  return (
    <GlassCard>
      <div className="mb-2 flex items-center gap-3 border-b border-themed pb-4">
        <MessageSquare className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">Daily Discord digest</h2>
      </div>
      <Toggle
        checked={allEnabled}
        onChange={toggle}
        // Frozen while a per-creator row PATCH runs (rowBusy) so a bulk set and
        // a row set can't interleave into a divergent state.
        disabled={saving || rowBusy}
        testId="alerts-digest-toggle"
        label="Daily Discord digest"
        description="A morning rundown (views, videos, to-dos, roadmap) sent to this creator's Discord channel each day."
      />
      {mixed && (
        <p className="mt-2 text-xs text-themed-dim" data-testid="alerts-digest-mixed">
          On for {enabledCount} of {totalCount} creators. Turning this on
          applies it to everyone; turning it off applies to everyone too.
        </p>
      )}
      {countsReconcileFailed && (
        <p
          className="mt-2 flex items-center gap-2 text-xs text-red-500"
          data-testid="alerts-digest-counts-error"
        >
          Couldn&apos;t confirm the latest digest state.
          <button
            type="button"
            onClick={reconcile}
            className="font-medium text-[var(--color-primary)] hover:underline"
            data-testid="alerts-digest-counts-retry"
          >
            Retry
          </button>
        </p>
      )}
      <AlertsDigestCreatorList
        variant={variant}
        bulkChange={bulkChange}
        onCreatorChanged={handleCreatorChanged}
        bulkSaving={saving}
        onBusyChange={handleBusyChange}
        guard={guard}
        reconcileSignal={reconcileSignal}
        onRequestReconcile={reconcile}
      />
    </GlassCard>
  );
}
