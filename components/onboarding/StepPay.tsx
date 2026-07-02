"use client";

/**
 * Step 4 — Pay structure: base $/video + view bonuses.
 *
 * The creator is tracking their own earnings, so the copy stays simple.
 * Five tier rows come pre-seeded at 10K/50K/100K/500K/1M views with blank
 * bonuses — only rows with a non-empty bonus are saved. Bonuses save with
 * viewBonusMode "ADD" (paid on top of the base rate), matching the copy.
 */

import React, { useState } from "react";
import { motion } from "framer-motion";
import { DollarSign, Eye } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  seedTierRows,
  withRowBonus,
  tierRowsToPayload,
  parseBasePay,
  viewsLabel,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

export interface StepPayProps {
  readonly campaign: WizardCampaign;
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function StepPay({ campaign, onSave, onNext, onBack }: StepPayProps) {
  const [basePay, setBasePay] = useState(
    campaign.paymentPerVideo !== null ? String(campaign.paymentPerVideo) : "",
  );
  const [rows, setRows] = useState(() => seedTierRows(campaign.viewBonuses));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseInvalid = basePay.trim() !== "" && parseBasePay(basePay) === null;
  const anyTierInvalid = rows.some(
    (r) =>
      r.bonus.trim() !== "" &&
      (!Number.isFinite(Number(r.bonus)) || Number(r.bonus) < 0),
  );

  const handleContinue = async () => {
    if (saving || baseInvalid || anyTierInvalid) return;
    const bonuses = tierRowsToPayload(rows);
    const payload: Record<string, unknown> = {
      paymentPerVideo: parseBasePay(basePay),
    };
    // Only non-empty tiers save. When at least one tier is set, bonuses ADD
    // on top of base pay — the simple model the step's copy promises.
    if (bonuses.length > 0) {
      payload.viewBonuses = bonuses;
      payload.viewBonusMode = "ADD";
    } else if ((campaign.viewBonuses?.length ?? 0) > 0) {
      // Resume case: previously-saved tiers were all blanked out → clear them.
      payload.viewBonuses = [];
    }
    setSaving(true);
    setError(null);
    const msg = await onSave(payload);
    setSaving(false);
    if (msg) {
      setError(msg);
      return;
    }
    onNext();
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={DollarSign}
        kicker="Step 4"
        title="Pay structure"
        sub="Track what you earn per video. Set your base rate, and add view bonuses that pay extra when a video crosses a milestone. Leave anything blank to skip it."
      />

      {/* Base pay */}
      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-6">
          <label htmlFor="wizard-base-pay" className="block text-sm font-medium text-themed-muted mb-2">
            Base pay per video <span className="text-themed-dim">(optional)</span>
          </label>
          <div className="relative max-w-xs">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-themed-dim text-sm">$</span>
            <input
              id="wizard-base-pay"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={basePay}
              onChange={(e) => setBasePay(e.target.value)}
              placeholder="25.00"
              className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-blue-500/50 rounded-xl pl-8 pr-4 py-3 text-themed text-sm focus:outline-none transition-all"
            />
          </div>
          <p className="mt-2 text-xs text-themed-dim">
            What you're paid for each video you post, before bonuses.
          </p>
        </GlassCard>
      </motion.div>

      {/* View bonuses */}
      <motion.div variants={stepItemVariants} className="mt-4">
        <GlassCard className="p-6">
          <div className="flex items-center gap-2 mb-1">
            <Eye className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
            <h3 className="text-sm font-semibold text-themed">View bonuses</h3>
          </div>
          <p className="text-xs text-themed-dim mb-4">
            Extra pay on top of your base rate when a video passes a view
            milestone. Only the rows you fill in are saved.
          </p>
          <div className="space-y-2">
            {rows.map((row) => (
              <div
                key={row.views}
                className="flex items-center justify-between gap-4 rounded-xl border border-themed bg-black/5 dark:bg-white/5 px-4 py-2.5"
              >
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 min-w-[3.5rem] text-center">
                    {viewsLabel(row.views)}+
                  </span>
                  <span className="text-sm text-themed-muted hidden sm:inline">views</span>
                </div>
                <div className="relative w-32">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-themed-dim text-sm">+$</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    aria-label={`Bonus at ${viewsLabel(row.views)} views`}
                    value={row.bonus}
                    onChange={(e) =>
                      setRows((prev) => withRowBonus(prev, row.views, e.target.value))
                    }
                    placeholder="—"
                    className="w-full bg-transparent border border-themed focus:border-emerald-500/50 rounded-lg pl-8 pr-3 py-2 text-themed text-sm focus:outline-none transition-all"
                  />
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      </motion.div>

      {(baseInvalid || anyTierInvalid) && (
        <p className="mt-4 text-sm text-amber-500" role="alert">
          Amounts must be positive numbers.
        </p>
      )}
      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        primaryDisabled={baseInvalid || anyTierInvalid}
        loading={saving}
        onBack={onBack}
      />
    </motion.div>
  );
}
