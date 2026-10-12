"use client";

/**
 * Create-wizard Step 6 when the creator chose BOOSTED.
 *
 * Benson / a Ripple partner posts on this rail. The creator does NOT OAuth-
 * connect here, and since 2026-08-26 they do not tick the call off either:
 * owner, verbatim, *"on the creator side you cant mark the call as booked from
 * creator side, the admin partner can only do that"*. This step is now purely
 * "here is where you book it, and here is who marks it". The pre-debit
 * PARTNER_CALL_REQUIRED gate on POST /boost is unchanged.
 *
 * Booking URL and "is the call still required?" come from GET
 * `/api/campaigns/:id/boost` — the same preview BoostCampaignPanel uses —
 * because PartnerCallCard's GET is keyed on an already-boosted campaign and
 * would hide itself on this still-NORMAL draft.
 */

import { useCallback, useEffect, useId, useState } from "react";
import { motion } from "framer-motion";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Switch } from "@/components/shadcn/switch";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  BOOSTED_EMPTY_ACCOUNTS_COPY,
  PARTNER_CALL_PARTNER_MARKS_COPY,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  PARTNER_CALL_STEP_TITLE,
} from "@/lib/creator/partner-call";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

export interface StepPartnerCallProps {
  /**
   * The deal this call is for, when a real row already exists (the CREATE
   * wizard persists one before this step). `null` in the JOIN wizard, where
   * nothing is committed until Finish, so there is no id to key the boost
   * preview on and the step runs in its INFORMATIONAL mode: the booking link
   * comes from the creator-wide partner-call endpoint instead, and Continue is
   * never blocked. Shared rather than copied so the two wizards cannot drift
   * (they already did once, which is how a boosted join wizard ended up
   * showing OAuth connect buttons).
   */
  readonly campaign: WizardCampaign | null;
  readonly onNext: () => void;
  readonly onBack: () => void;
  readonly stepNumber?: number;
  /**
   * The deal's Facebook cross-post setting (Campaign.boostedFacebookCrosspost,
   * ON by default). The wizard owns the write: CREATE PATCHes the row, JOIN
   * buffers it into the Finish body. Never locked by Facebook link state; the
   * Page is linked by a partner on the call.
   */
  readonly facebookCrosspost: boolean;
  readonly onFacebookCrosspostChange: (next: boolean) => void;
  /** A refused save. The switch keeps showing the saved value. */
  readonly facebookCrosspostError?: string | null;
  /** True while a save is in flight: the switch locks, it never flips early. */
  readonly savingFacebookCrosspost?: boolean;
}

interface BoostPreviewSlice {
  /**
   * ⛳ THE FIELD THAT CARRIES THE FACT. Read `partnerCallRequired`, NEVER
   * `blockedReason === "PARTNER_CALL_REQUIRED"`.
   *
   * That refusal was REMOVED from `BoostRefusalReason` on 2026-08-31 with the
   * gate itself (owner: *"that shoudlnt be a thing"* — see the tombstone in
   * app/api/campaigns/[id]/boost/route.ts's REFUSAL_STATUS). No code path can
   * emit it any more, so a step branching on it read `callRequired` as
   * PERMANENTLY FALSE and told every brand-new creator their partner call was
   * "marked as booked" — while the honest copy AND the "Open the booking
   * calendar" link lived in the other arm of the same ternary, so the creator
   * was never given a way to book the call that attaches their accounts.
   */
  partnerCallRequired: boolean;
  partnerCallBookingUrl?: string | null;
}

