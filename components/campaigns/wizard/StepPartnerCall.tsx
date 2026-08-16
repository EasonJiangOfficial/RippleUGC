"use client";

/**
 * Create-wizard Step 6 when the creator chose BOOSTED.
 *
 * Benson / a Ripple partner posts on this rail. The creator does NOT OAuth-
 * connect here — they book the call, attest it, then Finish charges the boost.
 * The pre-debit PARTNER_CALL_REQUIRED gate on POST /boost stays; this step
 * is how the create path satisfies it instead of POSTing blind.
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
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  BOOSTED_EMPTY_ACCOUNTS_COPY,
  PARTNER_CALL_API_PATH,
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  PARTNER_CALL_STEP_TITLE,
} from "@/lib/creator/partner-call";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

export interface StepPartnerCallProps {
  readonly campaign: WizardCampaign;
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}/boost`, {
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
  }, [campaign.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const callRequired = preview?.blockedReason === "PARTNER_CALL_REQUIRED";
  const attested = preview !== null && !callRequired;

  const attest = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(PARTNER_CALL_API_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId: campaign.id }),
      });
      if (!res.ok) {
        setError("Could not save that. Please try again.");
        return;
      }
      await load();
    } catch {
      setError("Could not save that. Please try again.");
    } finally {
      setBusy(false);
    }
  }, [campaign.id, load]);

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
              You said you&apos;ve booked your call
            </p>
            <p className="mt-1 text-body-sm text-themed-muted">
              {PARTNER_CALL_SELF_ATTESTED_NOTE}
            </p>
          </div>
        ) : (
          <>
            <p className="text-body-sm text-themed">
              Book a partner call for this campaign before boosting. The partner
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
              <Button
                size="sm"
                data-testid="create-step-partner-call-attest"
                onClick={() => void attest()}
                isLoading={busy}
              >
                I&apos;ve booked my call
              </Button>
            </div>
            <p className="text-control text-themed-dim">
              Opening the calendar doesn&apos;t tick this off. Tell us once
              you&apos;ve actually got a slot, then you can boost.
            </p>
          </>
        )}
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        primaryDisabled={loading || loadFailed || !attested}
        loading={busy}
        onBack={onBack}
      />
    </motion.div>
  );
}
