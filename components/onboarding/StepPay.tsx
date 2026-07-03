"use client";

/**
 * Step 4 — Pay structure.
 *
 * Renders the SAME campaign pay editor the rest of the app uses
 * (components/campaigns/PayStructureForm, shared with the Finances page's
 * inline editor): base $/video, minimum views for base pay, and view-bonus
 * tiers XOR CPM (rate / per-unit / cap / min). Saves through the wizard's
 * shared onSave → PATCH /api/campaigns/[id], the same route the campaign
 * page and Finances editor use, so the server-side zod pay validation
 * applies unchanged.
 *
 * New campaigns keep the wizard's historical "bonuses ADD on top of base
 * pay" semantics (wizardCampaignToPayValues); campaigns resumed with saved
 * tiers keep whatever viewBonusMode they already persisted.
 */

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  wizardCampaignToPayValues,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import { PayStructureForm } from "@/components/campaigns/PayStructureForm";

export interface StepPayProps {
  readonly campaign: WizardCampaign;
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function StepPay({ campaign, onSave, onNext, onBack }: StepPayProps) {
  // Snapshot the editor's initial values once per campaign — the form owns
  // its drafts after mount, so re-renders from parent state churn must not
  // rebuild this object.
  const initial = useMemo(() => wizardCampaignToPayValues(campaign), [campaign]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The form only calls this once its client-side sanity checks pass; the
  // server's zod schema on PATCH /api/campaigns/[id] remains the authority
  // and any rejection surfaces through the returned message.
  const handleSubmit = async (body: Record<string, unknown>) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const msg = await onSave(body);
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
        sub="Track what you earn per video — this is the same pay editor you'll find on your campaign later. Set your base rate, then add view bonuses or CPM pay on top. Leave anything blank to skip it."
      />

      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-6">
          <PayStructureForm
            initial={initial}
            saving={saving}
            onSubmit={handleSubmit}
            renderActions={({ submit, invalid }) => (
              <>
                <StepError message={error} />
                <StepActions
                  primaryLabel="Continue"
                  onPrimary={submit}
                  primaryDisabled={invalid}
                  loading={saving}
                  onBack={onBack}
                />
              </>
            )}
          />
        </GlassCard>
      </motion.div>
    </motion.div>
  );
}
