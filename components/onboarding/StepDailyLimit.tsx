"use client";

/**
 * Step 3 — Daily video limit.
 *
 * Saves Campaign.dailyVideos via the existing PATCH route. The post planner
 * builds this many daily slots for the campaign.
 */

import React, { useState } from "react";
import { motion } from "framer-motion";
import { CalendarClock, Minus, Plus } from "lucide-react";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  MIN_DAILY_VIDEOS,
  MAX_DAILY_VIDEOS,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

export interface StepDailyLimitProps {
  readonly campaign: WizardCampaign;
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  readonly onBack: () => void;
  /**
   * Display-only mode (JOIN wizard, brand replica): the daily limit is set by
   * the brand, so the stepper renders disabled and Continue advances WITHOUT
   * any PATCH. Defaults to false.
   */
  readonly readOnly?: boolean;
  /**
   * Override the "Step N" kicker. This leaf is shared by the onboarding
   * wizard (where it really is step 3, the default) and the create/join
   * wizards (where the fulfilment step now leads, shifting it to step 4).
   */
  readonly stepNumber?: number;
  /** Seed the stepper from an unsaved draft (a refresh resume) instead of the
   *  last-saved `campaign` value — the create/join wizards pass this. */
  readonly draftValue?: number;
  /** Reports every change so a refresh doesn't lose a value tapped but not
   *  yet Continued past. Optional — onboarding never passes this. */
  readonly onDraftChange?: (value: number) => void;
}

export function StepDailyLimit({
  campaign,
  onSave,
  onNext,
  onBack,
  readOnly = false,
  stepNumber = 3,
  draftValue,
  onDraftChange,
}: StepDailyLimitProps) {
  const [count, setCount] = useState(
    Math.min(
      Math.max(draftValue ?? campaign.dailyVideos, MIN_DAILY_VIDEOS),
      MAX_DAILY_VIDEOS,
    ),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateCount = (next: number) => {
    setCount(next);
    onDraftChange?.(next);
  };

  const handleContinue = async () => {
    // Read-only brand limit never writes: just advance.
    if (readOnly) {
      onNext();
      return;
    }
    if (saving) return;
    if (count === campaign.dailyVideos) {
      onNext();
      return;
    }
    setSaving(true);
    setError(null);
    const msg = await onSave({ dailyVideos: count });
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
        icon={CalendarClock}
        kicker={`Step ${stepNumber}`}
        title="Daily video limit"
        sub={
          readOnly
            ? "This UGC deal's daily video limit is set by the brand. The Auto Poster builds this many slots per day. It isn't editable from your side."
            : "How many videos you plan to post per day in this UGC deal. The Auto Poster builds a slot for each one, so your schedule fills itself."
        }
      />

      <motion.div variants={stepItemVariants}>
        <div className="surface-card p-6 flex flex-col items-center gap-6">
          {readOnly && (
            <p
              className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--border-strong)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
              role="note"
            >
              Set by the brand
            </p>
          )}
          <div className="flex items-center gap-6">
            <button
              type="button"
              aria-label="Decrease daily videos"
              onClick={() => updateCount(Math.max(MIN_DAILY_VIDEOS, count - 1))}
              disabled={readOnly || count <= MIN_DAILY_VIDEOS}
              className="h-12 w-12 border border-[var(--border-strong)] surface-secondary flex items-center justify-center text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-40"
            >
              <Minus className="h-5 w-5" />
            </button>

            <motion.div
              key={count}
              initial={{ scale: 0.8, opacity: 0.4 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", stiffness: 400, damping: 24 }}
              className="w-24 text-center"
            >
              <span className="text-6xl font-semibold tabular-nums text-themed">
                {count}
              </span>
            </motion.div>

            <button
              type="button"
              aria-label="Increase daily videos"
              onClick={() => updateCount(Math.min(MAX_DAILY_VIDEOS, count + 1))}
              disabled={readOnly || count >= MAX_DAILY_VIDEOS}
              className="h-12 w-12 border border-[var(--border-strong)] surface-secondary flex items-center justify-center text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-40"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>
          <p className="text-body-sm text-themed-muted">
            {count === 1 ? "1 video per day" : `${count} videos per day`}
          </p>
        </div>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        loading={saving}
        onBack={onBack}
      />
    </motion.div>
  );
}
