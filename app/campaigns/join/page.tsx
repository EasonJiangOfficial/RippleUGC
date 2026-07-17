"use client";

/**
 * /campaigns/join?master=<masterId> — the guided "join an open campaign" flow.
 *
 * Owner request: joining an OPEN (admin-flagged joinable) campaign used to be a
 * one-click POST + toast. It now routes through a create-LIKE, PREFILLED,
 * EDITABLE wizard so the joiner SEES the campaign's defaults and can review /
 * edit before committing.
 *
 * Entry sequence (all before the wizard opens):
 *   1. The join is done HERE, at flow entry — POST /api/campaigns/joinable/
 *      [master]/join link-or-creates the creator's replica (idempotent on
 *      re-join; the replica already carries the master's name/color/pay/
 *      hashtags/limit copy). Join uses requireSession (the joiner is the raw
 *      session user — deliberately NOT impersonation-aware).
 *   2. The response decides the phase:
 *        201 created / 200 already-linked → seed the wizard from the replica
 *        403 { upgradeRequired }          → the plan-cap upgrade screen
 *        403 (not a creator)              → not-creator affordance
 *        409 / 404 / other                → inline error, wizard does NOT open
 *
 * ADAPTIVE editability (isStepReadOnly):
 *   - CASE A brand replica (brandId != null): hashtags / daily limit / pay are
 *     brand-controlled → rendered READ-ONLY; only connect-accounts + review/
 *     notes are editable. The read-only steps send NO PATCH (belt); the PATCH
 *     /api/campaigns/[id] brand strip is the server-side backstop (suspenders).
 *   - CASE B standalone replica (brandId == null): every step editable.
 *
 * It REUSES the create wizard's shell + the onboarding leaf steps; only Step 1
 * (the create seam that POSTs a new campaign) is replaced by the join seed.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { JoinStepBasics } from "@/components/campaigns/wizard/JoinStepBasics";
import { JoinStepReview } from "@/components/campaigns/wizard/JoinStepReview";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
import { StepAccounts } from "@/components/onboarding/StepAccounts";
import {
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import {
  clampCreateStep,
  TOTAL_CREATE_STEPS,
} from "@/components/campaigns/wizard/create-wizard-core";
import {
  JOIN_FIRST_STEP,
  joinFirstStep,
  isStepReadOnly,
  isBrandReplica,
  interpretJoinResponse,
} from "@/components/campaigns/wizard/join-wizard-core";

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

/** Read the campaign's personal notes off the seed GET (null-safe). */
function extractNotes(raw: unknown): string | null {
  const n = (raw as { notes?: unknown })?.notes;
  return typeof n === "string" ? n : null;
}

type Phase = "loading" | "capped" | "notCreator" | "error" | "ready";

