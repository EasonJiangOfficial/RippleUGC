"use client";

/**
 * Auto-top-up toggle (spec §4.1/D5) — opt-in, default OFF. When enabled, a
 * saved ACH source refills the balance to `topUpToCents` whenever it drops
 * below `thresholdCents`. PUT /api/brand/escrow/auto-topup persists it.
 *
 * ⚠️ NOT RENDERED — none of that backend exists. There is no
 * `/api/brand/escrow/auto-topup` route, no schema columns to persist the
 * config, and nothing that ever refills a balance. Its only call site,
 * app/brand/balance/page.tsx, gates it behind `AUTO_TOPUP_BUILT = false`;
 * that constant's comment lists what must ship before this comes back. The
 * component is kept intact (not deleted) so re-enabling is one line.
 */

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { type EscrowAutoTopupConfig } from "@/components/brand/EscrowTypes";

export interface EscrowAutoTopupCardProps {
  config: EscrowAutoTopupConfig;
  onSave: (config: EscrowAutoTopupConfig) => Promise<boolean>;
}

export function EscrowAutoTopupCard({ config, onSave }: EscrowAutoTopupCardProps) {
  const [enabled, setEnabled] = useState(config.enabled);
  const [threshold, setThreshold] = useState(
    config.thresholdCents != null ? String(config.thresholdCents / 100) : "",
  );
  const [topUpTo, setTopUpTo] = useState(
    config.topUpToCents != null ? String(config.topUpToCents / 100) : "",
  );
  const [saving, setSaving] = useState(false);

  const handleToggle = async () => {
    const next = !enabled;
    setEnabled(next);
    if (!next) {
      // Turning off clears the thresholds so a later re-enable can't
      // silently reactivate with stale figures.
      setSaving(true);
      try {
        await onSave({ enabled: false, thresholdCents: null, topUpToCents: null });
      } finally {
        setSaving(false);
      }
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        enabled,
        thresholdCents: Math.round((parseFloat(threshold) || 0) * 100),
        topUpToCents: Math.round((parseFloat(topUpTo) || 0) * 100),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <GlassCard className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <RefreshCw className="h-4 w-4 text-themed-dim" />
          <h3 className="text-sm font-semibold text-themed">Auto top-up</h3>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={handleToggle}
          disabled={saving}
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50",
            enabled ? "bg-[var(--color-primary)]" : "bg-[var(--surface-hover)]",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-[var(--color-primary-foreground)] shadow transition-transform",
              enabled ? "translate-x-5" : "translate-x-0",
            )}
          />
        </button>
      </div>
      <p className="text-xs text-themed-dim leading-relaxed">
        Off by default. When on, we automatically pull from your saved bank
        account to keep your balance funded, no manual top-ups needed.
      </p>
      {enabled && (
        <div className="grid grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">
              When below
            </label>
            <Input
              type="number"
              min={0}
              step={0.01}
              value={threshold}
              placeholder="0.00"
              aria-label="Auto top-up threshold in dollars"
              onChange={(e) => setThreshold(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">
              Top up to
            </label>
            <Input
              type="number"
              min={0}
              step={0.01}
              value={topUpTo}
              placeholder="0.00"
              aria-label="Auto top-up target in dollars"
              onChange={(e) => setTopUpTo(e.target.value)}
            />
          </div>
        </div>
      )}
      {enabled && (
        <Button size="sm" variant="secondary" onClick={handleSave} isLoading={saving}>
          Save
        </Button>
      )}
    </GlassCard>
  );
}
