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
 *
 * Abandonment handling (fix round 1):
 *  - Resume: a localStorage draft (namespaced sibling of onboarding's) restores
 *    an in-progress campaign after a refresh — re-fetched + ownership-checked,
 *    cleared if the row is gone.
 *  - Cancel is an explicit choice — Keep draft (resume later) vs Discard (delete
 *    the Step-1 row so it stops counting against the plan cap).
 *  - Cap pre-check: at the plan cap we show an upgrade screen instead of letting
 *    the user fill a name into a guaranteed 403.
 */

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { StepFulfilment } from "@/components/campaigns/wizard/StepFulfilment";
import { StepBasics } from "@/components/campaigns/wizard/StepBasics";
import { StepReview } from "@/components/campaigns/wizard/StepReview";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
import { StepAccounts } from "@/components/onboarding/StepAccounts";
import { StepPartnerCall } from "@/components/campaigns/wizard/StepPartnerCall";
import {
  CAMPAIGN_COLORS,
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import {
  BASICS_STEP,
  clampCreateStep,
  readCreateDraft,
  storeCreateDraft,
  clearCreateDraft,
  resolveResumeStep,
  type StepDraft,
} from "@/components/campaigns/wizard/create-wizard-core";
import type { FulfilmentValue } from "@/components/campaigns/wizard/FulfilmentChoice";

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

/** Finish-time boost refusal. PARTNER_CALL_REQUIRED is a 403 with a `reason`
 *  field — never render it as a generic "Couldn't boost." */
function boostFailureMessage(body: unknown): string {
  const reason = (body as { reason?: unknown })?.reason;
  if (reason === "PARTNER_CALL_REQUIRED") {
    return "Book a partner call for this campaign before boosting. The partner connects the accounts on that call.";
  }
  return apiErrorMessage(body, "Couldn't boost this campaign.");
}

type Phase = "loading" | "capped" | "ready";

export default function CreateCampaignWizardPage() {
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("loading");
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [step, setStep] = useState(1);
  const [finishing, setFinishing] = useState(false);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  // Normal-vs-boosted, chosen on Step 1 (StepFulfilment). `null` until the
  // creator picks — Step 1's Continue is disabled until then, so by the time
  // Review is reached this is always set; Finish stays defensively gated on
  // it too (see StepReview's primaryDisabled).
  const [fulfilment, setFulfilment] = useState<FulfilmentValue | null>(null);
  // Step 2 (StepBasics) draft, lifted here so a pre-creation Back-to-Step-1-
  // then-Forward round trip doesn't lose a typed name/color on remount (once
  // the campaign exists, `campaign` itself is the source of truth instead).
  const [basicsDraft, setBasicsDraft] = useState<{ name: string; color: string }>(
    { name: "", color: CAMPAIGN_COLORS[0] },
  );
  // Live, not-yet-saved edits on whichever of hashtags/daily-limit is
  // CURRENTLY showing, seeded from a resumed draft (see the mount effect) and
  // cleared on every step transition — see create-wizard-core.ts's StepDraft
  // doc for why this can never go stale.
  const [resumedStepDraft, setResumedStepDraft] = useState<StepDraft>({});
  // A finish-time boost-charge failure. The campaign itself already exists
  // (created at Step 1) — this never blocks navigating to it, only reports
  // that the BOOST specifically didn't take, with a way to retry or skip it.
  const [boostError, setBoostError] = useState<string | null>(null);

  // Mount: resume a saved draft if one exists AND still belongs to the user;
  // otherwise gate a fresh start behind the plan cap (same predicate the
  // campaigns page uses to disable its "New Campaign" button).
  useEffect(() => {
    let cancelled = false;

    // Shared by both the fresh-start and the pre-creation-resume paths — a
    // campaign not yet POSTed still needs the plan-cap gate, same as any
    // other fresh visit (a resumed draft is not an exemption from the cap).
    const checkCapAndOpen = async () => {
      const limit = await fetch("/api/campaigns/limit")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (cancelled) return;
      if (
        limit &&
        typeof limit.limit === "number" &&
        typeof limit.used === "number" &&
        limit.used >= limit.limit
      ) {
        setPhase("capped");
        return;
      }
      setPhase("ready");
    };

    void (async () => {
      const draft = readCreateDraft();

      if (draft && draft.campaignId !== null) {
        const resumed = await fetch(`/api/campaigns/${draft.campaignId}`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        if (cancelled) return;
        const parsed = resumed ? parseWizardCampaign(resumed) : null;
        // Resume only OWN, still-existing campaigns. A brand-linked or missing
        // row (404 / archived / not owned) is not resumable here — clear it
        // and fall through to a fresh start. A stored step must never outlive
        // the campaign it points at.
        if (parsed && parsed.brandId === null) {
          // Mobile draft-loop fix: on mobile the connect step is a full-page
          // redirect to /campaigns/<id> that never returns here, so the draft
          // stays pinned at the connect step. If the (re-fetched) campaign
          // already has a live connected account, advance past it to review;
          // a still-empty draft is preserved where it was left.
          const accts = (resumed as { connectedAccounts?: unknown })
            ?.connectedAccounts;
          const hasConnectedAccount = Array.isArray(accts) && accts.length > 0;
          const resumeStep = resolveResumeStep(draft.step, hasConnectedAccount);
          setCampaign(parsed);
          setStep(resumeStep);
          // Restore the Step-1 choice too — without this, a resume landing
          // past Step 1 (the only place it's set) would show Finish
          // permanently disabled with no picker in sight to fix it.
          setFulfilment(draft.fulfilment ?? null);
          if (draft.basicsDraft) setBasicsDraft(draft.basicsDraft);
          // The live current-step draft is only meaningful if we land back on
          // the EXACT step that owned it — the mobile-loop advance above can
          // jump past it, in which case the value is already durable via the
          // re-fetched `campaign` and applying it here would be stale.
          if (draft.stepDraft && resumeStep === clampCreateStep(draft.step)) {
            setResumedStepDraft(draft.stepDraft);
          }
          // Persist the advance so a later refresh doesn't drop back to the
          // connect step.
          if (resumeStep !== clampCreateStep(draft.step)) {
            storeCreateDraft(parsed.id, resumeStep, draft.fulfilment, {
              basicsDraft: draft.basicsDraft,
            });
          }
          setPhase("ready");
          return;
        }
        clearCreateDraft();
        await checkCapAndOpen();
        return;
      }

      if (draft && draft.campaignId === null) {
        // Pre-creation resume (Step 1 fulfilment or Step 2 basics, never
        // submitted) — nothing exists yet, so there's no ownership/existence
        // check to run; just restore the answers and re-gate behind the cap
        // exactly like a genuinely fresh visit. Clamp defensively to BASICS_STEP:
        // no `campaign` exists to render steps 3+ off, so a corrupted/hand-
        // edited draft claiming a later step must never blank the wizard body.
        setStep(Math.min(clampCreateStep(draft.step), BASICS_STEP));
        setFulfilment(draft.fulfilment ?? null);
        if (draft.basicsDraft) setBasicsDraft(draft.basicsDraft);
        if (draft.stepDraft) setResumedStepDraft(draft.stepDraft);
        await checkCapAndOpen();
        return;
      }

      // No draft at all — genuinely fresh start.
      await checkCapAndOpen();
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const goToStep = useCallback(
    (next: number) => {
      const clamped = clampCreateStep(next);
      setStep(clamped);
      // Leaving the step that owned any live current-step draft — the value
      // is durable in `campaign` by now (Continue always saves before
      // advancing), or the creator chose to leave without saving; either way
      // a stale stepDraft must never survive the transition (never applies
      // to the WRONG step, never leaks past a refresh it wasn't part of).
      setResumedStepDraft({});
      storeCreateDraft(campaign?.id ?? null, clamped, fulfilment, { basicsDraft });
    },
    [campaign, fulfilment, basicsDraft],
  );

  // Step 2 → campaign created. Persist the draft and advance to configuration.
  const handleCreated = useCallback(
    (created: WizardCampaign) => {
      setCampaign(created);
      setStep(3);
      setResumedStepDraft({});
      storeCreateDraft(created.id, 3, fulfilment);
    },
    [fulfilment],
  );

  // Step 1's onChange: set the choice AND persist it immediately (works both
  // pre- and post-creation) so a refresh right after choosing, before any
  // further navigation, doesn't lose it.
  const handleFulfilmentChange = useCallback(
    (next: FulfilmentValue) => {
      setFulfilment(next);
      storeCreateDraft(campaign?.id ?? null, step, next, { basicsDraft });
    },
    [campaign, step, basicsDraft],
  );

  // Live edits on whichever of hashtags/daily-limit is CURRENTLY showing —
  // reported on every keystroke so a refresh doesn't lose a value typed but
  // not yet Continued past. Pay's live draft isn't wired (its multi-field
  // form has no single onChange surface to tap, and it's shared with the
  // Finances page editor) — a half-typed pay edit is lost on refresh same as
  // before; everything ELSE here is now covered.
  const persistStepDraft = useCallback(
    (patch: StepDraft) => {
      storeCreateDraft(campaign?.id ?? null, step, fulfilment, {
        basicsDraft,
        stepDraft: patch,
      });
    },
    [campaign, step, fulfilment, basicsDraft],
  );

  // Shared PATCH for steps 2-4: saves onto the real campaign and merges the
  // API's response back into local state (immutably). Returns an error
  // message, or null on success — same contract the onboarding steps expect.
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      if (!campaign) return "No campaign yet. Create one first";
      try {
        const res = await fetch(`/api/campaigns/${campaign.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) return apiErrorMessage(body, "Failed to save");
        // A 2xx whose body we can't parse must NOT advance with stale local
        // state — treat it as a step failure so the user retries.
        const updated = parseWizardCampaign(body);
        if (!updated) {
          return "Saved, but the response was unexpected. Please try again";
        }
        setCampaign(updated);
        return null;
      } catch {
        return "Failed to save. Check your connection and try again";
      }
    },
    [campaign],
  );

  const handleFinish = useCallback(() => {
    if (finishing || !campaign || !fulfilment) return;
    setFinishing(true);
    setBoostError(null);
    void (async () => {
      // BOOSTED chosen → apply it through the SAME route BoostCampaignPanel
      // uses (POST /api/campaigns/[id]/boost) so this reuses the one place
      // that actually charges credits, rather than re-deriving the charge
      // here. A failure never strands the campaign: it already exists as
      // NORMAL, so we surface the error and let the creator retry from here
      // or finish anyway (boosting stays available later from the campaign
      // page's BoostCampaignPanel).
      if (fulfilment === "BOOSTED") {
        try {
          const res = await fetch(`/api/campaigns/${campaign.id}/boost`, {
            method: "POST",
          });
          const body: unknown = await res.json().catch(() => null);
          if (!res.ok) {
            setFinishing(false);
            setBoostError(boostFailureMessage(body));
            return;
          }
        } catch {
          setFinishing(false);
          setBoostError(
            "Couldn't reach the server to boost this campaign. Check your connection and try again.",
          );
          return;
        }
      }
      clearCreateDraft();
      router.push(`/campaigns/${campaign.id}`);
    })();
  }, [finishing, campaign, fulfilment, router]);

  // "Finish anyway" from the boost-failure state: keep the campaign NORMAL
  // and navigate — boosting stays reachable later from the campaign page.
  const handleSkipBoostAndFinish = useCallback(() => {
    if (!campaign) return;
    setBoostError(null);
    clearCreateDraft();
    router.push(`/campaigns/${campaign.id}`);
  }, [campaign, router]);

  // Cancel is an explicit choice ONLY once a draft row exists; before Step 1
  // creates anything there is nothing to keep or discard, so just leave —
  // but a pre-creation draft (Step 1 choice / Step 2 typed name) DOES exist
  // in localStorage by now, and must not ghost the next visit.
  const requestExit = useCallback(() => {
    if (!campaign) {
      clearCreateDraft();
      router.push("/campaigns");
      return;
    }
    setDiscardError(null);
    setShowExitConfirm(true);
  }, [campaign, router]);

  // Keep draft: the localStorage marker + the DB row both persist, so
  // /campaigns/new resumes them next time. Just leave.
  const handleKeepDraft = useCallback(() => {
    router.push("/campaigns");
  }, [router]);

  // Discard: delete the Step-1 row so it stops counting against the plan cap,
  // clear the draft marker, then leave. DELETE detaches (not deletes) any
  // connected accounts (lib/campaign-delete dissolveCampaign) and refuses only
  // brand / active-post campaigns — neither applies to a fresh own draft.
  const handleDiscardDraft = useCallback(async () => {
    if (discarding) return;
    setDiscarding(true);
    setDiscardError(null);
    if (campaign) {
      let ok = false;
      try {
        const res = await fetch(`/api/campaigns/${campaign.id}`, {
          method: "DELETE",
        });
        ok = res.ok;
      } catch {
        ok = false;
      }
      // On failure the row survives — DO NOT clear the draft or navigate, or
      // we'd strand an orphan campaign eating a plan slot with no resume path.
      // Keep the dialog open with a retryable error.
      if (!ok) {
        setDiscarding(false);
        setDiscardError(
          "Couldn't discard this campaign. Check your connection and try again.",
        );
        return;
      }
    }
    clearCreateDraft();
    router.push("/campaigns");
  }, [discarding, campaign, router]);

  if (phase === "loading") {
    return (
      <div className="relative min-h-screen">
        <RippleLoader variant="drop" label="Setting things up…" />
      </div>
    );
  }

  if (phase === "capped") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)] px-4">
        <Card className="w-full max-w-md p-6 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">Campaign limit reached</h1>
          <p className="text-sm text-themed-muted">
            You&apos;ve used every campaign your current plan allows. Upgrade to
            add more, or archive a campaign you no longer need.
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
        </Card>
      </div>
    );
  }

  const basicsStep = (
    <StepBasics
      campaign={campaign}
      draftName={basicsDraft.name}
      draftColor={basicsDraft.color}
      onDraftChange={(name, color) => {
        const next = { name, color };
        setBasicsDraft(next);
        storeCreateDraft(campaign?.id ?? null, step, fulfilment, { basicsDraft: next });
      }}
      onCreated={handleCreated}
      onSave={saveCampaign}
      onNext={() => goToStep(3)}
      onBack={() => goToStep(1)}
    />
  );

  return (
    <>
      <CreateWizardShell
        step={step}
        fulfilment={fulfilment}
        onExit={requestExit}
        onStepClick={finishing ? undefined : goToStep}
      >
        {step === 1 && (
          <StepFulfilment
            value={fulfilment}
            onChange={handleFulfilmentChange}
            onNext={() => goToStep(2)}
          />
        )}
        {step === 2 && basicsStep}
        {step === 3 && campaign && (
          <StepHashtags
            campaign={campaign}
            onSave={saveCampaign}
            onNext={() => goToStep(4)}
            onBack={() => goToStep(2)}
            stepNumber={3}
            draftValue={resumedStepDraft.defaultHashtags}
            onDraftChange={(value) => persistStepDraft({ defaultHashtags: value })}
          />
        )}
        {step === 4 && campaign && (
          <StepDailyLimit
            campaign={campaign}
            onSave={saveCampaign}
            onNext={() => goToStep(5)}
            onBack={() => goToStep(3)}
            stepNumber={4}
            draftValue={resumedStepDraft.dailyVideos}
            onDraftChange={(value) => persistStepDraft({ dailyVideos: value })}
          />
        )}
        {step === 5 && campaign && (
          <StepPay
            campaign={campaign}
            onSave={saveCampaign}
            onNext={() => goToStep(6)}
            onBack={() => goToStep(4)}
            stepNumber={5}
          />
        )}
        {step === 6 && campaign && fulfilment === "BOOSTED" && (
          <StepPartnerCall
            campaign={campaign}
            onNext={() => goToStep(7)}
            onBack={() => goToStep(5)}
            stepNumber={6}
          />
        )}
        {step === 6 && campaign && fulfilment !== "BOOSTED" && (
          <StepAccounts
            campaign={campaign}
            onNext={() => goToStep(7)}
            onBack={() => goToStep(5)}
            stepNumber={6}
          />
        )}
        {step === 7 && campaign && (
          <StepReview
            campaign={campaign}
            onFinish={handleFinish}
            onBack={() => goToStep(6)}
            finishing={finishing}
            fulfilment={fulfilment}
            boostError={boostError}
            onSkipBoost={handleSkipBoostAndFinish}
          />
        )}
        {step > 2 && !campaign && basicsStep}
      </CreateWizardShell>

      {showExitConfirm && campaign && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Leave campaign setup"
          onClick={(e) => {
            if (e.target === e.currentTarget && !discarding) {
              setDiscardError(null);
              setShowExitConfirm(false);
            }
          }}
        >
          <Card className="w-full max-w-sm p-6 space-y-4">
            <div className="text-center space-y-2">
              <h2 className="text-lg font-bold text-themed">
                Leave campaign setup?
              </h2>
              <p className="text-sm text-themed-muted">
                Your progress on{" "}
                <span className="font-semibold text-themed">
                  &ldquo;{campaign.name}&rdquo;
                </span>{" "}
                is saved. Keep it to finish later, or discard it to remove the
                campaign and free the slot.
              </p>
            </div>
            {discardError && (
              <p
                className="text-sm text-[var(--color-danger)] text-center"
                role="alert"
              >
                {discardError}
              </p>
            )}
            <div className="flex flex-col gap-2 pt-1">
              <Button
                variant="primary"
                onClick={handleKeepDraft}
                disabled={discarding}
              >
                Keep draft
              </Button>
              <Button
                variant="danger"
                onClick={() => void handleDiscardDraft()}
                isLoading={discarding}
              >
                Discard draft
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setDiscardError(null);
                  setShowExitConfirm(false);
                }}
                disabled={discarding}
              >
                Keep editing
              </Button>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
