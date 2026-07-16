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
import { GlassCard } from "@/components/ui/GlassCard";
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
}

export function StepDailyLimit({
  campaign,
  onSave,
  onNext,
  onBack,
  readOnly = false,
}: StepDailyLimitProps) {
  const [count, setCount] = useState(
    Math.min(Math.max(campaign.dailyVideos, MIN_DAILY_VIDEOS), MAX_DAILY_VIDEOS),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        kicker="Step 3"
        title="Daily video limit"
        sub={
          readOnly
            ? "This campaign's daily video limit is set by the brand. The post planner builds this many slots per day — it isn't editable from your side."
            : "How many videos you plan to post per day in this campaign. The post planner builds a slot for each one, so your schedule fills itself."
        }
      />

      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-8 flex flex-col items-center gap-6">
          {readOnly && (
            <p
              className="inline-flex items-center gap-1.5 text-xs font-medium text-themed-muted rounded-full border border-themed px-2.5 py-1"
              role="note"
            >
              Set by the brand
            </p>
          )}
          <div className="flex items-center gap-6">
            <button
              type="button"
              aria-label="Decrease daily videos"
              onClick={() => setCount((c) => Math.max(MIN_DAILY_VIDEOS, c - 1))}
              disabled={readOnly || count <= MIN_DAILY_VIDEOS}
              className="h-12 w-12 rounded-full border border-themed bg-black/5 dark:bg-white/5 flex items-center justify-center text-themed hover:bg-black/10 dark:hover:bg-white/10 transition-all disabled:opacity-40"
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
              <span className="text-6xl font-bold text-themed tabular-nums">{count}</span>
            </motion.div>

            <button
              type="button"
              aria-label="Increase daily videos"
              onClick={() => setCount((c) => Math.min(MAX_DAILY_VIDEOS, c + 1))}
              disabled={readOnly || count >= MAX_DAILY_VIDEOS}
              className="h-12 w-12 rounded-full border border-themed bg-black/5 dark:bg-white/5 flex items-center justify-center text-themed hover:bg-black/10 dark:hover:bg-white/10 transition-all disabled:opacity-40"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>
          <p className="text-sm text-themed-muted">
            {count === 1 ? "1 video per day" : `${count} videos per day`}
          </p>
        </GlassCard>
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
