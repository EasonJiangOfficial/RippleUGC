"use client";

/**
 * Step 2 — Default hashtags.
 *
 * Saves Campaign.defaultHashtags via the existing PATCH route. These are the
 * hashtags automatically appended to every post's caption in this campaign
 * (max 5, same limit the API enforces).
 */

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Hash } from "lucide-react";
import { Card } from "@/components/shadcn/card";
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
}

export function StepHashtags({
  campaign,
  onSave,
  onNext,
  readOnly = false,
}: StepHashtagsProps) {
  const [value, setValue] = useState(campaign.defaultHashtags ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tags = useMemo(() => value.match(/#\S+/g) ?? [], [value]);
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
        kicker="Step 2"
        title="Default hashtags"
        sub={
          readOnly
            ? "These default hashtags are set by the brand and auto-append to every post's caption in this campaign. They aren't editable from your side."
            : "These auto-append to every post's caption in this campaign, so you never retype them. You can change them anytime on the campaign page."
        }
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 space-y-4">
          {readOnly && (
            <p
              className="inline-flex items-center gap-1.5 text-xs font-medium text-themed-muted rounded-full border border-themed px-2.5 py-1"
              role="note"
            >
              Set by the brand
            </p>
          )}
          <div>
            <label htmlFor="wizard-hashtags" className="block text-sm font-medium text-themed-muted mb-2">
              Hashtags <span className="text-themed-dim">(up to {MAX_DEFAULT_HASHTAGS}, optional)</span>
            </label>
            <input
              id="wizard-hashtags"
              type="text"
              value={value}
              maxLength={2200}
              disabled={readOnly}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleContinue();
              }}
              placeholder="#fyp #studytok #productivity"
              className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-[color-mix(in_srgb,var(--focus)_50%,transparent)] rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all disabled:opacity-70 disabled:cursor-not-allowed"
              autoFocus={!readOnly}
            />
            {!readOnly && (
              <p className="mt-2 text-xs text-themed-dim">
                Separate with spaces and start each with #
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
                  className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-[color-mix(in_srgb,var(--link)_10%,transparent)] border border-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]"
                >
                  {t}
                </motion.span>
              ))}
            </div>
          )}

          {tooMany && (
            <p className="text-sm text-[var(--color-warning)]" role="alert">
              Maximum {MAX_DEFAULT_HASHTAGS} hashtags allowed
            </p>
          )}
        </Card>
      </motion.div>

      <StepError message={error} />

      <StepActions
        primaryLabel="Continue"
        onPrimary={() => void handleContinue()}
        primaryDisabled={tooMany}
        loading={saving}
      />
    </motion.div>
  );
}
