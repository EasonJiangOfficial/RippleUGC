"use client";

/**
 * AlertsDigestCreatorList — the per-creator manager for the "Daily Discord
 * digest" bulk control (AlertsDigestToggle), collapsed by default under a
 * "Manage per creator" affordance inside that same card. Replaces the
 * per-creator digest controls that used to live on the creator-detail pages
 * (CreatorDigestToggleCard / CreatorInfoCard's digest checkbox — both
 * removed, owner decision 2026-07-16).
 *
 * WORKSPACE-AWARE endpoints (`variant`): the brand Alerts page and the
 * community Alerts page mount this same component, but a DUAL brand+community
 * leader must act on the org whose surface they're on. The brand-workspace
 * endpoints (`requireBrandSession`) resolve the caller's BRAND-preferred org,
 * so a community leader who is also on a brand team would otherwise list +
 * mutate their BRAND creators from /community/alerts. `variant` selects the
 * community sibling routes (guarded by `requireCommunityLeader`) instead:
 *  - GET   /api/{brand|community}/alerts/digest/creators (list)
 *  - PATCH /api/{brand|community}/creators/[id]/digest (per-creator toggle)
 *  - POST  /api/{brand|community}/creators/[id]/digest/test (test send)
 * The client NEVER sends an org id — the resolved workspace determines it
 * server-side.
 *
 * Sync with the sibling bulk toggle is PURELY local state, no extra network
 * round trips:
 *  - a bulk change (parent AlertsDigestToggle) bumps `bulkChange`, which we
 *    mirror onto every already-loaded row;
 *  - a row change here calls `onCreatorChanged(wasEnabled, isEnabled)` so the
 *    parent can adjust its aggregate "on for X of Y" count directly, instead
 *    of re-fetching counts (which would also disturb its own PATCH-then-toast
 *    test contract — see AlertsDigestToggle.tsx).
 *
 * Concurrency: per-row in-flight Sets (`savingIds`, `testingIds`) — NOT scalar
 * ids — so overlapping actions on DIFFERENT rows never re-enable or clear each
 * other's pending state, and a failed row's rollback restores ONLY that row
 * (never a whole-array snapshot that could erase a concurrent sibling's
 * success). Row toggles are frozen while a bulk set is in flight (`bulkSaving`)
 * and the parent freezes the bulk switch while any row is saving (via
 * `onBusyChange`), so the DB, the rows and the aggregate count can't diverge.
 *
 * Each row also carries a "Send test" action — the successor to the old
 * CreatorDigestToggleCard's "Send test digest now" button (removed with that
 * card, round 1). Same gating as the old card (enabled AND Discord ready:
 * connected + channel mapped); it never touches `discordDigestEnabled`
 * (success/failure is reported via toast only, the toggle state is untouched
 * either way).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import {
  useDigestMutationGuard,
  DIGEST_PATCH_TIMEOUT_MS,
  DIGEST_RECONCILE_BACKOFF_MS,
  DIGEST_RECONCILE_READ_TIMEOUT_MS,
  reconcileWithBackoff,
  type DigestMutationGuard,
} from "./useDigestMutationGuard";
import type { AlertsVariant } from "./useUnreadAlerts";

interface DiscordStatus {
  connected: boolean;
  channelMapped: boolean;
}

interface CreatorDigestRow {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  discordDigestEnabled: boolean;
  discord: DiscordStatus;
}

export interface BulkDigestChange {
  value: boolean;
  /** Monotonic — bump on every bulk change so effects keyed to it re-fire
   *  even when `value` repeats (e.g. on, off, on). */
  version: number;
}

