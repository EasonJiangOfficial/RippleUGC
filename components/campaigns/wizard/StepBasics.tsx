"use client";

/**
 * Step 1 — Name & color: create the campaign.
 *
 * This is the create moment of the standard "create your own campaign" wizard.
 * It POSTs EXACTLY the same body the legacy one-shot modal form did —
 * `{ name, color }` to POST /api/campaigns — so the resulting row is an
 * ordinary creator-scoped campaign (userId set, brandId left null → never an
 * org-root row). The later wizard steps configure the created campaign via
 * PATCH, mirroring the onboarding flow. Nothing here ever sends brandId/userId.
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
  readonly onCreated: (campaign: WizardCampaign) => void;
}

export function StepBasics({ onCreated }: StepBasicsProps) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(CAMPAIGN_COLORS[0]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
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
      const campaign = parseWizardCampaign(data);
      if (!campaign) throw new Error("Unexpected response — please try again");
      onCreated(campaign);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create campaign");
    } finally {
      setCreating(false);
    }
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Folders}
        kicker="Step 1"
        title="Create your campaign"
        sub="A campaign groups everything for one content project — accounts, scheduled posts, views, and earnings. Give it a name and color; you'll set up the rest over the next few screens."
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
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreate();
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
                  onClick={() => setColor(c)}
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
        primaryLabel="Create campaign"
        onPrimary={() => void handleCreate()}
        primaryDisabled={name.trim().length === 0}
        loading={creating}
      />
    </motion.div>
  );
}
