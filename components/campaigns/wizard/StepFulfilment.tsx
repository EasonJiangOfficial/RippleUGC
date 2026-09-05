"use client";

/**
 * Step 1 (create + join wizards) — Normal or boosted?
 *
 * Owner, 2026-08-14, verbatim: "the first step should be choosing whether
 * it's boosted or normal" — and, on the join flow: "same with the create
 * your campaign flow". Wraps FulfilmentChoice (unchanged: its own copy was
 * already written to explain itself, and this reuses it verbatim rather than
 * inventing new marketing copy) as a full first screen shared by BOTH
 * wizards — the choice has no case-specific behaviour, so one component
 * serves both drivers.
 *
 * This step ONLY collects the choice into wizard state. The CHARGE still
 * happens at Finish (see app/campaigns/new/page.tsx and
 * app/campaigns/join/page.tsx's handleFinish), through the one existing
 * POST /api/campaigns/[id]/boost route — never here, and never a second
 * charging path. An abandoned wizard is never billed.
 */

import React from "react";
import { motion } from "framer-motion";
import { Rocket } from "lucide-react";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";
import {
  FulfilmentChoice,
  type FulfilmentValue,
} from "@/components/campaigns/wizard/FulfilmentChoice";
import { NormalRailWarmupNote } from "@/components/posts/PostRailChoice";

export interface StepFulfilmentProps {
  readonly value: FulfilmentValue | null;
  readonly onChange: (next: FulfilmentValue) => void;
  readonly onNext: () => void;
}

export function StepFulfilment({
  value,
  onChange,
  onNext,
}: StepFulfilmentProps) {
  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Rocket}
        kicker="Step 1"
        title="Choose your UGC Deal type"
        // ⚠️ NO LONGER SAYS "you can switch it later". Boosting is ONE-WAY for
        // a creator (owner 2026-08-26). It is offered on every UGC Deal,
        // joined ones included, and once it is on the creator cannot take it
        // off.
        sub="Every UGC Deal starts as normal or boosted. This decides how posts go out. You can upgrade a normal UGC Deal to boosted later from its page, but boosting cannot be switched back."
      />

      <motion.div variants={stepItemVariants}>
        <div className="surface-card p-5">
          <FulfilmentChoice value={value} onChange={onChange} />
          {/* ⛳ "DOES THE UI SAY NORMAL POSTING COSTS NO CREDITS?" — owner,
              2026-09-05: *"I mean for the wizzard add it"*. The deal page's
              (i), the compose rail note and /credits all said it; the screen
              where the rail is CHOSEN for the first time said nothing.

              ⛔ THE SAME COMPONENT, NOT A SECOND SENTENCE. This is the note
              every compose surface mounts (`NormalRailWarmupNote`), so the
              credit clause and the warm-up advice cannot drift into two
              versions here. `canSwitchToBoosted` is true because the Boosted
              card is one radio away on this very step.

              It renders only once NORMAL is picked, exactly as the compose
              control does (`rail === "NORMAL"`), and the `sm:` width is one
              grid column so it lands under the Normal card rather than under
              the pair. */}
          {value === "NORMAL" && (
            <NormalRailWarmupNote
              canSwitchToBoosted
              testId="fulfilment-normal-warmup-note"
              className="mt-3 sm:w-[calc(50%-0.375rem)]"
            />
          )}
        </div>
      </motion.div>

      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        primaryDisabled={value === null}
      />
    </motion.div>
  );
}