interface AlertsDigestCreatorListProps {
  /** Which workspace's endpoints to call ("brand" | "community"). */
  variant: AlertsVariant;
  bulkChange: BulkDigestChange | null;
  onCreatorChanged: (wasEnabled: boolean, isEnabled: boolean) => void;
  /** True while the parent bulk toggle's PATCH is in flight — row toggles are
   *  frozen so a bulk set and a row set can't interleave. */
  bulkSaving?: boolean;
  /** Reports whether any per-row mutation is in flight, so the parent can
   *  freeze the bulk switch for the duration (the inverse serialization). */
  onBusyChange?: (busy: boolean) => void;
  /** Parent-owned mutation guard (bulk/row lock + list-GET epoch). When the
   *  parent (AlertsDigestToggle) provides it, bulk and row mutations share the
   *  SAME refs. Standalone mounts fall back to an internal one. */
  guard?: DigestMutationGuard;
  /** Parent-owned reconciliation counter (round 6). When it changes, the list
   *  re-reads authoritative row state with a bounded backoff — one coherent
   *  operation with the parent's counts re-read. Standalone mounts drive this
   *  from an internal counter instead. */
  reconcileSignal?: number;
  /** Called on a per-creator row timeout so the PARENT orchestrates the coherent
   *  reconciliation (bump the shared signal + re-read aggregate counts), rather
   *  than the list reconciling its rows in isolation and leaving counts stale
   *  (finding 1). Absent on standalone mounts, which reconcile locally. */
  onRequestReconcile?: () => void;
}

const REASON_MSG: Record<string, string> = {
  not_connected: "Connect Discord in Settings → Messaging first.",
  no_channel: "Map a Discord channel for this creator first.",
  send_failed: "Discord didn't accept the message — check the connection.",
};

