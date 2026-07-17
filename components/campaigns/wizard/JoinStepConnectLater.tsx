"use client";

/**
 * Step 5 — Connect accounts (JOIN wizard, commit-at-FINISH).
 *
 * In the create wizard this step is the real OAuth connect leaf (StepAccounts),
 * which attaches accounts to an ALREADY-created campaign row. The join wizard no
 * longer has a row at this point — nothing is written until FINISH — so there is
 * no campaign to connect accounts to yet. Per the owner contract (Resolution B),
 * account-connect happens on the campaign page RIGHT AFTER the commit
 * (/campaigns/<newId>), not inside the wizard.
 *
 * So this is a deliberately INFORMATIONAL step: it explains that accounts are
 * connected immediately after finishing and keeps the six-step rail intact
 * (matching the create wizard's step numbering) — it performs NO OAuth and NO
 * write. Continue advances to review; Back returns to pay.
 */

import React from "react";
import { motion } from "framer-motion";
import { Share2 } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";

export interface JoinStepConnectLaterProps {
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function JoinStepConnectLater({
  onNext,
  onBack,
}: JoinStepConnectLaterProps) {
  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Share2}
        kicker="Step 5"
        title="Connect accounts"
        sub="You'll connect your TikTok, Instagram, and YouTube accounts in one tap right after you finish — we'll take you straight to the campaign to do it."
      />

      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-6 space-y-3">
          <p className="text-sm text-themed">
            Nothing to do here yet. Finishing creates your campaign, then the
            campaign page walks you through connecting the accounts you'll post
            from.
          </p>
          <p className="text-xs text-themed-dim">
            You can add or remove accounts anytime later from the campaign page.
          </p>
        </GlassCard>
      </motion.div>

      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        onBack={onBack}
      />
    </motion.div>
  );
}
