"use client";

/**
 * Step 2 — Name & color: create the campaign.
 *
 * This is the create moment of the standard "create your own campaign" wizard.
 * It POSTs EXACTLY the same body the legacy one-shot modal form did —
 * `{ name, color }` to POST /api/campaigns — so the resulting row is an
 * ordinary creator-scoped campaign (userId set, brandId left null → never an
 * org-root row). The later wizard steps configure the created campaign via
 * PATCH, mirroring the onboarding flow. Nothing here ever sends brandId/userId.
 *
 * REVISIT SAFETY: this is step 2 (fulfilment now leads at step 1), so Back
 * can return here AFTER the campaign already exists. Continuing must never
 * re-POST (that would create a SECOND campaign row) — once `campaign` is
 * passed, Continue PATCHes the existing row via `onSave` instead, exactly
 * like every other edit step. Before creation, the typed name/color are only
 * ever local state; going Back to step 1 and forward again would normally
 * lose them on remount, so the OPTIONAL `draftName`/`draftColor`/
 * `onDraftChange` let the parent hold a live draft that survives the round
 * trip (mirrors how `campaign` itself is the source of truth post-creation).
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
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

export interface StepBasicsProps {
  /** Set once the campaign exists (revisit via Back) — switches Continue from
   *  create (POST) to save (PATCH) so a second visit never double-creates. */
  readonly campaign?: WizardCampaign | null;
  /** Live draft carried by the PARENT so a pre-creation Back-then-Forward
   *  round trip doesn't lose an unsubmitted name/color on remount. */
  readonly draftName?: string;
  readonly draftColor?: string;
  readonly onDraftChange?: (name: string, color: string) => void;
  readonly onCreated: (campaign: WizardCampaign) => void;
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
  onCreated,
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

    if (campaign) {
      // Revisiting after creation: PATCH the existing row, never re-POST.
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
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed, color }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof (data as { error?: unknown })?.error === "string"
            ? (data as { error: string }).error
            : "Failed to create campaign";
        throw new Error(msg);
      }
      const created = parseWizardCampaign(data);
      if (!created) throw new Error("Unexpected response. Please try again");
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create campaign");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Folders}
        kicker="Step 2"
        title="Create your campaign"
        sub="A campaign groups everything for one content project: accounts, scheduled posts, views, and earnings. Give it a name and color; you'll set up the rest over the next few screens."
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 space-y-5">
          <div>
            <label
              htmlFor="create-campaign-name"
              className="block text-sm font-medium text-themed-muted mb-2"
            >
              Campaign name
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
        </Card>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel={campaign ? "Continue" : "Create campaign"}
        onPrimary={() => void handleContinue()}
        primaryDisabled={name.trim().length === 0}
        loading={busy}
        onBack={onBack}
      />
    </motion.div>
  );
}
