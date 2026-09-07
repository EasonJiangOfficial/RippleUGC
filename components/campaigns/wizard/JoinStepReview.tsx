"use client";

/**
 * Join wizard — Review & finish (step 7).
 *
 * A sibling of the create wizard's StepReview: it summarises the campaign the
 * joiner is about to commit to (name/color, default hashtags, daily limit, pay)
 * and adds an editable PERSONAL NOTES field. The normal-vs-boosted CHOICE was
 * already made at Step 1 (StepFulfilment); `fulfilment` arrives here already
 * non-null in the normal flow — `primaryDisabled` stays a defensive belt.
 *
 * Notes are the creator's OWN free-form field (Campaign.notes) — never
 * propagated from the brand and never stripped — so they are editable for BOTH
 * a brand replica (CASE A) and a standalone one (CASE B), unlike the
 * brand-controlled hashtags/limit/pay lanes above.
 *
 * COMMIT AT FINISH (Resolution B): onSaveNotes merges the notes into the
 * wizard's client-held edit accumulator (no network — nothing exists to PATCH
 * yet); onFinish then fires the single commit POST that creates the replica.
 * `finishError` surfaces a commit failure inline so the joiner can retry
 * without losing their edits.
 */

import React, { useState } from "react";
import { motion } from "framer-motion";
import {
  CheckCircle2,
  Hash,
  CalendarClock,
  DollarSign,
  Share2,
  NotebookPen,
  Rocket,
} from "lucide-react";
import { BoostedMark } from "@/components/posts/BoostedMark";
import {
  BOOSTED_EMPTY_ACCOUNTS_COPY,
  PENDING_BOOST_NOTE,
} from "@/lib/creator/partner-call";
import { GlassCard } from "@/components/ui/GlassCard";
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

/** Campaign.notes is capped at 10k chars server-side (patchSchema). */
const MAX_NOTES = 10_000;

export interface JoinStepReviewProps {
  readonly campaign: WizardCampaign;
  /** The replica's current personal notes (from the join-seed GET). */
  readonly initialNotes: string | null;
  /**
   * Merge the notes into the wizard's client-held edit accumulator; resolves to
   * an error message or null (a local merge never fails). Reuses the wizard's
   * shared save so notes ride the same commit path every other edit does.
   */
  readonly onSaveNotes: (notes: string | null) => Promise<string | null>;
  readonly onFinish: () => void;
  readonly onBack: () => void;
  readonly finishing: boolean;
  /** A finish-commit failure (master gone, network) — shown inline for retry. */
  readonly finishError?: string | null;
  /**
   * True for a brand replica (CASE A) — surfaced in the copy so the joiner
   * understands why the lanes above are fixed. The notes field stays editable
   * regardless.
   */
  readonly brandControlled: boolean;
  /** The normal-vs-boosted choice made at Step 1. Defensive gate only. */
  readonly fulfilment: FulfilmentValue | null;
  /** A finish-time boost-charge failure (insufficient credits, network) on the
   *  campaign the join just created. Distinct from `finishError`, which blocks
   *  the join itself — this fires AFTER the replica already exists. */
  readonly boostError?: string | null;
  /** Only rendered while `boostError` is set: finish anyway, leaving the
   *  campaign NORMAL (boosting stays reachable later from the campaign page). */
  readonly onSkipBoost?: () => void;
  /** Reports every keystroke so a refresh doesn't lose notes typed but not
   *  yet Finished past (notes are never PATCHed mid-wizard — only the
   *  finish-commit's edit accumulator, which `onSaveNotes` writes at Finish,
   *  makes them durable server-side). */
  readonly onNotesChange?: (value: string) => void;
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

export function JoinStepReview({
  campaign,
  initialNotes,
  onSaveNotes,
  onFinish,
  onBack,
  finishing,
  finishError,
  brandControlled,
  fulfilment,
  boostError,
  onSkipBoost,
  onNotesChange,
}: JoinStepReviewProps) {
  const hashtags = summarizeHashtags(campaign);
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [savingNotes, setSavingNotes] = useState(false);

  const handleFinish = async () => {
    if (finishing || savingNotes || !fulfilment) return;
    const trimmed = notes.trim();
    // Always merge on Finish — never skip as "unchanged". `initialNotes` now
    // comes from the page's live-typing safety net (restored on a refresh
    // resume), which is DISPLAYED but was never actually merged into the
    // finish-commit's edit accumulator; comparing against it as a baseline
    // would wrongly treat a restored-but-unconfirmed note as already saved
    // and drop it from the commit. onSaveNotes is a cheap local merge that
    // never fails, so there is no cost to always calling it.
    setSavingNotes(true);
    setError(null);
    const msg = await onSaveNotes(trimmed === "" ? null : trimmed);
    setSavingNotes(false);
    if (msg) {
      setError(msg);
      return;
    }
    onFinish();
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={CheckCircle2}
        kicker="Step 7"
        title="Review &amp; finish"
        sub={
          brandControlled
            ? "Here's the UGC deal you're joining. The brand sets the hashtags, daily limit, and pay above. Add your own private notes below, then finish to start scheduling posts."
            : "Here's your UGC deal. Everything is editable later from the UGC deal page. Add any notes, then finish to start scheduling posts."
        }
      />

      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-6 divide-y divide-themed">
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

          <ReviewRow icon={<NotebookPen className="h-4 w-4" />} label="Personal notes">
            <textarea
              aria-label="Personal notes"
              value={notes}
              maxLength={MAX_NOTES}
              onChange={(e) => {
                setNotes(e.target.value);
                onNotesChange?.(e.target.value);
              }}
              rows={3}
              placeholder="Private notes for yourself: reminders, ideas, anything. Only you can see these."
              className="w-full bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-3 py-2 text-themed text-sm focus:outline-none transition-all resize-y"
            />
          </ReviewRow>
        </GlassCard>
      </motion.div>

      <StepError message={error ?? finishError ?? boostError ?? null} />

      <StepActions
        primaryLabel="Go to UGC deal"
        onPrimary={() => void handleFinish()}
        primaryDisabled={fulfilment === null}
        loading={finishing || savingNotes}
        onBack={onBack}
        secondaryLabel={boostError && onSkipBoost ? "Finish without boosting" : undefined}
        onSecondary={boostError ? onSkipBoost : undefined}
      />
    </motion.div>
  );
}
