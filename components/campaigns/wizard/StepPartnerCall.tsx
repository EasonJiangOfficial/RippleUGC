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

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,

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
}

interface BoostPreviewSlice {
  blockedReason: string | null;
  partnerCallBookingUrl?: string | null;
}

export function StepPartnerCall({
  campaign,
  onNext,
  onBack,
  stepNumber = 6,
}: StepPartnerCallProps) {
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
        setPreview({
          blockedReason: "PARTNER_CALL_REQUIRED",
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
      const body = (await res.json()) as BoostPreviewSlice;
      setPreview({
        blockedReason: body.blockedReason ?? null,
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

  const callRequired = preview?.blockedReason === "PARTNER_CALL_REQUIRED";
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
            <p className="text-body-sm text-themed-muted">
              We couldn&apos;t check your partner call just now.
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
            <p className="text-body-sm text-themed">
              Book a partner call for this UGC Deal before boosting. The partner
              connects the accounts on that call.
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


      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        // ⚠️ NO LONGER GATED ON `attested` (owner 2026-08-26). Only a partner
        // can mark the call now, so gating Continue on it would strand the
        // creator in the wizard forever. Finish still tries the boost and
        // still gets PARTNER_CALL_REQUIRED back until the partner marks it;
        // StepReview already offers "Finish without boosting" for exactly
        // that class of refusal, so the deal gets created either way.
        primaryDisabled={loading || loadFailed}
        onBack={onBack}
      />
    </motion.div>
  );
}
