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
 * ⛳ NOTHING IS PERSISTED UNTIL THE WIZARD REACHES THE CONNECT STEP. Owner,
 * 2026-08-26: *"if a ugc deal is in the middle of creation but doesnt finish it
 * shouldnt show up it should be discarded"*. The row used to be POSTed at the
 * name & color step, so a creator who typed a name and walked away left a
 * real, listed, allowance-consuming UGC Deal behind that looked finished.
 *
 * Steps 1-5 (fulfilment → name & color → hashtags → daily limit → pay) now
 * write to a client-side buffer (`pending`, mirrored into the localStorage
 * draft so a refresh keeps the answers) and render off an in-memory
 * `draftWizardCampaign` that has no id. The row is POSTed exactly once, when
 * the creator leaves the pay step for the connect step — the first step that
 * genuinely cannot work without one (OAuth binds to `?campaignId=`, and the
 * partner-call / boost routes are keyed by campaign id). Everything after that
 * point PATCHes the real row, exactly as before.
 *
 * There is therefore no draft state in the database and nothing to sweep: an
 * abandoned wizard leaves zero rows, is not listed, does not consume a plan
 * slot, and does not satisfy the onboarding roadmap's campaign step.
 *
 * Abandonment handling:
 *  - Resume: a localStorage draft (namespaced sibling of onboarding's) restores
 *    an in-progress wizard after a refresh — including the buffered answers
 *    before the row exists, and re-fetched + ownership-checked after.
 *  - Cancel before the connect step just leaves (nothing exists). After it,
 *    it is an explicit choice — Keep draft vs Discard (delete the row).
 *  - Cap pre-check: at the plan cap we show an upgrade screen instead of letting
 *    the user fill a name into a guaranteed 403.
 */

import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { StepFulfilment } from "@/components/campaigns/wizard/StepFulfilment";
import { StepError } from "@/components/onboarding/WizardChrome";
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
  CONNECT_ACCOUNTS_STEP,
  LAST_CLIENT_ONLY_STEP,
  TOTAL_CREATE_STEPS,
  clampCreateStep,
  draftWizardCampaign,
  splitCreatePayload,
  readCreateDraft,
  storeCreateDraft,
  clearCreateDraft,
  resolveResumeStep,
  type PendingCampaignFields,
  type StepDraft,
  boostFailureMessage,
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

type Phase = "loading" | "capped" | "ready";

export default function CreateCampaignWizardPage() {
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("loading");
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  const [step, setStep] = useState(1);
  const [nameRefusal, setNameRefusal] = useState<string | null>(null);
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
  // Steps 3-5's answers while no row exists. Merged into the one POST (+ a
  // follow-up PATCH for the fields POST's schema doesn't take) at the
  // persistence boundary, and emptied once they are safely on the row.
  const [pending, setPending] = useState<PendingCampaignFields>({});
  // ⚠️ REFS, NOT STATE, FOR THE NAVIGATION GUARD. A leaf step's Continue calls
  // `onSave` and then `onNext` in the SAME tick, so the `onNext` it holds was
  // built in a render where the row did not exist yet. Reading `campaign` from
  // that stale closure would clamp the creator back to the pay step
  // immediately after the create succeeded. The refs are written on the same
  // line as the state so they are never behind it.
  const campaignRef = useRef<WizardCampaign | null>(null);
  const pendingRef = useRef<PendingCampaignFields>({});

  const commitCampaign = useCallback((next: WizardCampaign) => {
    campaignRef.current = next;
    setCampaign(next);
  }, []);
  const commitPending = useCallback((next: PendingCampaignFields) => {
    pendingRef.current = next;
    setPending(next);
  }, []);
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
          commitCampaign(parsed);
          setStep(resumeStep);
          // Restore the Step-1 choice too — without this, a resume landing
          // past Step 1 (the only place it's set) would show Finish
          // permanently disabled with no picker in sight to fix it.
          setFulfilment(draft.fulfilment ?? null);
          if (draft.basicsDraft) setBasicsDraft(draft.basicsDraft);
          // A buffered bag alongside an EXISTING row means the create's
          // follow-up config PATCH failed. Carry it so the next Continue
          // flushes it instead of silently dropping the setup.
          if (draft.pending) commitPending(draft.pending);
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
        // exactly like a genuinely fresh visit. Clamp to LAST_CLIENT_ONLY_STEP:
        // steps 1-5 render off the buffered draft, but the connect and review
        // steps need a real row, so a corrupted/hand-edited draft claiming one
        // of those must never blank the wizard body.
        setStep(Math.min(clampCreateStep(draft.step), LAST_CLIENT_ONLY_STEP));
        setFulfilment(draft.fulfilment ?? null);
        if (draft.basicsDraft) setBasicsDraft(draft.basicsDraft);
        if (draft.stepDraft) setResumedStepDraft(draft.stepDraft);
        if (draft.pending) commitPending(draft.pending);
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
      // While no row exists the wizard CANNOT go past the persistence
      // boundary — the connect and review steps are keyed by campaign id.
      // The only door forward is the pay step's Continue, which creates the
      // row first (see saveCampaign).
      const row = campaignRef.current;
      const clamped = Math.min(
        clampCreateStep(next),
        row ? TOTAL_CREATE_STEPS : LAST_CLIENT_ONLY_STEP,
      );
      setStep(clamped);
      // Leaving the step that owned any live current-step draft — the value
      // is durable in `campaign` by now (Continue always saves before
      // advancing), or the creator chose to leave without saving; either way
      // a stale stepDraft must never survive the transition (never applies
      // to the WRONG step, never leaks past a refresh it wasn't part of).
      setResumedStepDraft({});
      storeCreateDraft(row?.id ?? null, clamped, fulfilment, {
        basicsDraft,
        pending: pendingRef.current,
      });
    },
    [fulfilment, basicsDraft],
  );

  // Step 1's onChange: set the choice AND persist it immediately (works both
  // pre- and post-creation) so a refresh right after choosing, before any
  // further navigation, doesn't lose it.
  const handleFulfilmentChange = useCallback(
    (next: FulfilmentValue) => {
      setFulfilment(next);
      storeCreateDraft(campaign?.id ?? null, step, next, { basicsDraft, pending });
    },
    [campaign, step, basicsDraft, pending],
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
        pending,
        stepDraft: patch,
      });
    },
    [campaign, step, fulfilment, basicsDraft, pending],
  );

  // PATCH one field bag onto the REAL row. Used both by the post-creation
  // steps and by the buffered-config flush at creation time.
  const patchCampaign = useCallback(
    async (
      id: string,
      data: Readonly<Record<string, unknown>>,
    ): Promise<{ ok: true; campaign: WizardCampaign } | { ok: false; error: string }> => {
      try {
        const res = await fetch(`/api/campaigns/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) return { ok: false, error: apiErrorMessage(body, "Failed to save") };
        // A 2xx whose body we can't parse must NOT advance with stale local
        // state — treat it as a step failure so the user retries.
        const updated = parseWizardCampaign(body);
        if (!updated) {
          return {
            ok: false,
            error: "Saved, but the response was unexpected. Please try again",
          };
        }
        return { ok: true, campaign: updated };
      } catch {
        return { ok: false, error: "Failed to save. Check your connection and try again" };
      }
    },
    [],
  );

  /**
   * THE ONE WRITE THAT CREATES THE ROW, at the persistence boundary.
   *
   * Called ONLY while no row exists. A half-failed create (row made, config
   * PATCH failed) leaves `campaign` set and `pending` full, so the next
   * Continue heals it through the PATCH branch of `saveCampaign` instead of
   * creating a second row or silently dropping the pay setup. Returns an
   * error message, or null on success — the same contract the leaf steps'
   * `onSave` uses, so the message lands on the step the user is on.
   */
  const createCampaignFromDraft = useCallback(
    async (buffered: PendingCampaignFields): Promise<string | null> => {
      const name = basicsDraft.name.trim();
      if (!name) {
        return "Give your UGC deal a name first (go back to Name & color)";
      }
      const { create, patch } = splitCreatePayload({
        ...buffered,
        name,
        color: basicsDraft.color,
      });

      let row: WizardCampaign;
      try {
        const res = await fetch("/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(create),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const message = apiErrorMessage(body, "Failed to create UGC deal");
          // The sole name-conflict response belongs beside the name field,
          // although creation is deferred until the pay step. Keep its answers.
          if (res.status === 409 && message === "A UGC deal with that name already exists") {
            commitPending(buffered);
            setNameRefusal(message);
            goToStep(BASICS_STEP);
          }
          return message;
        }
        const created = parseWizardCampaign(body);
        if (!created) return "Unexpected response. Please try again";
        row = created;
      } catch {
        return "Failed to create UGC deal. Check your connection and try again";
      }

      // Commit the row to state IMMEDIATELY, before the config PATCH: it
      // exists now, and a failure below must never leave it orphaned with no
      // id in the wizard and no resume path.
      commitCampaign(row);
      commitPending(patch);
      storeCreateDraft(row.id, step, fulfilment, { basicsDraft, pending: patch });

      if (Object.keys(patch).length === 0) return null;

      const patched = await patchCampaign(row.id, patch);
      if (!patched.ok) return patched.error;
      commitCampaign(patched.campaign);
      commitPending({});
      storeCreateDraft(patched.campaign.id, step, fulfilment, { basicsDraft });
      return null;
    },
    [basicsDraft, step, fulfilment, patchCampaign, commitCampaign, commitPending, goToStep],
  );

  /**
   * The leaf steps' single save door.
   *
   * Before the row exists this BUFFERS instead of writing — except on the last
   * client-only step, where Continue is what crosses the persistence boundary
   * and therefore creates the row with everything collected so far. An error
   * returned here is rendered by the step the user is standing on.
   */
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      if (!campaign) {
        const next = { ...pending, ...data };
        if (step >= LAST_CLIENT_ONLY_STEP) {
          return createCampaignFromDraft(next);
        }
        commitPending(next);
        storeCreateDraft(null, step, fulfilment, { basicsDraft, pending: next });
        return null;
      }
      // Anything still buffered from a half-failed create rides along, so the
      // config the creator entered before the row existed can never be lost.
      const merged =
        Object.keys(pending).length > 0 ? { ...pending, ...data } : data;
      const res = await patchCampaign(campaign.id, merged);
      if (!res.ok) return res.error;
      commitCampaign(res.campaign);
      if (Object.keys(pending).length > 0) {
        commitPending({});
        storeCreateDraft(campaign.id, step, fulfilment, { basicsDraft });
      }
      return null;
    },
    [
      campaign,
      pending,
      step,
      fulfilment,
      basicsDraft,
      patchCampaign,
      createCampaignFromDraft,
      commitCampaign,
      commitPending,
    ],
  );

  // Step 6's Facebook cross-post switch. The row exists by then, so this
  // PATCHes through saveCampaign; the switch shows the SAVED value (not
  // optimistic) and a refusal shows under it.
  const [facebookCrosspostError, setFacebookCrosspostError] = useState<string | null>(null);
  const [savingFacebookCrosspost, setSavingFacebookCrosspost] = useState(false);
  const handleFacebookCrosspostChange = useCallback(
    (next: boolean) => {
      setSavingFacebookCrosspost(true);
      setFacebookCrosspostError(null);
      void saveCampaign({ boostedFacebookCrosspost: next })
        .then((error) => setFacebookCrosspostError(error))
        .finally(() => setSavingFacebookCrosspost(false));
    },
    [saveCampaign],
  );

  const handleFinish = useCallback((maxChargeCredits?: number) => {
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
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ maxChargeCredits }),
          });
          const body: unknown = await res.json().catch(() => null);
          // ⛳ EVERY REFUSAL IS A REAL FAILURE AGAIN (2026-08-31). There used
          // to be a `!isBoostPendingRefusal(body)` escape here, because a
          // missing partner call refused the boost while still recording the
          // intent. Boosting is no longer refused for a call, so a non-ok
          // response now means the deal genuinely is NOT boosted and the
          // creator must see it, with the "Finish without boosting" way out.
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
      if (fulfilment === "BOOSTED") notifyCreditsChanged();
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
          "Couldn't discard this UGC deal. Check your connection and try again.",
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
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] px-4">
        <Card className="w-full max-w-md p-6 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">UGC Deal limit reached</h1>
          <p className="text-sm text-themed-muted">
            You&apos;ve used every UGC deal your current plan allows. Upgrade to
            add more, or archive a UGC deal you no longer need.
          </p>
          <div className="flex gap-3 pt-2">
            <Button
              variant="ghost"
              className="flex-1"
              onClick={() => router.push("/campaigns")}
            >
              Back to UGC deals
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

  // Steps 3-5 render off the real row once it exists, and off the in-memory
  // buffer before that. The buffer has NO id — every step that needs one is
  // gated on `campaign` below.
  const stepCampaign = campaign ?? draftWizardCampaign(basicsDraft, pending);

  const basicsStep = (
    <>
    <StepError message={nameRefusal} />
    <StepBasics
      campaign={campaign}
      draftName={basicsDraft.name}
      draftColor={basicsDraft.color}
      onDraftChange={(name, color) => {
        if (name !== basicsDraft.name) setNameRefusal(null);
        const next = { name, color };
        setBasicsDraft(next);
        storeCreateDraft(campaign?.id ?? null, step, fulfilment, {
          basicsDraft: next,
          pending,
        });
      }}
      onSave={saveCampaign}
      onNext={() => goToStep(3)}
      onBack={() => goToStep(1)}
    />
    </>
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
        {step === 3 && (
          <StepHashtags
            campaign={stepCampaign}
            onSave={saveCampaign}
            onNext={() => goToStep(4)}
            onBack={() => goToStep(2)}
            stepNumber={3}
            draftValue={resumedStepDraft.defaultHashtags}
            onDraftChange={(value) => persistStepDraft({ defaultHashtags: value })}
          />
        )}
        {step === 4 && (
          <StepDailyLimit
            campaign={stepCampaign}
            onSave={saveCampaign}
            onNext={() => goToStep(5)}
            onBack={() => goToStep(3)}
            stepNumber={4}
            draftValue={resumedStepDraft.dailyVideos}
            onDraftChange={(value) => persistStepDraft({ dailyVideos: value })}
          />
        )}
        {step === 5 && (
          <StepPay
            campaign={stepCampaign}
            onSave={saveCampaign}
            onNext={() => goToStep(6)}
            onBack={() => goToStep(4)}
            stepNumber={5}
          />
        )}
        {step === 6 && campaign && fulfilment === "BOOSTED" && (
          <StepPartnerCall
            campaign={campaign}
            facebookCrosspost={campaign.boostedFacebookCrosspost}
            onFacebookCrosspostChange={handleFacebookCrosspostChange}
            facebookCrosspostError={facebookCrosspostError}
            savingFacebookCrosspost={savingFacebookCrosspost}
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
      </CreateWizardShell>

      {showExitConfirm && campaign && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Leave UGC deal setup"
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
                Leave UGC deal setup?
              </h2>
              <p className="text-sm text-themed-muted">
                Your progress on{" "}
                <span className="font-semibold text-themed">
                  &ldquo;{campaign.name}&rdquo;
                </span>{" "}
                is saved. Keep it to finish later, or discard it to remove the
                UGC deal and free the slot.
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
