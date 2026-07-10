"use client";

/**
 * AlertsDigestToggle — brand/community-WIDE "Daily Discord digest" bulk
 * control, living in the Discord section of the Alerts page (AlertsDiscordCard)
 * for BOTH variants. Backed by GET/PATCH /api/brand/alerts/digest, which is
 * org-kind-agnostic by design (see that route's docblock) — same endpoint for
 * brand and community.
 *
 * State display: ON if every creator in the org has the digest enabled, OFF
 * if none do. When it's MIXED (some on, some off — e.g. a creator was opted
 * out individually via the per-creator toggle on their detail page), the
 * switch itself renders in the OFF position but a caption discloses the
 * split ("On for X of Y creators") so the control never lies about state.
 * Toggling ALWAYS bulk-sets every creator to the new value — clicking from
 * mixed always moves to fully-on first (matches the switch's own
 * checked=false rendering while mixed).
 *
 * The per-creator override (CreatorDigestToggleCard) is untouched; this is
 * purely a bulk convenience sitting on top of the same column.
 */
import { useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";

interface DigestCounts {
  enabledCount: number;
  totalCount: number;
}

export function AlertsDigestToggle() {
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [counts, setCounts] = useState<DigestCounts>({
    enabledCount: 0,
    totalCount: 0,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/brand/alerts/digest")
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
  }, []);

  const { enabledCount, totalCount } = counts;
  const allEnabled = totalCount > 0 && enabledCount === totalCount;
  const noneEnabled = enabledCount === 0;
  const mixed = totalCount > 0 && !allEnabled && !noneEnabled;

  const toggle = async (next: boolean) => {
    // Optimistic — revert on failure so the switch never lies about state.
    const prev = counts;
    setCounts({ enabledCount: next ? totalCount : 0, totalCount });
    setSaving(true);
    try {
      const res = await fetch("/api/brand/alerts/digest", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
      });
      if (!res.ok) throw new Error("save failed");
      toast.success(
        next ? "Daily digest on for all creators" : "Daily digest off for all creators",
      );
    } catch {
      setCounts(prev);
      toast.error("Could not update the digest setting");
    } finally {
      setSaving(false);
    }
  };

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
        disabled={saving}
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
    </GlassCard>
  );
}
