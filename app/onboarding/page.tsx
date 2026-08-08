"use client";

/**
 * /onboarding — optional guided FIRST-CAMPAIGN setup for creators.
 *
 * New Ripple creators are NO LONGER forced here: AppLayout auto-completes
 * `onboardingCompleted` and lands them on Auto Poster (`/posts/create`),
 * where the Ripple setup roadmap covers campaign / accounts / planner /
 * publish. ("drive" was a step in that roadmap until 2026-08-08; the owner
 * dropped the Google Drive requirement — see the tombstone in
 * lib/creator/onboarding-roadmap-shared.ts. Drive itself still works.)
 * This page remains for Settings "Replay Setup Guide" (re-arms the flag
 * then routes here). Brands are bounced to `/onboarding/brand`.
 *
 * Wizard steps when replayed:
 *
 *   1. Join an open campaign or create your own → joinable API / POST /api/campaigns
 *   2. Default hashtags                        → PATCH /api/campaigns/[id]
 *   3. Daily video limit                       → PATCH /api/campaigns/[id]
 *   4. Pay structure (base + view bonuses)     → PATCH /api/campaigns/[id]
 *   5. Connect Instagram/TikTok (skippable)    → existing PFM OAuth flow
 *   6. Tour of the essentials (campaign page, Auto Poster, OPTIONAL Google
 *      Drive link, finances) ending in "Go to your campaign". Step 6 has
 *      never blocked on Drive and, since 2026-08-08, no longer implies it is
 *      required — see components/onboarding/StepTour.tsx.
 *
 * Resumable with NO new columns: an existing campaign skips step 1 and
 * pre-fills every field; a localStorage marker restores the exact step after
 * a refresh. Finishing (or skipping) PATCHes the existing
 * /api/user/onboarding-complete flag and fires the legacy tutorial-data
 * cleanup for accounts that were mid-demo when the old tour was removed.
 */

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  resolveOnboardingHome,
  type OnboardingSessionUser,
} from "@/lib/onboarding/home";
import { WizardShell } from "@/components/onboarding/WizardChrome";
import { StepCampaign } from "@/components/onboarding/StepCampaign";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
import { StepAccounts } from "@/components/onboarding/StepAccounts";
import { StepTour } from "@/components/onboarding/StepTour";
import {
  clampStep,
  clearStoredStep,
  initialStepFor,
  parseWizardCampaign,
  firstStepAfterCampaignPick,
  isBrandCampaign,
  pickResumeCampaign,
  storeStep,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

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

export default function OnboardingPage() {
  const router = useRouter();
  const { data: session, status } = useSession();

  const [ready, setReady] = useState(false);
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [step, setStep] = useState(1);
  const [finishing, setFinishing] = useState(false);
  const [skipping, setSkipping] = useState(false);

  // Bootstrap: auth guard, role routing, completed-flag bounce, and resume
  // detection from EXISTING data (campaign list + localStorage marker).
  useEffect(() => {
    if (status === "loading") return;
    if (status === "unauthenticated") {
      router.replace("/login");
      return;
    }
    let cancelled = false;
    void (async () => {
      const [profile, campaignsRaw] = await Promise.all([
        fetch("/api/user/profile")
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch("/api/campaigns")
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (cancelled) return;

      // Brands have their own tour — this wizard is creator-only.
      if (profile?.role === "BRAND") {
        router.replace("/onboarding/brand");
        return;
      }
      // Already onboarded (e.g. a direct visit) → home. The Settings replay
      // action re-arms the flag BEFORE routing here, so replays still land.
      if (profile?.onboardingCompleted === true) {
        router.replace(
          resolveOnboardingHome(session?.user as OnboardingSessionUser | undefined),
        );
        return;
      }

      const campaigns = Array.isArray(campaignsRaw)
        ? campaignsRaw
            .map(parseWizardCampaign)
            .filter((c): c is WizardCampaign => c !== null)
        : [];
      const resume = pickResumeCampaign(campaigns);
      setCampaign(resume);
      setStep(initialStepFor(resume));
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [status, session, router]);

  const goToStep = useCallback(
    (next: number) => {
      const clamped = clampStep(next);
      setStep(clamped);
      if (campaign) storeStep(campaign.id, clamped);
    },
    [campaign],
  );

  // Step 1 → campaign created or joined; brand replicas skip to accounts.
  const handleCreated = useCallback((created: WizardCampaign) => {
    const next = firstStepAfterCampaignPick(created);
    setCampaign(created);
    setStep(next);
    storeStep(created.id, next);
  }, []);

  // Shared PATCH for steps 2-4: saves onto the real campaign and merges the
  // API's response back into local state (immutably). Returns an error
  // message, or null on success.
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

  // End of the flow: flip the existing onboardingCompleted flag, purge any
  // legacy demo-tour data (old "[Tutorial]" rows), clear resume state, go.
  const completeOnboarding = useCallback(
    async (destination: string) => {
      await fetch("/api/user/onboarding-complete", { method: "PATCH" }).catch(
        () => {},
      );
      // Fire-and-forget: idempotent janitor for accounts that were mid-demo
      // when the old tutorial was removed. No-op for everyone else.
      void fetch("/api/tutorial/cleanup", { method: "POST" }).catch(() => {});
      clearStoredStep();
      router.push(destination);
    },
    [router],
  );

  const handleFinish = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    const home = resolveOnboardingHome(
      session?.user as OnboardingSessionUser | undefined,
    );
    await completeOnboarding(campaign ? `/campaigns/${campaign.id}` : home);
  }, [finishing, campaign, session, completeOnboarding]);

  const handleSkip = useCallback(async () => {
    if (skipping || finishing) return;
    setSkipping(true);
    await completeOnboarding(
      resolveOnboardingHome(session?.user as OnboardingSessionUser | undefined),
    );
  }, [skipping, finishing, session, completeOnboarding]);

  if (!ready) {
    return (
      <div className="relative min-h-screen flex items-center justify-center bg-[var(--background)]">
        <RippleLoader variant="drop" label="Setting things up…" className="absolute" />
      </div>
    );
  }

  return (
    <WizardShell step={step} onSkip={() => void handleSkip()} skipping={skipping}>
      {step === 1 && <StepCampaign onCreated={handleCreated} />}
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
          onBack={() => goToStep(campaign && isBrandCampaign(campaign) ? 1 : 4)}
        />
      )}
      {step === 6 && campaign && (
        <StepTour
          campaign={campaign}
          onFinish={() => void handleFinish()}
          finishing={finishing}
          onBack={() => goToStep(5)}
        />
      )}
      {step > 1 && !campaign && (
        // Defensive: a stored step without a campaign can't render steps 2-6.
        <StepCampaign onCreated={handleCreated} />
      )}
    </WizardShell>
  );
}
