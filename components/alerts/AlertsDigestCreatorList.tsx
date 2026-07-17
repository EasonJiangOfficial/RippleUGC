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
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import {
  useDigestMutationGuard,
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
  // Per-row in-flight sets — never scalar (a scalar id lets a second row's
  // action clear/re-enable the first row's pending state).
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set());
  // Which bulkChange version has actually been MIRRORED onto row state. Rows
  // stay frozen until this catches up to the latest version, closing the
  // render gap between `saving` clearing and the mirror effect running.
  const [appliedBulkVersion, setAppliedBulkVersion] = useState(0);

  // Synchronous mirrors of in-flight state, read inside the async list-GET
  // resolve (a closure can't see the latest state, and the GET must know
  // whether a mutation is running RIGHT NOW).
  const savingIdsRef = useRef<Set<string>>(savingIds);
  const bulkSavingRef = useRef(bulkSaving);
  bulkSavingRef.current = bulkSaving;
  // Latest bulk change, readable inside the async list-GET resolve. When a slow
  // FIRST-load GET carries pre-bulk flags and there are no prior rows to
  // preserve, we apply this bulk value to the freshly-installed rows instead of
  // showing the stale flags (a row set is impossible before the list ever
  // loads, so the only mutation that can race a first GET is a bulk set).
  const bulkChangeRef = useRef(bulkChange);
  bulkChangeRef.current = bulkChange;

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
        const bulk = bulkChangeRef.current;
        setCreators((prev) => {
          // Nothing mutated since the request started — the payload wins.
          if (!mutatedSinceStart) return fresh;
          // A mutation landed while the GET was in flight AND we already hold
          // rows: those rows reflect the mutation (optimistically or committed),
          // so keep them rather than clobbering with the stale payload.
          if (prev.length > 0) return prev;
          // A mutation landed but there are no prior rows to preserve (a slow
          // first-load GET). Only a bulk set can race a first GET, so apply its
          // value to the fresh rows instead of installing pre-bulk flags.
          return bulk
            ? fresh.map((c) => ({ ...c, discordDigestEnabled: bulk.value }))
            : fresh;
        });
        // If we just applied a bulk value to freshly-loaded rows, record the
        // version so the row-freeze (`bulkPending`) can release. (Idempotent
        // when the mirror effect already applied it for the prev.length>0 path.)
        if (mutatedSinceStart && bulk) setAppliedBulkVersion(bulk.version);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(true);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, apiBase, guard]);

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
    // Guard against a duplicate invocation while this row is already saving,
    // and against a bulk set in flight / not-yet-mirrored (serialize bulk vs
    // row).
    if (savingIds.has(row.id) || bulkPending) return;
    const canSend = row.discord.connected && row.discord.channelMapped;
    // Turning a row OFF is always allowed; ENABLING requires Discord readiness
    // (an enabled-but-unready row must still be turn-off-able — F2).
    if (next && !canSend) return;
    // Take the shared row lock synchronously before any network call. Fails
    // only if a bulk set holds it (concurrent DIFFERENT rows both succeed —
    // per-row isolation, F4). The loser no-ops; this ref beats the
    // effect-delayed `bulkPending`/`rowBusy` disables in a same-batch race.
    if (!guard.tryAcquire("row")) return;

    const wasEnabled = row.discordDigestEnabled;
    setCreators((cs) =>
      cs.map((c) =>
        c.id === row.id ? { ...c, discordDigestEnabled: next } : c,
      ),
    );
    // Mutation applied — invalidate any list GET in flight so it can't restore
    // the pre-toggle flag.
    guard.bumpEpoch();
    setSavingIds((s) => {
      const n = new Set(s).add(row.id);
      savingIdsRef.current = n;
      return n;
    });
    try {
      const res = await fetch(`${apiBase}/creators/${row.id}/digest`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
      });
      if (!res.ok) throw new Error("save failed");
      onCreatorChanged(wasEnabled, next);
      // Bump again on COMPLETION (not only at dispatch above): a list GET that
      // STARTED after the optimistic dispatch bump — e.g. a collapse/re-expand
      // mid-PATCH — snapshots the post-dispatch epoch, so only a completion bump
      // marks it stale and stops the slow GET restoring the pre-toggle flag.
      guard.bumpEpoch();
    } catch {
      // Roll back ONLY this row — never a whole-array snapshot, which could
      // erase a concurrent sibling row's committed change (F4).
      setCreators((cs) =>
        cs.map((c) =>
          c.id === row.id ? { ...c, discordDigestEnabled: wasEnabled } : c,
        ),
      );
      // The rollback is itself a state change a stale GET must not undo.
      guard.bumpEpoch();
      toast.error("Could not update the digest setting");
    } finally {
      setSavingIds((s) => {
        const n = new Set(s);
        n.delete(row.id);
        savingIdsRef.current = n;
        return n;
      });
      guard.release("row");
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
            <p className="text-xs text-red-500">Could not load creators.</p>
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
