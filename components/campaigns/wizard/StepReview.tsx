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
  PENDING_BOOST_NOTE,
} from "@/lib/creator/partner-call";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { BoostedDealCostSummary } from "@/components/campaigns/BoostedDealCostSummary";

export interface StepReviewProps {
  readonly campaign: WizardCampaign;
  readonly onFinish: () => void;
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

          <ReviewRow icon={<Hash className="h-4 w-4" />} label="Default hashtags">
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

          {/* ⛳ THE DEAL SAYS "BOOSTED", AND SAYS IT WITHOUT APOLOGISING
              (owner 2026-08-27: *"it should continue as boosted"*). The boost
              charge is almost always refused at this exact moment —
              PARTNER_CALL_REQUIRED, because only a partner can mark the call —
              and that refusal no longer reaches this screen at all: the server
              records the intent on `Campaign.boostRequestedAt` and the page
              carries on. So this row is the truthful summary of what the
              creator just set up, in the product's ONE boosted mark, with the
              ONE shared sentence about what happens next. */}
          {fulfilment === "BOOSTED" && (
            <ReviewRow
              icon={<Rocket className="h-4 w-4" />}
              label="Fulfilment"
            >
              <span className="flex flex-col gap-1.5">
                <BoostedMark className="self-start" />
                <span className="text-themed-muted">{PENDING_BOOST_NOTE}</span>
                {/* ⛳ THE COST, ON THE SCREEN THAT CONFIRMS IT (owner
                    2026-08-26: *"I dont see a credit cost for anythign right
                    now in the ui"*, scoped to *"posting with boosted campaigns
                    becuase of autowarmup and posting cost"*). Same component,
                    same numbers, same test ids as Step 1's choice card.

                    ⚠️ THE TIMING SENTENCE IS READ OUT OF THE CHARGE PATH, not
                    guessed. Finishing here only stamps `boostRequestedAt` and
                    charges NOTHING: `boostCampaign` refuses with
                    PARTNER_CALL_REQUIRED before any debit while the call is
                    unbooked (lib/plan/boosted-campaign-billing.ts:473-503).
                    The deal-level monthly charge is taken when a partner marks
                    the call done and `activatePendingBoost` routes back into
                    `boostCampaign`'s debit (same file, :703 and :534), then on
                    every billing-period renewal at the full price with no
                    proration (that module's header, "(1) WHEN DOES IT
                    CHARGE?"). */}
                <BoostedDealCostSummary
                  footnote="Nothing is charged today. The monthly cost for this UGC Deal starts when a Ripple partner marks your call as done and boosting turns on, and it renews every billing period after that. The per post cost applies only when a post goes out."
                />
              </span>
            </ReviewRow>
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

      <StepActions
        primaryLabel="Go to UGC deal"
        onPrimary={onFinish}
        primaryDisabled={fulfilment === null}
        loading={finishing}
        onBack={onBack}
        secondaryLabel={boostError && onSkipBoost ? "Finish without boosting" : undefined}
        onSecondary={boostError ? onSkipBoost : undefined}
      />
    </motion.div>
  );
}
