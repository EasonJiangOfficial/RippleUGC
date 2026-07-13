"use client";

/**
 * /campaigns/new — the STANDARD guided "create your own campaign" flow.
 *
 * Owner feature #70: replaces the old one-shot name+color modal form with a
 * multi-screen wizard that walks a creator through the same campaign facets the
 * onboarding first-campaign setup does (name/color → hashtags → daily limit →
 * pay → connect accounts → review), for creators who are NOT joining an open
 * campaign. Joining an open campaign is unchanged and still lives on the
 * /campaigns page; brand/community-side creation is a separate code path.
 *
 * The campaign is created at Step 1 (POST /api/campaigns with the same
 * `{ name, color }` body the legacy form used — an ordinary creator-scoped row,
 * never org-root) and each later step PATCHes it, exactly like onboarding. This
 * driver deliberately REUSES the onboarding leaf steps rather than forking that
 * funnel; only the shell, Step 1, and the review screen are create-specific.
 */

import React, { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { StepBasics } from "@/components/campaigns/wizard/StepBasics";
import { StepReview } from "@/components/campaigns/wizard/StepReview";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
import { StepAccounts } from "@/components/onboarding/StepAccounts";
import {
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import { clampCreateStep } from "@/components/campaigns/wizard/create-wizard-core";

/** Pull a human-readable message out of an API error payload. */
function apiErrorMessage(data: unknown, fallback: string): string {
  const err = (data as { error?: unknown })?.error;
  if (typeof err === "string") return err;
  if (typeof err === "object" && err !== null) {
    const first = Object.values(err as Record<string, unknown>).find(
      (v) => Array.isArray(v) && typeof v[0] === "string",
    ) as string[] | undefined;
    if (first?.[0]) return first[0];
  }
  return fallback;
}

export default function CreateCampaignWizardPage() {
  const router = useRouter();

  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [step, setStep] = useState(1);
  const [finishing, setFinishing] = useState(false);

  const goToStep = useCallback((next: number) => {
    setStep(clampCreateStep(next));
  }, []);

  // Step 1 → campaign created. Advance to the first configuration step.
  const handleCreated = useCallback((created: WizardCampaign) => {
    setCampaign(created);
    setStep(2);
  }, []);

  // Shared PATCH for steps 2-4: saves onto the real campaign and merges the
  // API's response back into local state (immutably). Returns an error
  // message, or null on success — same contract the onboarding steps expect.
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      if (!campaign) return "No campaign yet — create one first";
      try {
        const res = await fetch(`/api/campaigns/${campaign.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) return apiErrorMessage(body, "Failed to save");
        const updated = parseWizardCampaign(body);
        setCampaign((prev) => updated ?? prev);
        return null;
      } catch {
        return "Failed to save — check your connection and try again";
      }
    },
    [campaign],
  );

  const handleFinish = useCallback(() => {
    if (finishing || !campaign) return;
    setFinishing(true);
    router.push(`/campaigns/${campaign.id}`);
  }, [finishing, campaign, router]);

  const exit = useCallback(() => {
    router.push("/campaigns");
  }, [router]);

  return (
    <CreateWizardShell step={step} onExit={exit}>
      {step === 1 && <StepBasics onCreated={handleCreated} />}
      {step === 2 && campaign && (
        <StepHashtags
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(3)}
        />
      )}
      {step === 3 && campaign && (
        <StepDailyLimit
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(4)}
          onBack={() => goToStep(2)}
        />
      )}
      {step === 4 && campaign && (
        <StepPay
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(5)}
          onBack={() => goToStep(3)}
        />
      )}
      {step === 5 && campaign && (
        <StepAccounts
          campaign={campaign}
          onNext={() => goToStep(6)}
          onBack={() => goToStep(4)}
        />
      )}
      {step === 6 && campaign && (
        <StepReview
          campaign={campaign}
          onFinish={handleFinish}
          onBack={() => goToStep(5)}
          finishing={finishing}
        />
      )}
      {step > 1 && !campaign && (
        // Defensive: a step past 1 with no campaign can't render — restart.
        <StepBasics onCreated={handleCreated} />
      )}
    </CreateWizardShell>
  );
}
