"use client";

/**
 * Step 2 — Default hashtags.
 *
 * Saves Campaign.defaultHashtags via the existing PATCH route. These are the
 * hashtags automatically appended to every post's caption in this campaign
 * (max 5, same limit the API enforces).
 */

import React, { useMemo, useState } from "react";
import { tagTokens } from "@/lib/hashtags";
import { motion } from "framer-motion";
import { Hash } from "lucide-react";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  countHashtags,
  MAX_DEFAULT_HASHTAGS,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

export interface StepHashtagsProps {
  readonly campaign: WizardCampaign;
  /** PATCH the campaign; resolves to an error message or null on success. */
  readonly onSave: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  readonly onNext: () => void;
  /**
   * Display-only mode (JOIN wizard, brand replica): the default hashtags are
   * set by the brand, so the input renders disabled and Continue advances
   * WITHOUT any PATCH. Defaults to false.
   */
  readonly readOnly?: boolean;
  /** Optional Back handler — the onboarding wizard never passes this (step 2
   *  there has nothing before it); the create/join wizards do. */
  readonly onBack?: () => void;
  /**
   * Override the "Step N" kicker. This leaf is shared by the onboarding
   * wizard (where it really is step 2, the default) and the create/join
   * wizards (where the fulfilment step now leads, shifting it to step 3).
   */
  readonly stepNumber?: number;
  /** Seed the input from an unsaved draft (a refresh resume) instead of the
   *  last-saved `campaign` value — the create/join wizards pass this. */
  readonly draftValue?: string;
  /** Reports every keystroke so a refresh doesn't lose a value typed but not
   *  yet Continued past. Optional — onboarding never passes this. */
  readonly onDraftChange?: (value: string) => void;
}

export function StepHashtags({
  campaign,
  onSave,
  onNext,
  readOnly = false,
  onBack,
  stepNumber = 2,
  draftValue,
  onDraftChange,
}: StepHashtagsProps) {
  const [value, setValue] = useState(draftValue ?? campaign.defaultHashtags ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tags = useMemo(() => tagTokens(value), [value]);
  const tooMany = countHashtags(value) > MAX_DEFAULT_HASHTAGS;

  const handleContinue = async () => {
    // Read-only brand hashtags never write: just advance.
    if (readOnly) {
      onNext();
      return;
    }
    if (saving || tooMany) return;
    const trimmed = value.trim();
    // Nothing changed (including the both-empty case) → skip the PATCH.
    if (trimmed === (campaign.defaultHashtags ?? "")) {
      onNext();
      return;
    }
    setSaving(true);
    setError(null);
    const msg = await onSave({ defaultHashtags: trimmed === "" ? null : trimmed });
    setSaving(false);
    if (msg) {
      setError(msg);
      return;
    }
    onNext();
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Hash}
        kicker={`Step ${stepNumber}`}
        title="Default hashtags & @mentions"
        sub={
          readOnly
            ? "These default hashtags are set by the brand and auto-append to every post's caption in this UGC deal. They aren't editable from your side."
            : "These auto-append to every post's caption in this UGC deal, so you never retype them. You can change them anytime on the UGC deal page."
        }
      />

      <motion.div variants={stepItemVariants}>
        <div className="surface-card p-5 space-y-4">
          {readOnly && (
            <p
              className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--border-strong)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
              role="note"
            >
              Set by the brand
            </p>
          )}
          <div>
            <label htmlFor="wizard-hashtags" className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-2">
              Hashtags <span className="text-themed-dim">(up to {MAX_DEFAULT_HASHTAGS}, optional)</span>
            </label>
            <input
              id="wizard-hashtags"
              type="text"
              value={value}
              maxLength={2200}
              disabled={readOnly}
              onChange={(e) => {
                setValue(e.target.value);
                onDraftChange?.(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleContinue();
              }}
              placeholder="#fyp #studytok #productivity @yourbrand"
              className="glass-input w-full px-4 py-3 text-body-sm focus:outline-none disabled:opacity-70 disabled:cursor-not-allowed"
              autoFocus={!readOnly}
            />
            {!readOnly && (
              <p className="mt-2 text-body-sm text-themed-muted">
                Separate with spaces. Start hashtags with # and accounts with @; @mentions don&apos;t count toward the {MAX_DEFAULT_HASHTAGS}.
              </p>
            )}
          </div>

          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tags.map((t, i) => (
                <motion.span
                  key={`${t}-${i}`}
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="inline-flex items-center rounded-sm border border-current px-2 py-0.5 text-micro text-[var(--color-primary)]"
                >
                  {t}
                </motion.span>
              ))}
            </div>
          )}

          {tooMany && (
            <p className="text-body-sm text-[var(--color-warning)]" role="alert">
              Maximum {MAX_DEFAULT_HASHTAGS} hashtags allowed
            </p>
          )}
        </div>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        primaryDisabled={tooMany}
        loading={saving}
        onBack={onBack}
      />
    </motion.div>
  );
}