export default function JoinCampaignWizardPage() {
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("loading");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [initialNotes, setInitialNotes] = useState<string | null>(null);
  const [step, setStep] = useState(JOIN_FIRST_STEP);
  const [finishing, setFinishing] = useState(false);
  // The join POST is link-or-create + idempotent, but guard against a double
  // fire (React strict-mode dev double-invoke) so we don't GET twice.
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    let cancelled = false;
    void (async () => {
      const masterId = new URLSearchParams(window.location.search).get("master");
      if (!masterId) {
        if (!cancelled) {
          setErrorMessage("No campaign was specified to join.");
          setPhase("error");
        }
        return;
      }

      // 1. Do the join (link-or-create the replica) at flow entry.
      let outcome;
      try {
        const res = await fetch(
          `/api/campaigns/joinable/${encodeURIComponent(masterId)}/join`,
          { method: "POST" },
        );
        const body: unknown = await res.json().catch(() => null);
        outcome = interpretJoinResponse(res.ok, res.status, body);
      } catch {
        outcome = {
          kind: "error" as const,
          message: "Couldn't reach the server. Check your connection and retry.",
        };
      }
      if (cancelled) return;

      if (outcome.kind === "capped") {
        setPhase("capped");
        return;
      }
      if (outcome.kind === "notCreator") {
        setErrorMessage(outcome.message);
        setPhase("notCreator");
        return;
      }
      if (outcome.kind === "error") {
        setErrorMessage(outcome.message);
        setPhase("error");
        return;
      }

      // 2. Seed the wizard from the replica (mirrors the create wizard's resume
      //    GET). The replica already carries the master's copied defaults.
      try {
        const res = await fetch(`/api/campaigns/${outcome.campaignId}`);
        const raw: unknown = res.ok ? await res.json() : null;
        const parsed = raw ? parseWizardCampaign(raw) : null;
        if (cancelled) return;
        if (!parsed) {
          setErrorMessage(
            "Joined, but your campaign didn't load. Refresh and try again.",
          );
          setPhase("error");
          return;
        }
        setCampaign(parsed);
        setInitialNotes(extractNotes(raw));
        setStep(joinFirstStep(parsed));
        setPhase("ready");
      } catch {
        if (!cancelled) {
          setErrorMessage(
            "Joined, but your campaign didn't load. Refresh and try again.",
          );
          setPhase("error");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const goToStep = useCallback(
    (next: number) => {
      // Never fall below this campaign's first visible step (CASE A: 2 — step
      // 1 is brand-owned and skipped; CASE B: 1 — step 1 is now shown) or past
      // the review step.
      const floor = campaign ? joinFirstStep(campaign) : JOIN_FIRST_STEP;
      setStep(Math.max(floor, clampCreateStep(next)));
    },
    [campaign],
  );

  // Shared PATCH for the editable steps — identical contract to the create
  // wizard's saveCampaign. For a brand replica the read-only steps never call
  // this (belt); the server strip is the backstop (suspenders).
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      if (!campaign) return "No campaign loaded yet — please retry";
      try {
        const res = await fetch(`/api/campaigns/${campaign.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) return apiErrorMessage(body, "Failed to save");
        const updated = parseWizardCampaign(body);
        if (!updated) {
          return "Saved, but the response was unexpected — please try again";
        }
        setCampaign(updated);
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

  const requestExit = useCallback(() => {
    // The join is already committed (the replica exists) — leaving simply
    // returns to the campaigns list; the campaign stays joined.
    router.push("/campaigns");
  }, [router]);

  if (phase === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)]">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-themed-muted text-sm animate-pulse">
            Joining the campaign…
          </p>
        </div>
      </div>
    );
  }

  if (phase === "capped") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)] px-4">
        <GlassCard className="w-full max-w-md p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">Campaign limit reached</h1>
          <p className="text-sm text-themed-muted">
            You&apos;ve used every campaign your current plan allows. Upgrade to
            join more, or archive a campaign you no longer need.
          </p>
          <div className="flex gap-3 pt-2">
            <Button
              variant="ghost"
              className="flex-1"
              onClick={() => router.push("/campaigns")}
            >
              Back to campaigns
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              onClick={() => router.push("/pricing")}
            >
              Upgrade plan
            </Button>
          </div>
        </GlassCard>
      </div>
    );
  }

  if (phase === "notCreator" || phase === "error") {
    const isNotCreator = phase === "notCreator";
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)] px-4">
        <GlassCard className="w-full max-w-md p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">
            {isNotCreator ? "Creator account required" : "Couldn't join"}
          </h1>
          <p className="text-sm text-themed-muted">
            {errorMessage ||
              "Something went wrong joining this campaign. Please try again."}
          </p>
          <div className="flex gap-3 pt-2">
            <Button
              variant="primary"
              className="flex-1"
              onClick={() => router.push("/campaigns")}
            >
              Back to campaigns
            </Button>
          </div>
        </GlassCard>
      </div>
    );
  }

  // phase === "ready"
  if (!campaign) return null;
  const brandControlled = isBrandReplica(campaign);

  return (
    <CreateWizardShell step={step} onExit={requestExit}>
      {step === 1 && !brandControlled && (
        <JoinStepBasics
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(2)}
        />
      )}
      {step === 2 && (
        <StepHashtags
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(3)}
          readOnly={isStepReadOnly(campaign, 2)}
        />
      )}
      {step === 3 && (
        <StepDailyLimit
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(4)}
          onBack={() => goToStep(2)}
          readOnly={isStepReadOnly(campaign, 3)}
        />
      )}
      {step === 4 && (
        <StepPay
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(5)}
          onBack={() => goToStep(3)}
          readOnly={isStepReadOnly(campaign, 4)}
        />
      )}
      {step === 5 && (
        <StepAccounts
          campaign={campaign}
          onNext={() => goToStep(6)}
          onBack={() => goToStep(4)}
        />
      )}
      {step === 6 && (
        <JoinStepReview
          campaign={campaign}
          initialNotes={initialNotes}
          onSaveNotes={(notes) => saveCampaign({ notes })}
          onFinish={handleFinish}
          onBack={() => goToStep(5)}
          finishing={finishing}
          brandControlled={brandControlled}
        />
      )}
      {step > TOTAL_CREATE_STEPS && null}
    </CreateWizardShell>
  );
}
