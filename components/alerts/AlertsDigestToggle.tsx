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
import { useCallback, useEffect, useState } from "react";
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

  // Re-read the authoritative aggregate counts from the server. Used after an
  // AMBIGUOUS bulk PATCH (timeout) where blind-reverting the optimistic value
  // could lie if the write actually committed (finding 3).
  const refetchCounts = useCallback(async () => {
    try {
      const r = await fetch(bulkUrl);
      if (!r.ok) return;
      const d = (await r.json()) as DigestCounts;
      setCounts({
        enabledCount: d.enabledCount ?? 0,
        totalCount: d.totalCount ?? 0,
      });
    } catch {
      // Nothing better to do — leave the optimistic counts in place.
    }
  }, [bulkUrl]);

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
    setCounts({ enabledCount: next ? totalCount : 0, totalCount });
    setSaving(true);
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
      // Mutation applied — invalidate any per-creator list GET currently in
      // flight (it may carry pre-bulk flags), THEN mirror the new value onto
      // already-loaded rows.
      guard.bumpEpoch();
      setBulkChange((prevChange) => ({
        value: next,
        version: (prevChange?.version ?? 0) + 1,
      }));
    } catch {
      if (controller.signal.aborted) {
        // Timeout — an AMBIGUOUS write: the bulk PATCH may or may not have
        // committed. Do NOT blind-revert the optimistic counts (that would lie
        // if it DID commit). Re-fetch authoritative counts and let the server
        // decide. The epoch bump invalidates any list GET already in flight.
        guard.bumpEpoch();
        void refetchCounts();
        toast.error("Digest update timed out — refreshing");
      } else {
        setCounts(prev);
        toast.error("Could not update the digest setting");
      }
    } finally {
      clearTimeout(timer);
      setSaving(false);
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
      <AlertsDigestCreatorList
        variant={variant}
        bulkChange={bulkChange}
        onCreatorChanged={handleCreatorChanged}
        bulkSaving={saving}
        onBusyChange={handleBusyChange}
        guard={guard}
      />
    </GlassCard>
  );
}