export function StepPartnerCall({
  campaign,
  onNext,
  onBack,
  stepNumber = 6,
  facebookCrosspost,
  onFacebookCrosspostChange,
  facebookCrosspostError = null,
  savingFacebookCrosspost = false,
}: StepPartnerCallProps) {
  const facebookHelpId = useId();
  const [preview, setPreview] = useState<BoostPreviewSlice | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const campaignId = campaign?.id ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      // No committed deal yet ⇒ ask the creator-wide endpoint for the booking
      // URL. It answers for the session user and needs no campaign id.
      if (campaignId === null) {
        const res = await fetch("/api/creator/partner-call", { cache: "no-store" });
        if (!res.ok) {
          setLoadFailed(true);
          setPreview(null);
          return;
        }
        const body = (await res.json()) as { bookingUrl?: string | null };
        // The JOIN wizard commits nothing until Finish, so there is no deal to
        // ask about: the call is by definition still ahead of this creator.
        setPreview({
          partnerCallRequired: true,
          partnerCallBookingUrl: body.bookingUrl ?? null,
        });
        return;
      }
      const res = await fetch(`/api/campaigns/${campaignId}/boost`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setLoadFailed(true);
        setPreview(null);
        return;
      }
      const body = (await res.json()) as Partial<BoostPreviewSlice>;
      setPreview({
        partnerCallRequired: body.partnerCallRequired === true,
        partnerCallBookingUrl: body.partnerCallBookingUrl ?? null,
      });
    } catch {
      setLoadFailed(true);
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    void load();
  }, [load]);

  const callRequired = preview?.partnerCallRequired === true;
  const attested = preview !== null && !callRequired;


  return (
    <motion.div
      variants={stepListVariants}
      initial="hidden"
      animate="show"
      data-testid="create-step-partner-call"
    >
      <StepHeading
        icon={CalendarClock}
        kicker={`Step ${stepNumber}`}
        title={PARTNER_CALL_STEP_TITLE}
        sub={BOOSTED_EMPTY_ACCOUNTS_COPY}
      />

      <motion.div variants={stepItemVariants} className="surface-card space-y-4 p-5">
        {loading ? (
          <div className="flex items-center gap-2 text-body-sm text-themed-dim">
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading"
              size={16}
            />
            Checking your partner call…
          </div>
        ) : loadFailed ? (
          <div className="flex flex-wrap items-center gap-3">
            {/* Muted, not danger. Carrying on is always available. */}
            <p className="text-body-sm text-themed-muted">
              We couldn&apos;t check your partner call just now. You can carry
              on either way.
            </p>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : attested ? (
          <div data-testid="create-step-partner-call-attested">
            <p className="text-body-sm font-medium text-themed">
              Your partner call is marked as booked
            </p>
            <p className="mt-1 text-body-sm text-themed-muted">
              {PARTNER_CALL_SELF_ATTESTED_NOTE}
            </p>
          </div>
        ) : (
          <>
            {/* A "what happens next" note, not a refusal. No danger colour,
                no error treatment: the red is what made this read as a wall. */}
            <p className="text-body-sm text-themed">
              A Ripple partner runs the call for this UGC Deal, marks it, and
              connects your accounts on it. Boosting starts once that happens.
              You can carry on and finish setting the UGC Deal up now.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {preview?.partnerCallBookingUrl && (
                <a
                  href={preview.partnerCallBookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="create-step-partner-call-book"
                  className="inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3.5 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  Open the booking calendar
                </a>
              )}
            </div>
            <p
              data-testid="create-step-partner-call-partner-marks"
              className="text-control text-themed-dim"
            >
              {PARTNER_CALL_PARTNER_MARKS_COPY}
            </p>
          </>
        )}
      </motion.div>

      <motion.div
        variants={stepItemVariants}
        className="surface-card mt-4 space-y-2 p-5"
        data-testid="create-step-partner-call-facebook"
      >
        <label className="flex items-center justify-between gap-3 text-body-sm font-medium text-themed">
          <span>Cross-post to Facebook</span>
          <Switch
            aria-label="Cross-post boosted Instagram posts to Facebook"
            aria-describedby={facebookHelpId}
            checked={facebookCrosspost}
            disabled={savingFacebookCrosspost}
            onCheckedChange={(next) => onFacebookCrosspostChange(next === true)}
            className="shrink-0"
          />
        </label>
        <p id={facebookHelpId} className="text-body-sm text-themed-muted">
          Your boosted Instagram posts also go to the Facebook Page linked to
          that Instagram account. A Ripple partner links the Page on your call.
          A cross-posted post is charged as 2 platforms. You can change this
          later on the UGC Deal page.
        </p>
        <StepError message={facebookCrosspostError} />
      </motion.div>

      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        // ⛔ NEVER DISABLED. Owner 2026-08-27: *"how does it know i've booked
        // the call? dont make it a gate to book a call on the flow"*. It
        // cannot know: nothing in the product observes an external calendar,
        // and since the same day only a PARTNER can mark the call. A step that
        // demands something the app cannot verify, before letting someone
        // finish, is a dead end by construction.
        //
        // Not gated on `loading` or `loadFailed` either: both of those are
        // facts about OUR request, and neither is a reason to hold somebody's
        // UGC Deal hostage.
        //
        // ⚠️ THE SERVER IS UNCHANGED. `PARTNER_CALL_REQUIRED` is still a real
        // precondition inside `boostCampaign` (lib/plan/boosted-campaign-
        // billing.ts) and still refuses the debit until
        // `Campaign.partnerCallBookedAt` is set — which only
        // POST /api/admin/partner-calls, behind the PARTNER_CALLS capability,
        // can do. What moved is the WIZARD, not the charge: a deal can be
        // created without the call, and cannot be BOOSTED without it.
        primaryDisabled={false}
        onBack={onBack}
      />
    </motion.div>
  );
}
