"use client";

/**
 * AlertsDigestCreatorList — the per-creator manager for the "Daily Discord
 * digest" bulk control (AlertsDigestToggle), collapsed by default under a
 * "Manage per creator" affordance inside that same card. Replaces the
 * per-creator digest controls that used to live on the creator-detail pages
 * (CreatorDigestToggleCard / CreatorInfoCard's digest checkbox — both
 * removed, owner decision 2026-07-16).
 *
 * Backed by:
 *  - GET   /api/brand/alerts/digest/creators (org-kind-agnostic, list)
 *  - PATCH /api/brand/creators/[id]/digest (per-creator; reused unchanged
 *    from the removed CreatorDigestToggleCard — org-kind-agnostic via
 *    requireBrandSession, IDOR-safe, see that route's docblock)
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
 * Each row also carries a "Send test" action — the successor to the old
 * CreatorDigestToggleCard's "Send test digest now" button (removed with that
 * card, round 1). Same gating as the old card (enabled AND Discord ready:
 * connected + channel mapped) and the same endpoint,
 * POST /api/brand/creators/[id]/digest/test — never the bulk route, and it
 * never touches `discordDigestEnabled` (success/failure is reported via toast
 * only, the toggle state is untouched either way).
 */
import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";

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
  bulkChange: BulkDigestChange | null;
  onCreatorChanged: (wasEnabled: boolean, isEnabled: boolean) => void;
}

const REASON_MSG: Record<string, string> = {
  not_connected: "Connect Discord in Settings → Messaging first.",
  no_channel: "Map a Discord channel for this creator first.",
  send_failed: "Discord didn't accept the message — check the connection.",
};

export function AlertsDigestCreatorList({
  bulkChange,
  onCreatorChanged,
}: AlertsDigestCreatorListProps) {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [creators, setCreators] = useState<CreatorDigestRow[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setLoaded(false);
    setLoadError(false);
    fetch("/api/brand/alerts/digest/creators")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((d: { creators: CreatorDigestRow[] }) => {
        if (cancelled) return;
        setCreators(d.creators ?? []);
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
  }, [expanded]);

  // The bulk toggle changed elsewhere on the page — mirror it onto every row
  // we've already loaded (no extra GET; the bulk PATCH already committed
  // server-side). A row list that hasn't loaded yet gets the fresh value on
  // its next expand-triggered fetch anyway.
  useEffect(() => {
    if (!bulkChange) return;
    setCreators((cs) =>
      cs.map((c) => ({ ...c, discordDigestEnabled: bulkChange.value })),
    );
    // Only the version should re-trigger this — `bulkChange.value` alone
    // repeating (on, off, on) must still re-apply.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bulkChange?.version]);

  const toggleCreator = async (row: CreatorDigestRow, next: boolean) => {
    const prevCreators = creators;
    const wasEnabled = row.discordDigestEnabled;
    setCreators((cs) =>
      cs.map((c) =>
        c.id === row.id ? { ...c, discordDigestEnabled: next } : c,
      ),
    );
    setSavingId(row.id);
    try {
      const res = await fetch(`/api/brand/creators/${row.id}/digest`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
      });
      if (!res.ok) throw new Error("save failed");
      onCreatorChanged(wasEnabled, next);
    } catch {
      setCreators(prevCreators);
      toast.error("Could not update the digest setting");
    } finally {
      setSavingId(null);
    }
  };

  const sendTest = async (row: CreatorDigestRow) => {
    setTestingId(row.id);
    try {
      const res = await fetch(`/api/brand/creators/${row.id}/digest/test`, {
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
      setTestingId(null);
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
                        disabled={testingId === c.id}
                        className="text-xs font-medium text-[var(--color-primary)] hover:underline disabled:opacity-50"
                        data-testid={`alerts-digest-test-${c.id}`}
                      >
                        {testingId === c.id ? "Sending…" : "Send test"}
                      </button>
                    )}
                    <Toggle
                      checked={c.discordDigestEnabled}
                      onChange={(next) => toggleCreator(c, next)}
                      disabled={savingId === c.id || !canSend}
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
