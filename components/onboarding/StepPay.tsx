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
import { Card } from "@/components/shadcn/card";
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
import {
  PayStructureForm,
  type PayStructureFormProps,
} from "@/components/campaigns/PayStructureForm";

export interface StepPayProps {
  readonly campaign: WizardCampaign;
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  readonly onBack: () => void;
  /**
   * Display-only mode (JOIN wizard, brand replica): the pay lane is set by the
   * brand, so the editor renders disabled and Continue advances WITHOUT any
   * PATCH — the joiner can never write pay on a brand replica (the server strip
   * in PATCH /api/campaigns/[id] is the backstop). Defaults to false.
   */
  readonly readOnly?: boolean;
  /**
   * Individual pay lanes to freeze while the rest of the step stays editable.
   * Used by the JOIN wizard, whose finish-commit schema accepts base pay /
   * bonuses / CPM but NOT the Stack 2 lanes — showing those editable would let
   * a joiner make edits the server silently discards. Locked lanes render
   * disabled with a "Set by the campaign" note and are omitted from the
   * submitted body.
   */
  readonly lockedLanes?: PayStructureFormProps["lockedLanes"];
}

export function StepPay({
  campaign,
  onSave,
  onNext,
  onBack,
  readOnly = false,
  lockedLanes,
}: StepPayProps) {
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
        sub={
          readOnly
            ? "This UGC deal's pay is set by the brand — shown here so you know what you'll earn. It isn't editable from your side."
            : "Track what you earn per video — this is the same pay editor you'll find on your UGC deal later. Set your base rate, then add view bonuses or CPM pay on top. Leave anything blank to skip it."
        }
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 space-y-4">
          {readOnly && (
            <p
              className="inline-flex items-center gap-1.5 text-xs font-medium text-themed-muted rounded-full border border-themed px-2.5 py-1"
              role="note"
            >
              Set by the brand
            </p>
          )}
          <PayStructureForm
            initial={initial}
            saving={saving}
            readOnly={readOnly}
            lockedLanes={lockedLanes}
            onSubmit={handleSubmit}
            renderActions={({ submit, invalid }) => (
              <>
                {!readOnly && <StepError message={error} />}
                <StepActions
                  primaryLabel="Continue"
                  // Read-only brand pay never writes: advance straight to the
                  // next step instead of submitting the (disabled) editor.
                  onPrimary={readOnly ? onNext : submit}
                  primaryDisabled={readOnly ? false : invalid}
                  loading={saving}
                  onBack={onBack}
                />
              </>
            )}
          />
        </Card>
      </motion.div>
    </motion.div>
  );
}