export function AlertsDigestCreatorList({
  variant,
  bulkChange,
  onCreatorChanged,
  bulkSaving = false,
  onBusyChange,
  guard: guardProp,
  reconcileSignal,
  onRequestReconcile,
}: AlertsDigestCreatorListProps) {
  const toast = useToast();
  // Fall back to an internally-owned guard when mounted without a parent
  // (standalone tests / any future standalone use). The hook is called
  // unconditionally; the stable parent guard wins when provided.
  const localGuard = useDigestMutationGuard();
  const guard = guardProp ?? localGuard;
  const apiBase = variant === "brand" ? "/api/brand" : "/api/community";
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [creators, setCreators] = useState<CreatorDigestRow[]>([]);
  // Bumped to force an authoritative list re-fetch: after a stale first-load
  // payload is discarded (epoch mismatch, no prior rows — finding 2) and after
  // an AMBIGUOUS row-PATCH timeout (finding 3), where the DB truth must be
  // re-read rather than synthesized or blind-rolled-back.
  const [reloadKey, setReloadKey] = useState(0);
  const reloadList = useCallback(() => setReloadKey((k) => k + 1), []);
  // Per-row in-flight sets — never scalar (a scalar id lets a second row's
  // action clear/re-enable the first row's pending state).
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set());
  // Which bulkChange version has actually been MIRRORED onto row state. Rows
  // stay frozen until this catches up to the latest version, closing the
  // render gap between `saving` clearing and the mirror effect running.
  const [appliedBulkVersion, setAppliedBulkVersion] = useState(0);
  // Standalone reconciliation counter — used only when there is no parent to
  // orchestrate (no `onRequestReconcile`). Parented mounts react to the
  // parent-owned `reconcileSignal` prop instead, so the child list re-read and
  // the parent counts re-read are one coherent operation (round 6).
  const [localReconcileSignal, setLocalReconcileSignal] = useState(0);
  const reconcileTrigger = onRequestReconcile
    ? reconcileSignal ?? 0
    : localReconcileSignal;
  // True when the bounded-backoff list re-read couldn't establish authoritative
  // row state (every GET failed). Surfaces a retry affordance rather than
  // leaving confidently-stale rows (round 6, finding 3).
  const [reconcileFailed, setReconcileFailed] = useState(false);
  // Fire the coherent reconciliation. Parented → ask the parent (which bumps
  // the shared signal AND re-reads counts). Standalone → bump the local signal
  // (list-only reconcile; there are no aggregate counts to reconcile).
  const triggerReconcile = useCallback(() => {
    if (onRequestReconcile) onRequestReconcile();
    else setLocalReconcileSignal((n) => n + 1);
  }, [onRequestReconcile]);

  // Synchronous mirrors of in-flight state, read inside the async list-GET
  // resolve (a closure can't see the latest state, and the GET must know
  // whether a mutation is running RIGHT NOW).
  const savingIdsRef = useRef<Set<string>>(savingIds);
  const bulkSavingRef = useRef(bulkSaving);
  bulkSavingRef.current = bulkSaving;
  // Committed row count, read synchronously inside the async list-GET resolve
  // to decide "prior rows to preserve?" without depending on a stale closure.
  // Distinguishes the first-load race (empty → discard + authoritative retry,
  // finding 2) from the already-loaded race (keep the mutated rows).
  const creatorsRef = useRef<CreatorDigestRow[]>(creators);
  useEffect(() => {
    creatorsRef.current = creators;
  }, [creators]);
  // Read `expanded` inside the reconcile effect without making it a trigger:
  // only a genuine `reconcileTrigger` change should start a backoff re-read,
  // never an expand/collapse toggle.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  // Last reconcile-trigger value we actually acted on. Guards the effect so it
  // no-ops on mount and on a StrictMode double-invoke (trigger unchanged), and
  // fires ONLY when the parent (or local) counter genuinely advances.
  const lastReconcileTrigger = useRef(reconcileTrigger);
  // Generation token so only the latest rows-reconcile loop writes its outcome.
  const rowsReconcileGen = useRef(0);
  // A rows reconcile was requested (or yielded) while a mutation was still in
  // flight (round 7, directive A). The guard's settle subscription re-runs it
  // the instant every superseding mutation settles, so a reconcile GET carrying
  // a concurrently-saving sibling's OLD value can never clobber the committed
  // row (codex finding 1).
  const rowsReconcilePendingRef = useRef(false);
  // Ref to the latest `requestRowsReconcile` so the reconcile loop can re-arm
  // itself on a `yielded` outcome without a circular useCallback dependency.
  const requestRowsReconcileRef = useRef<() => void>(() => {});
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

  // Row controls freeze while a bulk set is in flight AND until its successful
  // value has been mirrored onto row state (version applied). Both the toggle
  // handler and the `disabled` prop read this so they can't disagree.
  const bulkPending =
    bulkSaving ||
    (bulkChange != null && bulkChange.version !== appliedBulkVersion);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    // Snapshot the mutation epoch when the request STARTS. If it advances
    // before we resolve, a bulk/row mutation landed and this payload may carry
    // pre-mutation flags — discard it rather than clobber the mutated rows.
    const epochAtStart = guard.readEpoch();
    setLoaded(false);
    setLoadError(false);
    fetch(`${apiBase}/alerts/digest/creators`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((d: { creators: CreatorDigestRow[] }) => {
        if (cancelled) return;
        const fresh = d.creators ?? [];
        const mutatedSinceStart =
          epochAtStart !== guard.readEpoch() ||
          savingIdsRef.current.size > 0 ||
          bulkSavingRef.current;

        if (!mutatedSinceStart) {
          // Nothing mutated since the request started — the payload wins.
          setCreators(fresh);
          setLoaded(true);
          return;
        }

        // A mutation landed while the GET was in flight AND we already hold
        // rows: those rows reflect the mutation (optimistically or committed),
        // so keep them rather than clobbering with the stale payload.
        if (creatorsRef.current.length > 0) {
          setLoaded(true);
          return;
        }

        // A mutation landed but there are NO prior rows to preserve (a slow
        // first-load GET). The payload is NOT authoritatively reconcilable:
        // some rows may pre-date the mutation while others were never touched
        // by it — a creator added (default OFF) after a bulk ON, or a row
        // another admin turned OFF before the GET read it. Synthesizing every
        // flag from `bulkChange` would force those untouched rows ON while the
        // DB holds OFF (finding 2). Discard the payload and re-fetch
        // authoritative list state instead; the row freeze is released
        // independently by the bulk mirror effect, so `bulkPending` is not
        // stuck waiting on this GET. Leave `loaded` false so the list keeps
        // showing "Loading…" (no flash of stale/empty state) until the
        // authoritative re-fetch resolves.
        reloadList();
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, apiBase, guard, reloadKey, reloadList]);

  // Run the bounded-backoff re-read of the loaded rows (round 6). Aborting the
  // browser fetch does NOT cancel the server write, so the first re-read can race
  // a late commit; we re-read on a bounded schedule and let the LAST successful
  // read win (finding 3). Each read gets its OWN AbortController timeout (round 7,
  // directive D) so a reconcile GET that never settles can't block the schedule.
  // If a NEWER mutation lands (epoch advances) we YIELD and re-arm — the re-run
  // fires once that mutation settles (directive A), so a reconcile can never
  // clobber a concurrently-saving sibling's committed value (codex finding 1).
  //
  // Invariant: `runRowsReconcile` is only ever invoked when the guard is idle
  // (via `requestRowsReconcile`), so it never races a mutation still dispatching.
  const runRowsReconcile = useCallback((): Promise<void> => {
    const gen = ++rowsReconcileGen.current;
    const epochAtStart = guard.readEpoch();
    const shouldYield = () =>
      gen !== rowsReconcileGen.current ||
      unmountedRef.current ||
      guard.readEpoch() !== epochAtStart;
    setReconcileFailed(false);
    return reconcileWithBackoff(
      async () => {
        const controller = new AbortController();
        activeReconcileControllersRef.current.add(controller);
        const t = setTimeout(
          () => controller.abort(),
          DIGEST_RECONCILE_READ_TIMEOUT_MS,
        );
        try {
          const r = await fetch(`${apiBase}/alerts/digest/creators`, {
            signal: controller.signal,
          });
          if (!r.ok) return false;
          const d = (await r.json()) as { creators?: CreatorDigestRow[] };
          if (shouldYield()) return false;
          setCreators(d.creators ?? []);
          setLoaded(true);
          setLoadError(false);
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
      if (gen !== rowsReconcileGen.current) return;
      if (outcome === "failed") setReconcileFailed(true);
      else if (outcome === "yielded") requestRowsReconcileRef.current();
    });
  }, [apiBase, guard]);

  // Gate the rows reconcile on idle (round 7, directive A). Collapsed → drop (the
  // next expand fetches fresh state anyway). A mutation in flight → defer; the
  // guard's settle subscription re-runs it the instant the last mutation
  // releases. Only when idle AND expanded do we start the bounded-backoff read.
  const requestRowsReconcile = useCallback(() => {
    if (unmountedRef.current) return;
    if (!expandedRef.current) {
      rowsReconcilePendingRef.current = false;
      return;
    }
    if (!guard.isIdle()) {
      rowsReconcilePendingRef.current = true;
      return;
    }
    rowsReconcilePendingRef.current = false;
    void runRowsReconcile();
  }, [guard, runRowsReconcile]);
  requestRowsReconcileRef.current = requestRowsReconcile;

  // A reconcile is WANTED when `reconcileTrigger` genuinely advances — a
  // bulk/row timeout, or a retry — so an expand/collapse never re-triggers it.
  // The actual re-read is idle-gated by `requestRowsReconcile`.
  useEffect(() => {
    if (reconcileTrigger === lastReconcileTrigger.current) return;
    lastReconcileTrigger.current = reconcileTrigger;
    requestRowsReconcile();
  }, [reconcileTrigger, requestRowsReconcile]);

  // Re-run a deferred rows reconcile the moment every superseding mutation has
  // settled (directive A). No-ops unless a reconcile was actually pending.
  useEffect(() => {
    return guard.onSettle(() => {
      if (rowsReconcilePendingRef.current) {
        rowsReconcilePendingRef.current = false;
        requestRowsReconcile();
      }
    });
  }, [guard, requestRowsReconcile]);

  // Tell the parent whether any row mutation is in flight so it can freeze the
  // bulk switch while a per-row PATCH runs (the inverse of `bulkSaving`).
  useEffect(() => {
    onBusyChange?.(savingIds.size > 0);
  }, [savingIds, onBusyChange]);

  // The bulk toggle changed elsewhere on the page — mirror it onto every row
  // we've already loaded (no extra GET; the bulk PATCH already committed
  // server-side). A row list that hasn't loaded yet gets the fresh value on
  // its next expand-triggered fetch anyway.
  useEffect(() => {
    if (!bulkChange) return;
    setCreators((cs) =>
      cs.map((c) => ({ ...c, discordDigestEnabled: bulkChange.value })),
    );
    // Record that this bulk version is now reflected in row state so
    // `bulkPending` can release the row freeze.
    setAppliedBulkVersion(bulkChange.version);
    // Only the version should re-trigger this — `bulkChange.value` alone
    // repeating (on, off, on) must still re-apply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bulkChange?.version]);

  const toggleCreator = async (row: CreatorDigestRow, next: boolean) => {
    // Serialize against a bulk set in flight / not-yet-mirrored (the `savingIds`
    // state read is intentionally NOT the duplicate guard — in a same-batch
    // double click both closures see the stale, empty Set. The ID-aware row
    // lock below is the real exclusion).
    if (bulkPending) return;
    const canSend = row.discord.connected && row.discord.channelMapped;
    // Turning a row OFF is always allowed; ENABLING requires Discord readiness
    // (an enabled-but-unready row must still be turn-off-able — F2).
    if (next && !canSend) return;
    // Take the shared row lock synchronously before any network call. Fails if
    // a bulk set holds it OR this exact row is already mutating — so two clicks
    // on the SAME row in one batch resolve to one PATCH (finding 1), while two
    // DIFFERENT rows still mutate concurrently (F4). The loser no-ops; this ref
    // beats the effect-delayed `bulkPending`/`rowBusy` disables in a same-batch
    // race.
    if (!guard.tryAcquireRow(row.id)) return;

    const wasEnabled = row.discordDigestEnabled;
    // Update the synchronous in-flight mirror BEFORE `setSavingIds` — a list-GET
    // resolve reads `savingIdsRef.current`, and exclusion must never depend on a
    // state-updater closure React runs later (finding 1).
    const nextSaving = new Set(savingIdsRef.current);
    nextSaving.add(row.id);
    savingIdsRef.current = nextSaving;
    setSavingIds(nextSaving);
    setCreators((cs) =>
      cs.map((c) =>
        c.id === row.id ? { ...c, discordDigestEnabled: next } : c,
      ),
    );
    // Mutation applied — invalidate any list GET in flight so it can't restore
    // the pre-toggle flag.
    guard.bumpEpoch();
    // Bound the PATCH: a stalled fetch that never settles would otherwise hold
    // the row lock + saving state until reload (finding 3).
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      DIGEST_PATCH_TIMEOUT_MS,
    );
    try {
      const res = await fetch(`${apiBase}/creators/${row.id}/digest`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("save failed");
      onCreatorChanged(wasEnabled, next);
      // Bump again on COMPLETION (not only at dispatch above): a list GET that
      // STARTED after the optimistic dispatch bump — e.g. a collapse/re-expand
      // mid-PATCH — snapshots the post-dispatch epoch, so only a completion bump
      // marks it stale and stops the slow GET restoring the pre-toggle flag.
      guard.bumpEpoch();
    } catch {
      if (controller.signal.aborted) {
        // Timeout — an AMBIGUOUS write: the PATCH may or may not have committed.
        // Do NOT blind-rollback the optimistic flag (that would lie if it DID
        // commit). Reconcile authoritative state — the row's own value AND (via
        // the parent) the aggregate counts, which a row-only reload used to
        // leave stale (finding 1). The epoch bump invalidates any list GET
        // already in flight; `triggerReconcile()` then re-reads with a bounded
        // backoff so a late server commit is still picked up (finding 3). The
        // row lock is released in the `finally` below BEFORE the backoff runs —
        // reconciliation never holds the lock.
        guard.bumpEpoch();
        triggerReconcile();
        toast.error("Digest update timed out — refreshing");
      } else {
        // A definite failure (non-OK response or network error) — roll back
        // ONLY this row, never a whole-array snapshot which could erase a
        // concurrent sibling row's committed change (F4).
        setCreators((cs) =>
          cs.map((c) =>
            c.id === row.id ? { ...c, discordDigestEnabled: wasEnabled } : c,
          ),
        );
        // The rollback is itself a state change a stale GET must not undo.
        guard.bumpEpoch();
        toast.error("Could not update the digest setting");
      }
    } finally {
      clearTimeout(timer);
      const clearedSaving = new Set(savingIdsRef.current);
      clearedSaving.delete(row.id);
      savingIdsRef.current = clearedSaving;
      setSavingIds(clearedSaving);
      guard.releaseRow(row.id);
    }
  };

  const sendTest = async (row: CreatorDigestRow) => {
    if (testingIds.has(row.id)) return; // no double-send while pending (F3)
    setTestingIds((s) => new Set(s).add(row.id));
    try {
      const res = await fetch(`${apiBase}/creators/${row.id}/digest/test`, {
        method: "POST",
      });
      const d = (await res.json().catch(() => ({}))) as { reason?: string };
      if (res.ok) {
        toast.success("Test digest sent");
      } else {
        toast.error(
          d.reason ? REASON_MSG[d.reason] ?? "Could not send test" : "Could not send test",
        );
      }
    } catch {
      toast.error("Could not send test");
    } finally {
      setTestingIds((s) => {
        const n = new Set(s);
        n.delete(row.id);
        return n;
      });
    }
  };

  return (
    <div className="mt-4 border-t border-themed pt-4">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1.5 text-xs font-medium text-[var(--color-primary)] hover:underline"
        data-testid="alerts-digest-manage-toggle"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" />
        )}
        {expanded ? "Hide per-creator list" : "Manage per creator"}
      </button>

      {expanded && (
        <div className="mt-3 space-y-1" data-testid="alerts-digest-creator-list">
          {!loaded && <p className="text-xs text-themed-dim">Loading…</p>}
          {loaded && loadError && (
            <p className="text-xs text-[var(--color-danger)]">Could not load creators.</p>
          )}
          {loaded && !loadError && reconcileFailed && (
            <p
              className="flex items-center gap-2 text-xs text-[var(--color-danger)]"
              data-testid="alerts-digest-reconcile-error"
            >
              Couldn&apos;t confirm the latest digest state.
              <button
                type="button"
                onClick={triggerReconcile}
                className="font-medium text-[var(--color-primary)] hover:underline"
                data-testid="alerts-digest-reconcile-retry"
              >
                Retry
              </button>
            </p>
          )}
          {loaded && !loadError && creators.length === 0 && (
            <p className="text-xs text-themed-dim">No creators yet.</p>
          )}
          {loaded &&
            !loadError &&
            creators.map((c) => {
              const canSend = c.discord.connected && c.discord.channelMapped;
              const displayName = c.name ?? c.email;
              return (
                <div
                  key={c.id}
                  data-testid={`alerts-digest-creator-row-${c.id}`}
                  className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {c.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={c.image}
                        alt={displayName}
                        className="h-6 w-6 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full surface-secondary text-[10px] font-bold text-themed-muted">
                        {displayName[0]?.toUpperCase() ?? "?"}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm text-themed">
                        {displayName}
                      </p>
                      {!canSend && (
                        <p
                          className="truncate text-xs text-themed-dim"
                          data-testid={`alerts-digest-no-channel-${c.id}`}
                        >
                          {c.discord.connected
                            ? "No Discord channel mapped"
                            : "Discord not connected"}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {c.discordDigestEnabled && canSend && (
                      <button
                        type="button"
                        onClick={() => sendTest(c)}
                        disabled={testingIds.has(c.id)}
                        className="text-xs font-medium text-[var(--color-primary)] hover:underline disabled:opacity-50"
                        data-testid={`alerts-digest-test-${c.id}`}
                      >
                        {testingIds.has(c.id) ? "Sending…" : "Send test"}
                      </button>
                    )}
                    <Toggle
                      checked={c.discordDigestEnabled}
                      onChange={(next) => toggleCreator(c, next)}
                      // Turning OFF is always allowed; only ENABLING an
                      // unready row is blocked (F2). Also frozen while this
                      // row saves or a bulk set is in flight / not-yet-mirrored.
                      disabled={
                        savingIds.has(c.id) ||
                        bulkPending ||
                        (!c.discordDigestEnabled && !canSend)
                      }
                      size="sm"
                      ariaLabel={`Daily Discord digest for ${displayName}`}
                      testId={`alerts-digest-creator-toggle-${c.id}`}
                    />
                  </div>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}
