"use client";

/**
 * Step 1 — Name & color.
 *
 * ⛳ THIS STEP WRITES NOTHING. It used to be the create moment (POST
 * /api/campaigns with `{ name, color }`), which is exactly how an abandoned
 * wizard left a real, listed UGC Deal behind that had only a name — see the
 * persistence-boundary note in app/campaigns/new/page.tsx. The typed name and
 * color are reported to the parent through `onDraftChange` (localStorage-backed
 * so a refresh keeps them) and travel into the ONE create the parent makes at
 * the connect step.
 *
 * REVISIT SAFETY: Back can return here AFTER the row exists (a create happened
 * further along). Continuing then PATCHes the existing row via `onSave`,
 * exactly like every other edit step, and an unchanged name/color writes
 * nothing at all.
 */

import React, { useState } from "react";
import { motion } from "framer-motion";
import { Folders, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/shadcn/card";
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

export interface StepBasicsProps {
  /** Set once the campaign exists (a revisit via Back, after the row was
   *  created further along) — Continue then PATCHes it instead of buffering. */
  readonly campaign?: WizardCampaign | null;
  /** Live draft carried by the PARENT so a pre-creation Back-then-Forward
   *  round trip doesn't lose an unsubmitted name/color on remount. */
  readonly draftName?: string;
  readonly draftColor?: string;
  readonly onDraftChange?: (name: string, color: string) => void;
  /** PATCH the existing campaign on revisit; resolves to an error message or
   *  null on success — same contract every other edit step uses. */
  readonly onSave?: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext?: () => void;
  readonly onBack?: () => void;
}

export function StepBasics({
  campaign,
  draftName,
  draftColor,
  onDraftChange,
  onSave,
  onNext,
  onBack,
}: StepBasicsProps) {
  const [name, setName] = useState(campaign?.name ?? draftName ?? "");
  const [color, setColor] = useState<string>(
    campaign?.color ?? draftColor ?? CAMPAIGN_COLORS[0],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateName = (v: string) => {
    setName(v);
    onDraftChange?.(v, color);
  };
  const updateColor = (c: string) => {
    setColor(c);
    onDraftChange?.(name, c);
  };

  const handleContinue = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;

    // Nothing exists yet — the name/color are already with the parent via
    // onDraftChange, so just advance. No row is written here.
    if (!campaign) {
      onDraftChange?.(trimmed, color);
      onNext?.();
      return;
    }

    // Revisiting after the row was created further along: PATCH it.
    if (trimmed === campaign.name && color === campaign.color) {
      onNext?.();
      return;
    }
    setBusy(true);
    setError(null);
    const msg = await onSave?.({ name: trimmed, color });
    setBusy(false);
    if (msg) {
      setError(msg);
      return;
    }
    onNext?.();
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Folders}
        kicker="Step 1"
        title="Create your UGC deal"
        sub="A UGC deal groups everything for one content project: accounts, scheduled posts, views, and earnings. Give it a name and color; you'll set up the rest over the next few screens."
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 space-y-5">
          <div>
            <label
              htmlFor="create-campaign-name"
              className="block text-sm font-medium text-themed-muted mb-2"
            >
              UGC Deal name
            </label>
            <input
              id="create-campaign-name"
              type="text"
              value={name}
              maxLength={80}
              onChange={(e) => updateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleContinue();
              }}
              placeholder="e.g. Study Content, Fitness Clips…"
              className="w-full bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all"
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
                      ? "ring-2 ring-offset-2 ring-[var(--color-primary)] ring-offset-[var(--background)] scale-110"
                      : "hover:scale-105",
                  )}
                  style={{ backgroundColor: c }}
                >
                  {color === c && <Check className="h-4 w-4 text-white" />}
                </button>
              ))}
            </div>
          </div>
        </Card>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        primaryDisabled={name.trim().length === 0}
        loading={busy}
        onBack={onBack}
      />
    </motion.div>
  );
}
