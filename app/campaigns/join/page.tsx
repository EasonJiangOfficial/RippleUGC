"use client";

/**
 * /campaigns/join?master=<masterId> — the guided "join an open campaign" flow.
 *
 * Owner request: joining an OPEN (admin-flagged joinable) campaign used to be a
 * one-click POST + toast. It now routes through a create-LIKE, PREFILLED,
 * EDITABLE wizard so the joiner SEES the campaign's defaults and can review /
 * edit before committing.
 *
 * COMMIT AT FINISH (Resolution B). Nothing is written at entry:
 *   1. ENTRY previews the master READ-ONLY (GET /api/campaigns/joinable/[master],
 *      ZERO DB writes) and seeds the wizard into CLIENT-HELD state. Every step's
 *      "save" merges into that local state + an edits accumulator — NO PATCH.
 *      Abandoning the wizard at any step leaves zero residue (nothing exists yet).
 *   2. FINISH commits EVERYTHING in one POST /api/campaigns/joinable/[master]/join
 *      — an interactive transaction that takes a per-creator advisory lock,
 *      re-validates the master + own-campaigns cap IN-TX, creates the replica
 *      (partial-unique claim → P2002 = idempotent "already joined"), and upserts
 *      the BrandMembership. On success we redirect to /campaigns/<newId>, where
 *      account-connect happens AFTER the commit.
 *
 * ADAPTIVE editability (isStepReadOnly), decided by the previewed master:
 *   - CASE A brand replica (brandId != null): hashtags / daily limit / pay are
 *     brand-controlled → rendered READ-ONLY; only connect-accounts + review/
 *     notes are editable. The read-only steps write NO edit (belt); the
 *     finish-commit's brand strip is the server-side backstop (suspenders).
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
import { JoinStepConnectLater } from "@/components/campaigns/wizard/JoinStepConnectLater";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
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
  interpretPreviewResponse,
  interpretJoinResponse,
} from "@/components/campaigns/wizard/join-wizard-core";

type Phase = "loading" | "capped" | "notCreator" | "error" | "ready";

export default function JoinCampaignWizardPage() {
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("loading");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [step, setStep] = useState(JOIN_FIRST_STEP);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  // The joiner's edited config, accumulated across steps and sent as the ONE
  // finish-commit body. A ref (not state) because the leaf steps read `campaign`
  // for prefill, not this — and the finish handler must read the LATEST edits
  // synchronously (a notes edit merges here immediately before onFinish fires,
  // with no async state-flush race).
  const editsRef = useRef<Record<string, unknown>>({});
  // The master id (= the preview's id) is the commit target for the finish POST.
  const masterIdRef = useRef<string | null>(null);
  // Guard against a double preview fetch (React strict-mode dev double-invoke).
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
      masterIdRef.current = masterId;

      // ENTRY = read-only preview (ZERO writes). Seed the wizard from it.
      let outcome;
      try {
        const res = await fetch(
          `/api/campaigns/joinable/${encodeURIComponent(masterId)}`,
        );
        const body: unknown = await res.json().catch(() => null);
        outcome = interpretPreviewResponse(res.ok, res.status, body);
      } catch {
        outcome = {
          kind: "error" as const,
          message: "Couldn't reach the server. Check your connection and retry.",
        };
      }
      if (cancelled) return;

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

      // ready — seed client-held state from the previewed master config.
      editsRef.current = {};
      setCampaign(outcome.campaign);
      setStep(joinFirstStep(outcome.campaign));
      setPhase("ready");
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

  // Each editable step "saves" into CLIENT-HELD state only — no network. It
  // merges the edit into the accumulator (sent at finish) and re-parses the
  // display campaign so later steps prefill from the edited values. Always
  // succeeds (returns null), matching the leaf steps' onSave contract.
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      editsRef.current = { ...editsRef.current, ...data };
      setCampaign((prev) => {
        if (!prev) return prev;
        return parseWizardCampaign({ ...prev, ...data }) ?? prev;
      });
      return null;
    },
    [],
  );

  const handleFinish = useCallback(() => {
    if (finishing || !campaign) return;
    const masterId = masterIdRef.current;
    if (!masterId) return;
    setFinishing(true);
    setFinishError(null);

    void (async () => {
      let outcome;
      try {
        const res = await fetch(
          `/api/campaigns/joinable/${encodeURIComponent(masterId)}/join`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(editsRef.current),
          },
        );
        const body: unknown = await res.json().catch(() => null);
        outcome = interpretJoinResponse(res.ok, res.status, body);
      } catch {
        outcome = {
          kind: "error" as const,
          message: "Couldn't reach the server. Check your connection and retry.",
        };
      }

      if (outcome.kind === "ready") {
        // Redirect BEFORE clearing `finishing` — the page unmounts, so the
        // button stays disabled through navigation (no double-submit window).
        router.push(`/campaigns/${outcome.campaignId}`);
        return;
      }
      if (outcome.kind === "capped") {
        setPhase("capped");
        return;
      }
      if (outcome.kind === "notCreator") {
        setErrorMessage(outcome.message);
        setPhase("notCreator");
        return;
      }
      // A transient/finish error (master gone, network) — keep the wizard open
      // and surface it inline so the joiner can retry without losing edits.
      setFinishError(outcome.message);
      setFinishing(false);
    })();
  }, [finishing, campaign, router]);

  const requestExit = useCallback(() => {
    // Nothing was committed at entry — leaving simply returns to the campaigns
    // list, with zero residue (no replica exists until FINISH).
    router.push("/campaigns");
  }, [router]);

  if (phase === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)]">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-themed-muted text-sm animate-pulse">
            Loading the campaign…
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
        <JoinStepConnectLater
          onNext={() => goToStep(6)}
          onBack={() => goToStep(4)}
        />
      )}
      {step === 6 && (
        <JoinStepReview
          campaign={campaign}
          initialNotes={null}
          onSaveNotes={(notes) => saveCampaign({ notes })}
          onFinish={handleFinish}
          onBack={() => goToStep(5)}
          finishing={finishing}
          finishError={finishError}
          brandControlled={brandControlled}
        />
      )}
      {step > TOTAL_CREATE_STEPS && null}
    </CreateWizardShell>
  );
}
