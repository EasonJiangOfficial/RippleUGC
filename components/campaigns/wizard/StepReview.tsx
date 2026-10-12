"use client";

/**
 * Step 7 — Review & finish.
 *
 * Presentational summary of the campaign the earlier steps created and
 * configured (name/color, default hashtags, daily limit, pay). The campaign
 * already exists at this point — it was created at Step 2 and each subsequent
 * step PATCHed it — so "Go to campaign" simply navigates to its page.
 *
 * The normal-vs-boosted CHOICE was already made at Step 1 (StepFulfilment) —
 * `fulfilment` arrives here already non-null in the normal flow; the
 * `primaryDisabled` check stays as a defensive belt, never a place to pick.
 */

import React from "react";
import { motion } from "framer-motion";
import { CheckCircle2, Hash, CalendarClock, DollarSign, Share2, Rocket } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { FacebookIcon } from "@/components/ui/PlatformIcon";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";
import {
  summarizeHashtags,
  summarizePay,
  dailyVideosLabel,
} from "@/components/campaigns/wizard/create-wizard-core";
import type { FulfilmentValue } from "@/components/campaigns/wizard/FulfilmentChoice";
import {
  BOOSTED_EMPTY_ACCOUNTS_COPY,
} from "@/lib/creator/partner-call";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { BoostedDealCostSummary } from "@/components/campaigns/BoostedDealCostSummary";

import { useBoostQuote } from "@/components/campaigns/use-boost-quote";

export interface StepReviewProps {
  readonly campaign: WizardCampaign;
  readonly onFinish: (maxChargeCredits?: number) => void;
  readonly onBack: () => void;
  readonly finishing: boolean;
  /** The normal-vs-boosted choice made at Step 1. Defensive gate only — the
   *  step 1 Continue button already blocks reaching here with `null`. */
  readonly fulfilment: FulfilmentValue | null;
  /** A finish-time boost-charge failure (insufficient credits, network). The
   *  campaign itself already exists at this point — see the page's handleFinish. */
  readonly boostError?: string | null;
  /** Only rendered while `boostError` is set: finish anyway, leaving the
   *  campaign NORMAL (boosting stays reachable later from the campaign page). */
  readonly onSkipBoost?: () => void;
}

interface ReviewRowProps {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly children: React.ReactNode;
}

function ReviewRow({ icon, label, children }: ReviewRowProps) {
  return (
    <div className="flex items-start gap-3 py-3">
      <div className="mt-0.5 text-[var(--link)] shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-xs uppercase tracking-wide text-themed-dim">{label}</p>
        <div className="mt-0.5 text-sm text-themed">{children}</div>
      </div>
    </div>
  );
}

export function StepReview({
  campaign,
  onFinish,
  onBack,
  finishing,
  fulfilment,
  boostError,
  onSkipBoost,
}: StepReviewProps) {
  const boost = useBoostQuote(fulfilment === "BOOSTED", campaign.id, boostError);
  const hashtags = summarizeHashtags(campaign);

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={CheckCircle2}
        kicker="Step 7"
        title="Review &amp; finish"
        sub="Here's your new UGC deal. Everything below is editable later from the UGC deal page. Finish now to start scheduling posts."
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 divide-y divide-themed">
          <ReviewRow
            icon={
              <span
                className="block h-4 w-4 rounded-full"
                style={{ backgroundColor: campaign.color }}
                aria-hidden
              />
            }
            label="UGC Deal"
          >
            <span className="font-medium">{campaign.name}</span>
          </ReviewRow>

          <ReviewRow icon={<Hash className="h-4 w-4" />} label="Default hashtags & @mentions">
            {hashtags.length > 0 ? (
              <span className="flex flex-wrap gap-1.5">
                {hashtags.map((t, i) => (
                  <span
                    key={`${t}-${i}`}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] text-[var(--link)]"
                  >
                    {t}
                  </span>
                ))}
              </span>
            ) : (
              <span className="text-themed-dim">None</span>
            )}
          </ReviewRow>

          <ReviewRow
            icon={<CalendarClock className="h-4 w-4" />}
            label="Daily video limit"
          >
            {dailyVideosLabel(campaign)}
          </ReviewRow>

          <ReviewRow icon={<DollarSign className="h-4 w-4" />} label="Pay structure">
            {summarizePay(campaign)}
          </ReviewRow>

          {fulfilment === "BOOSTED" && (
            <>
            <ReviewRow icon={<Rocket className="h-4 w-4" />} label="Fulfilment">
              <span className="flex flex-col gap-1.5">
                <BoostedMark className="self-start" />
                {boost.quote?.boosted ? <span className="text-sm text-themed-muted">{boost.description}</span> : <BoostedDealCostSummary quote={boost.quote} footnote={boost.description} />}
              </span>
            </ReviewRow>
            <ReviewRow icon={<FacebookIcon className="h-4 w-4" />} label="Facebook">
              {campaign.boostedFacebookCrosspost ? "Cross-posting on" : "Cross-posting off"}
            </ReviewRow>
            </>
          )}

          <ReviewRow icon={<Share2 className="h-4 w-4" />} label="Accounts">
            <span className="text-themed-muted">
              {/* A boosted creator never connected anything here — the partner
                  attaches the handles on the call — so the self-serve sentence
                  would be false for them. ONE shared string either way. */}
              {fulfilment === "BOOSTED"
                ? BOOSTED_EMPTY_ACCOUNTS_COPY
                : "Accounts you connected are linked to this UGC deal. Add more anytime from the UGC deal page."}
            </span>
          </ReviewRow>
        </Card>
      </motion.div>

      <StepError message={boostError ?? null} />

      <StepError message={boost.error} />
      {boost.error && <button type="button" className="text-sm font-semibold text-[var(--link)]" onClick={boost.retry}>Retry price check</button>}
      <StepActions
        primaryLabel={boost.label}
        onPrimary={() => onFinish(boost.cost)}
        primaryDisabled={fulfilment === null || boost.blocked}
        loading={finishing}
        onBack={onBack}
        secondaryLabel={boostError && onSkipBoost ? "Finish without boosting" : undefined}
        onSecondary={boostError ? onSkipBoost : undefined}
      />
    </motion.div>
  );
}
