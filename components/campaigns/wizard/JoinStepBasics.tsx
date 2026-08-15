"use client";

/**
 * Step 2 — Name & color (JOIN wizard, CASE B ONLY).
 *
 * Fix round (queued owner item): the join wizard used to start at step 2,
 * skipping the create wizard's step 1 entirely for EVERY replica. For a
 * standalone/community-master replica (CASE B, campaign.brandId === null) the
 * name/color are the creator's own — nothing brand-owned strips them — so
 * this step now lets the joiner review/rename the seeded name and pick a
 * different color before continuing.
 *
 * CASE A (brand replica) never renders this component: the master's name and
 * color are brand-owned and the finish-commit strips both fields for any brand
 * replica (the join wizard adds no bypass), so the page simply never mounts a
 * name step for that case — belt; the server strip is the backstop.
 *
 * COMMIT AT FINISH (Resolution B): nothing exists to PATCH during the wizard.
 * onSave merges { name, color } into the client-held edit accumulator (returns
 * null — a local merge never fails), exactly like the other editable
 * join-wizard leaves (StepHashtags / StepDailyLimit / StepPay), and skips even
 * that when nothing changed. The one commit happens at FINISH.
 */

import React, { useState } from "react";
import { motion } from "framer-motion";
import { Folders, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  CAMPAIGN_COLORS,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

export interface JoinStepBasicsProps {
  readonly campaign: WizardCampaign;
  /** PATCH the campaign; resolves to an error message or null on success. */
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  readonly onBack?: () => void;
  /** Seed from an unsaved draft (a refresh resume) instead of `campaign`. */
  readonly draftName?: string;
  readonly draftColor?: string;
  /** Reports every edit so a refresh doesn't lose a value typed but not yet
   *  Continued past. */
  readonly onDraftChange?: (name: string, color: string) => void;
}

export function JoinStepBasics({
  campaign,
  onSave,
  onNext,
  onBack,
  draftName,
  draftColor,
  onDraftChange,
}: JoinStepBasicsProps) {
  const [name, setName] = useState(draftName ?? campaign.name);
  const [color, setColor] = useState<string>(draftColor ?? campaign.color);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateName = (v: string) => {
    setName(v);
    onDraftChange?.(v, color);
  };
  const updateColor = (c: string) => {
    setColor(c);
    onDraftChange?.(name, c);
  };

  const trimmed = name.trim();

  const handleContinue = async () => {
    if (saving || trimmed.length === 0) return;
    // Nothing changed → skip the PATCH, same idiom as the other join leaves.
    if (trimmed === campaign.name && color === campaign.color) {
      onNext();
      return;
    }
    setSaving(true);
    setError(null);
    const msg = await onSave({ name: trimmed, color });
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
        icon={Folders}
        kicker="Step 2"
        title="Name & color"
        sub="This campaign was seeded from the group you're joining. Rename it or pick a different color if you'd like. It's yours to edit."
      />

      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-6 space-y-6">
          <div>
            <label
              htmlFor="join-campaign-name"
              className="block text-sm font-medium text-themed-muted mb-2"
            >
              Campaign name
            </label>
            <input
              id="join-campaign-name"
              type="text"
              value={name}
              maxLength={80}
              onChange={(e) => updateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleContinue();
              }}
              placeholder="e.g. Study Content, Fitness Clips…"
              className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all"
              autoFocus
            />
          </div>

          <div>
            <span className="block text-sm font-medium text-themed-muted mb-2">
              Color
            </span>
            <div className="flex flex-wrap gap-3">
              {CAMPAIGN_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Use color ${c}`}
                  onClick={() => updateColor(c)}
                  className={cn(
                    "h-9 w-9 rounded-full flex items-center justify-center transition-transform",
                    color === c
                      ? "ring-2 ring-offset-2 ring-[var(--color-primary)] ring-offset-white dark:ring-offset-black scale-110"
                      : "hover:scale-105",
                  )}
                  style={{ backgroundColor: c }}
                >
                  {color === c && <Check className="h-4 w-4 text-white" />}
                </button>
              ))}
            </div>
          </div>
        </GlassCard>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        primaryDisabled={trimmed.length === 0}
        loading={saving}
        onBack={onBack}
      />
    </motion.div>
  );
}
